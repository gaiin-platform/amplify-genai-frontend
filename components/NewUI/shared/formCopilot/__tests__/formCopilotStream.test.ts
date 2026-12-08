import { describe, it, expect } from 'vitest';
import { finalizeReply, parsePartialJsonValue, parseReply } from '../formCopilotStream';

const FENCE = '```amplify-patch';

const reply = [
    'Here is a draft.',
    FENCE,
    '{"changes":{"name":"Essay feedback","tags":["writing"],"model":null}}',
    '<<field:content>>',
    'Give feedback on {{essay:file}}.',
    'Use "quotes", `backticks` and } braces.',
    '```js',
    'code();',
    '```',
    '<</field>>',
    '```',
    'Anything else?',
].join('\n');

describe('parsePartialJsonValue', () => {
    it('parses null, booleans and numbers (parsePartialJson hangs on null)', () => {
        expect(parsePartialJsonValue('{"a":null,"b":true,"c":false,"d":-1.5e2}').value)
            .toEqual({ a: null, b: true, c: false, d: -150 });
    });

    it('decodes escapes', () => {
        expect(parsePartialJsonValue('"x\\ny \\"q\\" \\u00e9 \\\\"').value).toBe('x\ny "q" é \\');
    });

    it('returns a growing partial string and marks it open', () => {
        const open = new Set<string>();
        const r = parsePartialJsonValue('{"name":"Hel', open);
        expect(r.complete).toBe(false);
        expect(r.value).toEqual({ name: 'Hel' });
        expect(open.has('name')).toBe(true);
    });

    it('never emits half an escape', () => {
        expect(parsePartialJsonValue('"ab\\').value).toBe('ab');
        expect(parsePartialJsonValue('"ab\\u00').value).toBe('ab');
    });

    it('terminates on every prefix and on junk', () => {
        const src = '{"changes":{"a":null,"b":[1,"x\\n",{"c":true}],"d":"é"}}';
        for (let n = 0; n <= src.length; n++) parsePartialJsonValue(src.slice(0, n));
        for (const junk of ['{x:1}', '{"a" 1}', '[,,]', '{"a":nul', '}{', '{"a":@}', 'nope', '[[[[', '{"a":"b"']) {
            parsePartialJsonValue(junk);
        }
    });

    it('terminates on random input', () => {
        const alphabet = '{}[]":,nultrefas0123456789.-\\ \nu';
        let seed = 7;
        const rand = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
        for (let t = 0; t < 3000; t++) {
            let s = '';
            const len = Math.floor(rand() * 48);
            for (let i = 0; i < len; i++) s += alphabet[Math.floor(rand() * alphabet.length)];
            parsePartialJsonValue(s);
        }
    });
});

describe('parseReply / finalizeReply', () => {
    it('splits prose from a closed patch and keeps long text verbatim', () => {
        const f = finalizeReply(reply);
        expect(f.prose).toBe('Here is a draft.\n\nAnything else?');
        expect(f.truncated).toBe(false);
        expect(f.changes).toEqual({
            name: 'Essay feedback',
            tags: ['writing'],
            model: null,
            content: 'Give feedback on {{essay:file}}.\nUse "quotes", `backticks` and } braces.\n```js\ncode();\n```',
        });
    });

    it('never shows patch syntax in prose, and live values only grow toward the final value', () => {
        const final = finalizeReply(reply).changes;
        for (let n = 0; n < reply.length; n++) {
            const p = parseReply(reply.slice(0, n));
            expect(p.prose).not.toContain('amplify-patch');
            expect(p.prose).not.toContain('<<field');
            expect(p.prose).not.toMatch(/`{1,3}$/);
            const live = p.longFields.content?.value;
            if (live !== undefined) expect((final.content as string).startsWith(live)).toBe(true);
            for (const k of Array.from(p.completeJsonFields)) expect(p.json.changes[k]).toEqual(final[k]);
        }
    });

    it('does not treat a half-arrived string or array as complete', () => {
        expect(parseReply(`${FENCE}\n{"changes":{"name":"Ext`).completeJsonFields.size).toBe(0);
        expect(parseReply(`${FENCE}\n{"changes":{"tags":["a","b`).completeJsonFields.size).toBe(0);
        const done = parseReply(`${FENCE}\n{"changes":{"name":"Ext","tags":["a"`);
        expect(Array.from(done.completeJsonFields)).toEqual(['name']);
    });

    it('flags a truncated long field', () => {
        const f = finalizeReply(`${FENCE}\n{"changes":{"name":"A"}}\n<<field:content>>\nhalf of it`);
        expect(f.truncated).toBe(true);
        expect(f.incompleteFields).toEqual(['content']);
        expect(f.changes).toEqual({ name: 'A' });
    });

    it('flags a patch that never closed but keeps completed short fields', () => {
        const f = finalizeReply(`${FENCE}\n{"changes":{"name":"A"}}`);
        expect(f.truncated).toBe(true);
        expect(f.changes).toEqual({ name: 'A' });
    });

    it('does not end the patch on a ``` inside a long field', () => {
        const p = parseReply(`${FENCE}\n<<field:content>>\n\`\`\`\nnot the end`);
        expect(p.patchClosed).toBe(false);
        expect(p.longFields.content.value).toBe('```\nnot the end');
    });

    it('hides a partial closing marker while streaming', () => {
        const p = parseReply(`${FENCE}\n<<field:content>>\nHello<</fi`);
        expect(p.longFields.content.value).toBe('Hello');
    });

    it('handles a text-only reply', () => {
        const f = finalizeReply('Which tone do you want?');
        expect(f.prose).toBe('Which tone do you want?');
        expect(f.changes).toEqual({});
        expect(f.truncated).toBe(false);
    });

    it('hides a fence that is still arriving', () => {
        expect(parseReply('Hello\n```amp').prose).toBe('Hello');
    });

    it('accepts a patch with only long fields', () => {
        expect(finalizeReply(`${FENCE}\n<<field:content>>\nHi\n<</field>>\n\`\`\``).changes).toEqual({ content: 'Hi' });
    });
});
