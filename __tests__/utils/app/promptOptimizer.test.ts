import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Message } from '@/types/chat';
import type { Model } from '@/types/model';
import {
  OPTIMIZER_SYSTEM_PROMPT,
  buildOptimizerRequest,
  checkPlaceholders,
  comparePlaceholders,
  describePlaceholderProblem,
  extractOptimizedPrompt,
  getOptimizerInstructions,
  isUsableOptimizedText,
  judgePlaceholders,
  runPromptOptimizer,
  type OptimizerDeps,
  type OptimizerMode,
} from '@/utils/app/promptOptimizer';

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const LONG = 'Act as an expert editor and rewrite the text.';

describe('extractOptimizedPrompt', () => {
  it('takes the text between the START and END delimiters, trimmed', () => {
    const reply = `I will add a role.\n/OPTIMIZE_PROMPT_START\n  ${LONG}  \n/OPTIMIZE_PROMPT_END`;
    expect(extractOptimizedPrompt(reply)).toBe(LONG);
  });

  it('takes everything after START when END is missing', () => {
    expect(extractOptimizedPrompt(`notes\n/OPTIMIZE_PROMPT_START\n${LONG}\n`)).toBe(LONG);
  });

  it('takes the text between <OPTIMIZED_PROMPT> tags when there are no delimiters', () => {
    expect(extractOptimizedPrompt(`notes <OPTIMIZED_PROMPT> ${LONG} </OPTIMIZED_PROMPT> trailing`)).toBe(LONG);
  });

  it('takes everything after <OPTIMIZED_PROMPT> when the closing tag is missing', () => {
    expect(extractOptimizedPrompt(`notes <OPTIMIZED_PROMPT>\n${LONG}`)).toBe(LONG);
  });

  it('takes the first fenced code block, with or without the prompt language tag', () => {
    expect(extractOptimizedPrompt(`notes\n\`\`\`prompt\n${LONG}\n\`\`\`\nmore`)).toBe(LONG);
    expect(extractOptimizedPrompt(`notes\n\`\`\`\n${LONG}\n\`\`\``)).toBe(LONG);
  });

  it('falls back to the whole trimmed reply when it is longer than 10 characters', () => {
    expect(extractOptimizedPrompt(`  ${LONG}  `)).toBe(LONG);
  });

  it('returns an empty string for a reply of 10 characters or fewer with no markers', () => {
    expect(extractOptimizedPrompt('0123456789')).toBe('');
    expect(extractOptimizedPrompt('')).toBe('');
    expect(extractOptimizedPrompt(null)).toBe('');
  });

  it('prefers the delimiters over XML tags and code fences present in the same reply', () => {
    const reply = `<OPTIMIZED_PROMPT>xml version here</OPTIMIZED_PROMPT>\n\`\`\`\nfenced version\n\`\`\`\n/OPTIMIZE_PROMPT_START\n${LONG}\n/OPTIMIZE_PROMPT_END`;
    expect(extractOptimizedPrompt(reply)).toBe(LONG);
  });
});

describe('isUsableOptimizedText', () => {
  it('rejects 10 characters or fewer and accepts 11 or more', () => {
    expect(isUsableOptimizedText('')).toBe(false);
    expect(isUsableOptimizedText('0123456789')).toBe(false);
    expect(isUsableOptimizedText('01234567890')).toBe(true);
  });
});

describe('instructions per mode', () => {
  it('gives each mode its own instruction text', () => {
    const texts = (['chat', 'assistantInstructions', 'promptTemplate'] as OptimizerMode[]).map(getOptimizerInstructions);
    expect(new Set(texts).size).toBe(3);
  });

  it('tells chat mode not to add {{...}} placeholders or <Insert XYZ>', () => {
    const chat = getOptimizerInstructions('chat');
    expect(chat).toContain('Do NOT add placeholders of any kind: no {{...}} variables, no <Insert XYZ>');
  });

  it('tells assistant mode to copy existing template tags and add none', () => {
    const text = getOptimizerInstructions('assistantInstructions');
    expect(text).toContain('{{ops ...}}');
    expect(text).toContain('Do NOT add any new {{...}} tag');
  });

  it('gives template mode the four variable syntaxes and forbids file variables', () => {
    const text = getOptimizerInstructions('promptTemplate');
    expect(text).toContain('{{Name}}');
    expect(text).toContain('{{Name:text(optional:true)}}');
    expect(text).toContain('{{Name:file}}');
    expect(text).toContain('{{Name:file(optional:true)}}');
    expect(text).toContain('Never add a file variable');
  });
});

