import { describe, expect, it } from 'vitest';
import { agentMessages } from '../agent';
import {
    AGENT_HISTORY_MAX_MESSAGES,
    AGENT_HISTORY_MAX_MESSAGE_CHARS,
    AGENT_HISTORY_MAX_TOTAL_CHARS,
    buildAgentHistory,
} from '../agentHistory';

const msg = (role: string, content: string, extra: any = {}) => ({ role, content, id: Math.random().toString(), type: undefined, data: undefined, ...extra }) as any;
const agentResult = { data: { result: [{ role: 'assistant', content: 'did work' }], files: {} } };

describe('buildAgentHistory', () => {
    it('returns nothing for no history', () => {
        expect(buildAgentHistory(undefined)).toEqual([]);
        expect(buildAgentHistory([])).toEqual([]);
    });

    it('keeps text only: no data, tool calls or tool results, no empty messages', () => {
        const out = buildAgentHistory([
            msg('user', 'hi', { data: { dataSources: [{ id: 'x' }] } }),
            msg('assistant', 'hello', { data: { state: { agentLog: [1, 2, 3] } } }),
            msg('assistant', 'calling', { tool_calls: [{ id: '1' }] }),
            msg('tool', 'result', { tool_call_id: '1' }),
            msg('system', 'sys'),
            msg('user', '   '),
        ]);
        expect(out).toEqual([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }]);
        out.forEach((m) => expect(Object.keys(m).sort()).toEqual(['content', 'role']));
    });

    it('keeps the newest messages when over the message-count budget', () => {
        const messages = Array.from({ length: 30 }, (_, i) => msg(i % 2 ? 'assistant' : 'user', `m${i}`));
        const out = buildAgentHistory(messages);
        expect(out.length).toBeLessThanOrEqual(AGENT_HISTORY_MAX_MESSAGES);
        expect(out[out.length - 1].content).toBe('m29');
        expect(out[0].role).toBe('user');
    });

    it('truncates long messages and enforces the total budget, newest first', () => {
        const big = 'x'.repeat(AGENT_HISTORY_MAX_MESSAGE_CHARS * 2);
        const out = buildAgentHistory([msg('user', 'old question'), msg('assistant', big), msg('user', big), msg('assistant', big), msg('user', big), msg('assistant', big)]);
        out.forEach((m) => expect(m.content.length).toBeLessThanOrEqual(AGENT_HISTORY_MAX_MESSAGE_CHARS));
        expect(out.reduce((n, m) => n + m.content.length, 0)).toBeLessThanOrEqual(AGENT_HISTORY_MAX_TOTAL_CHARS + 2 * out.length);
        expect(out.some((m) => m.content === 'old question')).toBe(false);
        expect(out[0].content.endsWith('[...truncated]') || out[0].content.length > 0).toBe(true);
    });

    it('merges consecutive same-role messages and starts with a user message', () => {
        const out = buildAgentHistory([msg('assistant', 'orphan'), msg('user', 'a'), msg('user', 'b'), msg('assistant', 'c')]);
        expect(out).toEqual([{ role: 'user', content: 'a\n\nb' }, { role: 'assistant', content: 'c' }]);
    });
});

describe('agentMessages', () => {
    it('is unchanged without history: one user work-log message, original rule 1', () => {
        const out = agentMessages(agentResult, 'what now?', {}, []);
        expect(out).toHaveLength(1);
        expect(out[0].role).toBe('user');
        expect(out[0].content).toContain("The user's prompt was: what now?");
        expect(out[0].content).toContain('(b) Reference documents provided to you in this conversation.');
    });

    it('places history after the data-sources stub and before the work-log message', () => {
        const history = [msg('user', 'earlier q'), msg('assistant', 'earlier a')];
        const out = agentMessages(agentResult, 'follow up', { foo: 1 }, [{ id: 's3://k' }], history);
        expect(out.map((m: any) => m.role)).toEqual(['user', 'user', 'assistant', 'user']);
        expect(out[0].content).toBe('');
        expect(out[0].data.dataSources).toHaveLength(1);
        expect(out[1].content).toBe('earlier q');
        expect(out[2].content).toBe('earlier a');
        expect(out[3].content).toContain("The user's prompt was: follow up");
        expect(out[3].content).toContain('(c) The earlier messages of this conversation');
        expect(out[3].data).toEqual({ foo: 1 });
    });

    it('goes after the files system message too', () => {
        const withFiles = { data: { result: [], files: { a: { original_name: 'a.csv' } } } };
        const out = agentMessages(withFiles, 'p', {}, undefined, [msg('user', 'q'), msg('assistant', 'a')]);
        expect(out.map((m: any) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    });

    it('never leaks message data into history entries', () => {
        const out = agentMessages(agentResult, 'p', {}, undefined, [msg('user', 'q', { data: { secret: 1 } }), msg('assistant', 'a', { data: { state: {} } })]);
        expect((out[0] as any).data).toBeUndefined();
        expect((out[1] as any).data).toBeUndefined();
    });
});