describe('buildOptimizerRequest', () => {
  it('puts the mode instructions, the delimiter format and the labelled original text in one message', () => {
    const request = buildOptimizerRequest('promptTemplate', 'Summarize {{Article}}');
    expect(request.startsWith(getOptimizerInstructions('promptTemplate'))).toBe(true);
    expect(request).toContain('/OPTIMIZE_PROMPT_START');
    expect(request).toContain('/OPTIMIZE_PROMPT_END');
    expect(request.endsWith('Original Template:\nSummarize {{Article}}')).toBe(true);
  });

  it('labels the original text by mode', () => {
    expect(buildOptimizerRequest('chat', 'hi')).toContain('Original Prompt:\nhi');
    expect(buildOptimizerRequest('assistantInstructions', 'hi')).toContain('Original Instructions:\nhi');
  });
});

describe('comparePlaceholders', () => {
  const ALL = 'A {{x}} B {{y:text(optional:true)}} C {{f:file}} D {{g:file(optional:true)}} E {{tone:options[formal,casual]}}';

  it('reports nothing when every kind of variable comes back exactly as written', () => {
    const result = `Rewritten: ${ALL.split(' ').reverse().join(' ')}`;
    expect(comparePlaceholders(ALL, result)).toEqual({ dropped: [], altered: [], added: [], repeated: [] });
  });

  it('treats whitespace inside the braces as the same token', () => {
    expect(comparePlaceholders('use {{x}}', 'please use {{ x }}').dropped).toEqual([]);
  });

  it('reports a variable that is gone as dropped', () => {
    expect(comparePlaceholders('{{x}} and {{f:file}}', 'only {{x}}').dropped).toEqual(['f:file']);
  });

  it('reports a duplicate that comes back fewer times as dropped', () => {
    const cmp = comparePlaceholders('{{x}} then {{x}} again', 'just {{x}}');
    expect(cmp.dropped).toEqual(['x']);
  });

  it('accepts a duplicate that comes back the same number of times and records extra uses as repeated', () => {
    expect(comparePlaceholders('{{x}} {{x}}', '{{x}} and {{x}}').dropped).toEqual([]);
    expect(comparePlaceholders('{{x}}', '{{x}} {{x}}')).toEqual({ dropped: [], altered: [], added: [], repeated: ['x'] });
  });

  it('reports a renamed variable as the old one dropped and the new one added', () => {
    const cmp = comparePlaceholders('Summarize {{Article}}', 'Summarize {{Text}}');
    expect(cmp.dropped).toEqual(['Article']);
    expect(cmp.added).toEqual(['Text']);
    expect(cmp.altered).toEqual([]);
  });

  it('reports a changed type or optional flag as altered, not dropped', () => {
    const cmp = comparePlaceholders('{{f:file(optional:true)}}', '{{f:file}}');
    expect(cmp.altered).toEqual([{ original: 'f:file(optional:true)', result: 'f:file' }]);
    expect(cmp.dropped).toEqual([]);
  });

  it('reports an options variable whose options changed as altered', () => {
    const cmp = comparePlaceholders('{{tone:options[formal,casual]}}', '{{tone:options[formal,casual,funny]}}');
    expect(cmp.altered).toEqual([{ original: 'tone:options[formal,casual]', result: 'tone:options[formal,casual,funny]' }]);
  });

  it('reports a second spelling of an existing name as altered even when the original stays', () => {
    const cmp = comparePlaceholders('{{doc:file}}', '{{doc:file}} and {{doc}}');
    expect(cmp.altered).toEqual([{ original: 'doc:file', result: 'doc' }]);
    expect(cmp.dropped).toEqual([]);
  });

  it('reports Handlebars-style tags in assistant instructions by their exact text', () => {
    const original = 'You are helpful. {{ops calendar:compact}} Today is {{datetime}}.';
    expect(comparePlaceholders(original, 'You help. Today is {{datetime}}. {{ ops calendar:compact }}').dropped).toEqual([]);
    const cmp = comparePlaceholders(original, 'You help. {{ops calendar}} Today is {{datetime}}. {{user_name}}');
    expect(cmp.altered).toEqual([{ original: 'ops calendar:compact', result: 'ops calendar' }]);
    expect(cmp.added).toEqual(['user_name']);
  });
});

describe('judgePlaceholders', () => {
  it('lets template mode add a plain text variable, required or optional', () => {
    expect(judgePlaceholders('promptTemplate', comparePlaceholders('Write about it', 'Write about {{Topic}}'))).toEqual({ ok: true });
    expect(judgePlaceholders('promptTemplate', comparePlaceholders('Write', 'Write {{Tone:text(optional:true)}}'))).toEqual({ ok: true });
  });

  it('rejects an added plain variable in assistant mode and in chat mode', () => {
    const cmp = comparePlaceholders('Be kind.', 'Be kind to {{user_name}}.');
    expect(judgePlaceholders('assistantInstructions', cmp)).toEqual({ ok: false, kind: 'added', token: 'user_name' });
    expect(judgePlaceholders('chat', cmp)).toEqual({ ok: false, kind: 'added', token: 'user_name' });
  });

  it('rejects an added file variable in template mode', () => {
    const cmp = comparePlaceholders('Summarize the report', 'Summarize {{Report:file}}');
    expect(judgePlaceholders('promptTemplate', cmp)).toEqual({ ok: false, kind: 'added', token: 'Report:file' });
  });

  it('rejects an added variable with a junk name in template mode as invalid', () => {
    expect(judgePlaceholders('promptTemplate', comparePlaceholders('Write about it', 'Write about {{{Topic}}}'))).toEqual({
      ok: false, kind: 'invalid', token: '{Topic',
    });
    expect(judgePlaceholders('promptTemplate', comparePlaceholders('Write', 'Write {{#if Topic}}x{{/if}}'))).toEqual({
      ok: false, kind: 'invalid', token: '#if Topic',
    });
    expect(judgePlaceholders('promptTemplate', comparePlaceholders('Write', 'Write {{_x}}')).ok).toBe(false);
  });

  it('accepts added names made of letters, digits, spaces, underscores and hyphens in template mode', () => {
    const cmp = comparePlaceholders('Write', 'Write {{Target Audience}} {{max_words}} {{tone-2}} {{3 Points:text(optional:true)}}');
    expect(judgePlaceholders('promptTemplate', cmp)).toEqual({ ok: true });
  });

  it('rejects an added optional file variable or options variable in template mode', () => {
    expect(judgePlaceholders('promptTemplate', comparePlaceholders('a', '{{R:file(optional:true)}}')).ok).toBe(false);
    expect(judgePlaceholders('promptTemplate', comparePlaceholders('a', '{{T:options[a,b]}}')).ok).toBe(false);
  });

  it('rejects a dropped variable in every mode', () => {
    const cmp = comparePlaceholders('{{x}}', 'nothing');
    for (const mode of ['chat', 'assistantInstructions', 'promptTemplate'] as OptimizerMode[]) {
      expect(judgePlaceholders(mode, cmp)).toEqual({ ok: false, kind: 'dropped', token: 'x' });
    }
  });

  it('rejects an altered variable in template mode even though the new form is a plain text variable', () => {
    const cmp = comparePlaceholders('{{x:text(optional:true)}}', '{{x}}');
    expect(judgePlaceholders('promptTemplate', cmp)).toEqual({
      ok: false, kind: 'altered', token: 'x', original: 'x:text(optional:true)',
    });
  });

  it('lets an existing tag used again in assistant mode through the multiset rules', () => {
    expect(judgePlaceholders('assistantInstructions', comparePlaceholders('{{datetime}}', '{{datetime}} {{datetime}}'))).toEqual({ ok: true });
  });
});

describe('checkPlaceholders', () => {
  const STRICT = ['assistantInstructions', 'chat'] as OptimizerMode[];
  const INSTR = 'You are helpful.\n{{ops calendar:compact}}\nToday is {{datetime}}.';

  it('accepts a rewrite that keeps every tag in order, unescaped, with only inner whitespace changed', () => {
    for (const mode of STRICT) {
      expect(checkPlaceholders(mode, INSTR, 'You are a helpful aide.\n{{ ops calendar:compact }}\nThe date is {{datetime}}.')).toEqual({ ok: true });
    }
  });

  it('rejects an added unclosed {{ opener in assistant and chat mode', () => {
    for (const mode of STRICT) {
      expect(checkPlaceholders(mode, INSTR, `${INSTR}\nUse {{ to start a tag.`)).toEqual({ ok: false, kind: 'braces', token: '' });
      expect(checkPlaceholders(mode, 'Be kind.', 'Be kind. Use {{ to start')).toEqual({ ok: false, kind: 'braces', token: '' });
    }
  });

  it('rejects an added stray }} in assistant and chat mode', () => {
    for (const mode of STRICT) {
      expect(checkPlaceholders(mode, INSTR, `${INSTR} Close with }}.`)).toEqual({ ok: false, kind: 'braces', token: '' });
    }
  });

  it('rejects a backslash added before a tag in assistant and chat mode', () => {
    for (const mode of STRICT) {
      expect(checkPlaceholders(mode, 'Today is {{datetime}}.', 'The date is \\{{datetime}}.')).toEqual({
        ok: false, kind: 'escaped', token: 'datetime',
      });
    }
  });

  it('accepts a tag that keeps the backslash it had in the original', () => {
    expect(checkPlaceholders('assistantInstructions', 'Write \\{{name}} literally.', 'Always write \\{{name}} literally.')).toEqual({ ok: true });
  });

  it('rejects block tags whose order changed in assistant and chat mode', () => {
    for (const mode of STRICT) {
      expect(checkPlaceholders(mode, 'Say {{#if a}}A{{/if}} now.', 'Say {{/if}}A{{#if a}} now.')).toEqual({
        ok: false, kind: 'reordered', token: '/if',
      });
    }
  });

  it('rejects an added triple-brace or empty tag in assistant and chat mode', () => {
    for (const mode of STRICT) {
      expect(checkPlaceholders(mode, 'Today is {{datetime}}.', 'Today is {{{datetime}}}.').ok).toBe(false);
      expect(checkPlaceholders(mode, 'Be kind.', 'Be kind {{{x}}}.')).toMatchObject({ ok: false, kind: 'added' });
      expect(checkPlaceholders(mode, 'Be kind.', 'Be kind {{}}.')).toMatchObject({ ok: false, kind: 'added' });
    }
  });

  it('rejects an existing tag used more times in assistant and chat mode', () => {
    for (const mode of STRICT) {
      expect(checkPlaceholders(mode, '{{datetime}} rules', '{{datetime}} rules {{datetime}}')).toEqual({
        ok: false, kind: 'repeated', token: 'datetime',
      });
    }
  });

  it('rejects an extra brace on either side of an existing tag in assistant and chat mode', () => {
    for (const mode of STRICT) {
      expect(checkPlaceholders(mode, 'Today is {{datetime}}.', 'Today is {{datetime}}}.')).toEqual({
        ok: false, kind: 'braces', token: 'datetime',
      });
      expect(checkPlaceholders(mode, 'Today is {{datetime}}.', 'Today is {{{datetime}}.').ok).toBe(false);
    }
  });

  it('accepts a triple-brace tag that comes back with the same braces', () => {
    expect(checkPlaceholders('assistantInstructions', 'Show {{{raw}}} here.', 'Always show {{{raw}}} here.')).toEqual({ ok: true });
  });

  it('checks the content and order of tags that span lines in assistant and chat mode', () => {
    const original = 'Hi {{#if\na}}A{{/if}} and {{ops\nweather}} ok';
    for (const mode of STRICT) {
      expect(checkPlaceholders(mode, original, 'Hello {{#if\na}}A{{/if}} and {{ops\nweather}} fine')).toEqual({ ok: true });
      // Joining a tag onto one line makes it a tag the single-line parser did not see before.
      expect(checkPlaceholders(mode, original, 'Hello {{#if a}}A{{/if}} and {{ops\nweather}} fine').ok).toBe(false);
      expect(checkPlaceholders(mode, original, 'Hi {{/if}}A{{#if\na}} and {{ops\nweather}} ok')).toMatchObject({ ok: false, kind: 'reordered' });
      expect(checkPlaceholders(mode, original, 'Hi {{\n}}A{{/if}} and {{ops\nweather}} ok')).toMatchObject({ ok: false, kind: 'braces' });
      expect(checkPlaceholders(mode, original, 'Hi {{#if\nb}}A{{/if}} and {{ops\nweather}} ok')).toMatchObject({ ok: false, kind: 'braces', token: '#if b' });
      expect(checkPlaceholders(mode, original, 'Hi {{#if\na}}A{{/if}} and {{ops\nnews}} ok')).toMatchObject({ ok: false, kind: 'braces', token: 'ops news' });
    }
  });

  it('requires a tag spanning lines to keep its raw braces in assistant mode', () => {
    const original = 'Plan with {{ops\ncalendar}} daily.';
    expect(checkPlaceholders('assistantInstructions', original, 'Plan each day with {{ops\ncalendar}}.')).toEqual({ ok: true });
    expect(checkPlaceholders('assistantInstructions', original, 'Plan each day with the calendar.')).toEqual({
      ok: false, kind: 'braces', token: '',
    });
  });

  it('keeps the multiset rules in template mode: reordering, repeating and new plain variables pass', () => {
    const original = 'Summarize {{Article}} for {{Audience}}.';
    expect(checkPlaceholders('promptTemplate', original, 'For {{Audience}}, summarize {{Article}}; cite {{Article}} in {{Tone}}.')).toEqual({ ok: true });
  });
});

describe('describePlaceholderProblem', () => {
  it('names the lost variable', () => {
    expect(describePlaceholderProblem('promptTemplate', { ok: false, kind: 'dropped', token: 'Article' }))
      .toBe('The optimized version lost the variable {{Article}}, so it was not applied. Your text is unchanged.');
  });

  it('names both forms of an altered variable', () => {
    expect(describePlaceholderProblem('promptTemplate', { ok: false, kind: 'altered', token: 'f:file', original: 'f:file(optional:true)' }))
      .toContain('changed the variable {{f:file(optional:true)}} to {{f:file}}');
  });

  it('names an added variable with an invalid name', () => {
    expect(describePlaceholderProblem('promptTemplate', { ok: false, kind: 'invalid', token: '#if Topic' }))
      .toBe('The optimized version added {{#if Topic}}, which is not a valid variable name, so it was not applied. Your text is unchanged.');
  });

  it('explains a brace or escape problem in assistant instructions', () => {
    expect(describePlaceholderProblem('assistantInstructions', { ok: false, kind: 'braces', token: '' }))
      .toBe('The optimized version changed the "{{" or "}}" braces in the text, so it was not applied. Your text is unchanged.');
    expect(describePlaceholderProblem('assistantInstructions', { ok: false, kind: 'escaped', token: 'datetime' }))
      .toContain('backslash before the template tag {{datetime}}');
  });

  it('names a tag added to assistant instructions', () => {
    expect(describePlaceholderProblem('assistantInstructions', { ok: false, kind: 'added', token: 'user' }))
      .toBe('The optimized version added the template tag {{user}}, which your instructions do not have, so it was not applied. Your text is unchanged.');
  });

  it('ends every message with the same sentence in every mode', () => {
    const kinds = ['dropped', 'altered', 'added', 'invalid', 'repeated', 'reordered', 'escaped', 'braces'] as const;
    for (const mode of ['chat', 'assistantInstructions', 'promptTemplate'] as const) {
      for (const kind of kinds) {
        expect(describePlaceholderProblem(mode, { ok: false, kind, token: 'x', original: 'x:file' }))
          .toMatch(/so it was not applied\. Your text is unchanged\.$/);
      }
    }
  });
});

describe('runPromptOptimizer', () => {
  const model = { id: 'adv', name: 'Advanced', outputTokenLimit: 3000 } as unknown as Model;
  const makeMessage = (content: string) => ({ role: 'user', content } as unknown as Message);
  const deps = (promptForData: OptimizerDeps['promptForData'], extra: Partial<OptimizerDeps> = {}): OptimizerDeps => ({
    promptForData,
    chatEndpoint: 'https://chat.example/endpoint',
    model,
    account: { id: 'acct', name: 'Acct', rateLimit: {} } as any,
    makeMessage,
    ...extra,
  });
  const reply = (text: string) => `Changes: role.\n/OPTIMIZE_PROMPT_START\n${text}\n/OPTIMIZE_PROMPT_END`;

  it('sends one message with the mode request to the given model, endpoint and account, with the model output limit', async () => {
    const promptForData = vi.fn().mockResolvedValue(reply(LONG));
    await runPromptOptimizer('assistantInstructions', 'Be helpful.', deps(promptForData));

    expect(promptForData).toHaveBeenCalledOnce();
    const [endpoint, messages, usedModel, system, account, stats, maxTokens] = promptForData.mock.calls[0];
    expect(endpoint).toBe('https://chat.example/endpoint');
    expect(messages).toEqual([makeMessage(buildOptimizerRequest('assistantInstructions', 'Be helpful.'))]);
    expect(usedModel).toBe(model);
    expect(system).toBe(OPTIMIZER_SYSTEM_PROMPT);
    expect(account.id).toBe('acct');
    expect(stats).toBeNull();
    expect(maxTokens).toBe(3000);
  });

  it('uses 2000 output tokens when the model has no output limit', async () => {
    const promptForData = vi.fn().mockResolvedValue(reply(LONG));
    await runPromptOptimizer('chat', 'hello there', deps(promptForData, { model: { id: 'm' } as unknown as Model }));
    expect(promptForData.mock.calls[0][6]).toBe(2000);
  });

  it('returns the extracted text when it keeps every variable', async () => {
    const promptForData = vi.fn().mockResolvedValue(reply('Act as an editor. Summarize {{Article}} for {{Audience}}.'));
    expect(await runPromptOptimizer('promptTemplate', 'summarize {{Article}}', deps(promptForData)))
      .toEqual({ ok: true, text: 'Act as an editor. Summarize {{Article}} for {{Audience}}.' });
  });

  it('rejects a result that drops a variable and says which one', async () => {
    const promptForData = vi.fn().mockResolvedValue(reply('Act as an editor and summarize the article.'));
    const outcome = await runPromptOptimizer('promptTemplate', 'summarize {{Article}}', deps(promptForData));
    expect(outcome).toMatchObject({ ok: false, reason: 'placeholders' });
    expect(!outcome.ok && outcome.message).toContain('{{Article}}');
  });

  it('rejects an assistant result that invents a template tag', async () => {
    const promptForData = vi.fn().mockResolvedValue(reply('You are a helpful tutor for {{student_name}}.'));
    const outcome = await runPromptOptimizer('assistantInstructions', 'Be a tutor.', deps(promptForData));
    expect(outcome).toMatchObject({ ok: false, reason: 'placeholders' });
  });

  it('rejects an assistant result that escapes an existing tag', async () => {
    const promptForData = vi.fn().mockResolvedValue(reply('You are a tutor. The date is \\{{datetime}}.'));
    const outcome = await runPromptOptimizer('assistantInstructions', 'Be a tutor. Today is {{datetime}}.', deps(promptForData));
    expect(outcome).toMatchObject({ ok: false, reason: 'placeholders' });
    expect(!outcome.ok && outcome.message).toContain('backslash');
  });

  it('rejects a result that is too short', async () => {
    const promptForData = vi.fn().mockResolvedValue('/OPTIMIZE_PROMPT_START\nshort\n/OPTIMIZE_PROMPT_END');
    expect(await runPromptOptimizer('chat', 'hello there', deps(promptForData))).toMatchObject({ ok: false, reason: 'too-short' });
  });

  it('rejects an empty or null reply as no response', async () => {
    expect(await runPromptOptimizer('chat', 'hi there', deps(vi.fn().mockResolvedValue(null)))).toMatchObject({ ok: false, reason: 'no-response' });
    expect(await runPromptOptimizer('chat', 'hi there', deps(vi.fn().mockResolvedValue('')))).toMatchObject({ ok: false, reason: 'no-response' });
  });

  it('rejects a reply carrying the backend error text', async () => {
    const promptForData = vi.fn().mockResolvedValue('Error retrieving response from the model, please retry later.');
    expect(await runPromptOptimizer('chat', 'hi there', deps(promptForData))).toMatchObject({ ok: false, reason: 'backend-error' });
  });

  it('turns a thrown request into a failure instead of throwing', async () => {
    const promptForData = vi.fn().mockRejectedValue(new Error('network down'));
    expect(await runPromptOptimizer('chat', 'hi there', deps(promptForData))).toMatchObject({ ok: false, reason: 'request-failed' });
  });

  it('does not call the model for blank text, a missing endpoint or a missing model', async () => {
    const promptForData = vi.fn();
    expect(await runPromptOptimizer('chat', '   ', deps(promptForData))).toMatchObject({ ok: false, reason: 'empty' });
    expect(await runPromptOptimizer('chat', 'hi', deps(promptForData, { chatEndpoint: null }))).toMatchObject({ ok: false, reason: 'no-endpoint' });
    expect(await runPromptOptimizer('chat', 'hi', deps(promptForData, { model: null }))).toMatchObject({ ok: false, reason: 'no-model' });
    expect(promptForData).not.toHaveBeenCalled();
  });
});
