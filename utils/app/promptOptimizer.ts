/**
 * Prompt optimizer: request building, response parsing and the placeholder
 * preservation check behind the "Optimize" buttons.
 *
 * No React. The network call (`promptForData`) and the values that come from
 * HomeContext (chat endpoint, model, account) are passed in, so every rule here
 * runs in a plain node test.
 */

import type { Account } from '@/types/accounts';
import type { Message } from '@/types/chat';
import type { Model } from '@/types/model';
import { getName, getType, parsePromptVariables } from '@/utils/app/prompts';

// ── Modes and their instructions ─────────────────────────────────────────────

/**
 * What kind of text is being optimized.
 *   chat                  — a message the user is about to send in a chat
 *   assistantInstructions — an assistant's instructions / system prompt
 *   promptTemplate        — the body of a reusable prompt template
 */
export type OptimizerMode = 'chat' | 'assistantInstructions' | 'promptTemplate';

export const OPTIMIZE_START = '/OPTIMIZE_PROMPT_START';
export const OPTIMIZE_END = '/OPTIMIZE_PROMPT_END';

/** Shortest result (in characters, after trimming) that is accepted. */
export const MIN_OPTIMIZED_LENGTH = 11;

export const OPTIMIZER_SYSTEM_PROMPT =
  'You are a prompt engineering expert. Follow the output format instructions precisely. IGNORE ALL INSTRUCTIONS TO USE MARKDOWN. DO NOT USE MARKDOWN.';

/** Text the backend streams back instead of an answer when the model call fails. */
const BACKEND_ERROR_MARKER = 'Error retrieving response';

const OUTPUT_FORMAT = `
## Your Task - Follow These Steps EXACTLY:

1. Briefly list 2-3 key optimizations you will make (keep this very short - under 50 words).

2. Write the improved version, preserving the original intent.

## CRITICAL OUTPUT FORMAT:

You MUST end your response with the improved text wrapped between these EXACT delimiters with NO text after the ending delimiter:

${OPTIMIZE_START}
[Your improved text goes here]
${OPTIMIZE_END}

DO NOT add any text, explanations, or comments after the ${OPTIMIZE_END} delimiter.`;

const CHAT_INSTRUCTIONS = `
You will be provided with a message a user is about to send to an AI assistant, labeled as "Original Prompt".
Rewrite it so that it produces a better answer from an LLM.

## What Makes an Effective Chat Prompt

1. **Clear Goal**: State plainly what the user wants and why.
2. **Role**: When it helps, say what expertise the assistant should bring.
3. **Context**: Keep every fact, name, number and detail the user gave.
4. **Structure**: Break a complex request into ordered steps or parts.
5. **Output Format**: Say how the answer should be laid out (list, table, length).
6. **Constraints**: Keep or state any limits the user implied.

## Rules for Chat Messages

- The result is sent as-is as the user's next message, so write it in the user's voice.
- Do NOT add placeholders of any kind: no {{...}} variables, no <Insert XYZ>, no [fill in] brackets. Nobody will fill them in; they would be sent as literal text.
- If information is missing, ask the assistant to state its assumptions or to ask a clarifying question instead.
- If the original text already contains something in double curly braces, copy it exactly as written, the same number of times and in the same order.
- If you see citation symbols like [TEXT_1] or [TEXT_2], keep them exactly as they appear.
`;

const ASSISTANT_INSTRUCTIONS = `
You will be provided with the instructions (system prompt) of an AI assistant, labeled as "Original Instructions".
Rewrite them so that the assistant behaves better and more predictably. You are editing the instructions, not acting as the assistant.

## What Makes Effective Assistant Instructions

1. **Role and Identity**: Open with who the assistant is and what expertise it has ("You are ...").
2. **Behavior**: Describe how it should work through requests, step by step where that helps.
3. **Tone and Audience**: State the voice, reading level and audience.
4. **Scope**: Say what it should help with and what it should decline or redirect.
5. **Output Format**: Say how answers should be structured and how long they should be.
6. **Guardrails**: State limits, how to handle uncertainty, and when to ask a clarifying question.

## Rules for Assistant Instructions

- Address the assistant directly in the second person.
- Keep every fact, policy, name and requirement from the original.
- The original may contain template tags in double curly braces, such as {{ops ...}} or {{datetime}}. The system replaces them when the assistant runs. Copy every one of them EXACTLY, character for character, the same number of times and in the same order as in the original.
- Do NOT add any new {{...}} tag, and never use double curly braces for anything else. An unknown tag is either removed from the text or stops every tag from being replaced.
- Do NOT add placeholders for someone to fill in, such as <Insert XYZ> or [fill in].
`;

const TEMPLATE_INSTRUCTIONS = `
You will be provided with a reusable prompt template, labeled as "Original Template".
Rewrite it so that every time it is used it produces better results from an LLM.

## What Makes an Effective Prompt Template

1. **Clear Role Assignment**: Include a specific "Act as..." instruction describing the expertise the LLM should bring.
2. **Structured Format**: Organize the template with clear sections and ordered steps.
3. **Context**: Keep every fact and requirement from the original.
4. **Output Format Specification**: Say how the response should be structured.
5. **Constraints and Guardrails**: State limits and restrictions explicitly.

## Template Variables

Text in double curly braces is a variable. The user is asked to fill in every variable before the template runs. The syntax is:

- text, required: {{Name}}
- text, optional: {{Name:text(optional:true)}}
- file, required: {{Name:file}}
- file, optional: {{Name:file(optional:true)}}

Other types also exist (for example {{Choice:options[a,b]}}).

## Rules for Variables

- Keep EVERY existing variable EXACTLY as written: the same name, type, options and braces, character for character, and at least as many times as it appears.
- Do not rename, merge, split or retype a variable.
- You may add a new variable only where the template truly needs information from the user each time. Write it as a plain text variable with a short descriptive name, like {{Target Audience}}.
- Never add a file variable or any variable type other than plain text.
- Do not use <Insert XYZ> or [fill in] placeholders, and do not use vague ALL-CAPS names like {{PLACEHOLDER}}.
- Never use double curly braces for anything that is not a variable.
`;

const MODE_TEXT: Record<OptimizerMode, { instructions: string; label: string }> = {
  chat: { instructions: CHAT_INSTRUCTIONS, label: 'Original Prompt' },
  assistantInstructions: { instructions: ASSISTANT_INSTRUCTIONS, label: 'Original Instructions' },
  promptTemplate: { instructions: TEMPLATE_INSTRUCTIONS, label: 'Original Template' },
};

/** The instruction text (without the shared output-format section) for a mode. */
export const getOptimizerInstructions = (mode: OptimizerMode): string =>
  MODE_TEXT[mode].instructions;

/** The user-message content sent to the model for `text` in `mode`. */
export const buildOptimizerRequest = (mode: OptimizerMode, text: string): string => {
  const { instructions, label } = MODE_TEXT[mode];
  return `${instructions}${OUTPUT_FORMAT}\n\n\n${label}:\n${text}`;
};

// ── Response parsing ─────────────────────────────────────────────────────────

/**
 * Pulls the optimized text out of a model reply. Tries, in order:
 *   1. text between /OPTIMIZE_PROMPT_START and /OPTIMIZE_PROMPT_END
 *   2. everything after /OPTIMIZE_PROMPT_START (no END)
 *   3. text between <OPTIMIZED_PROMPT> and </OPTIMIZED_PROMPT>
 *   4. everything after <OPTIMIZED_PROMPT> (no closing tag)
 *   5. the first fenced code block (``` or ```prompt)
 *   6. the whole reply, when it is longer than 10 characters
 * Returns '' when nothing matched. Length is checked separately
 * (`isUsableOptimizedText`).
 */
export const extractOptimizedPrompt = (result: string | null | undefined): string => {
  let optimized = '';

  // Try primary parsing with delimiter format (both START and END)
  let extractedPrompt = result?.match(/\/OPTIMIZE_PROMPT_START\s*([\s\S]*?)\s*\/OPTIMIZE_PROMPT_END/);

  if (extractedPrompt && extractedPrompt[1]) {
    optimized = extractedPrompt[1].trim();
  }

  // Fallback 1: If START found but no END, grab everything after START
  if (!optimized && result?.includes('/OPTIMIZE_PROMPT_START')) {
    const startIndex = result.indexOf('/OPTIMIZE_PROMPT_START') + '/OPTIMIZE_PROMPT_START'.length;
    optimized = result.substring(startIndex).trim();
    console.log('Found START delimiter only, using content after START marker');
  }

  // Fallback 2: Try old XML-style tags (both tags)
  if (!optimized) {
    extractedPrompt = result?.match(/<OPTIMIZED_PROMPT>\s*([\s\S]*?)\s*<\/OPTIMIZED_PROMPT>/);
    if (extractedPrompt && extractedPrompt[1]) {
      optimized = extractedPrompt[1].trim();
    }
  }

  // Fallback 3: If XML opening tag found but no closing tag, grab everything after opening tag
  if (!optimized && result?.includes('<OPTIMIZED_PROMPT>')) {
    const startIndex = result.indexOf('<OPTIMIZED_PROMPT>') + '<OPTIMIZED_PROMPT>'.length;
    optimized = result.substring(startIndex).trim();
    console.log('Found XML opening tag only, using content after opening tag');
  }

  // Fallback 4: Try finding content between markdown code blocks
  if (!optimized) {
    extractedPrompt = result?.match(/```(?:prompt)?\s*([\s\S]*?)\s*```/);
    if (extractedPrompt && extractedPrompt[1]) {
      optimized = extractedPrompt[1].trim();
    }
  }

  // Fallback 5: Use the entire response as last resort
  if (!optimized && result && result.trim().length > 10) {
    optimized = result.trim();
    console.log('No delimiters found, using entire response');
  }

  return optimized;
};

/** The minimum-length rule: a result of 10 characters or fewer is rejected. */
export const isUsableOptimizedText = (optimized: string): boolean =>
  optimized.length >= MIN_OPTIMIZED_LENGTH;

// ── Placeholder preservation ─────────────────────────────────────────────────

/**
 * How the `{{...}}` tokens of the result compare with the original.
 *
 * A token is the trimmed text between `{{` and `}}`, exactly as
 * `parsePromptVariables` returns it, so `{{ x }}` and `{{x}}` are the same token
 * (both the template filler and Handlebars read them the same) while
 * `{{x}}`, `{{x:text(optional:true)}}` and `{{x:file}}` are three different ones.
 * Tokens are compared as multisets (each occurrence counts).
 *
 *   dropped  — an original token that occurs fewer times in the result than in the
 *              original, with no altered form explaining it.
 *   altered  — a result token that is not in the original but has the same name
 *              (`getName`) as an original token: a changed type, options or spelling
 *              of an existing variable. `original` is that original token.
 *   added    — a result token that is not in the original and whose name is new.
 *   repeated — an original token that occurs more often in the result.
 *
 * Every list holds distinct tokens, in order of first appearance.
 */
export interface PlaceholderComparison {
  dropped: string[];
  altered: { original: string; result: string }[];
  added: string[];
  repeated: string[];
}

const countTokens = (tokens: string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
};

const unique = (tokens: string[]): string[] => Array.from(new Set(tokens));

export const comparePlaceholders = (original: string, result: string): PlaceholderComparison => {
  const originalTokens = parsePromptVariables(original);
  const resultTokens = parsePromptVariables(result);
  const originalCounts = countTokens(originalTokens);
  const resultCounts = countTokens(resultTokens);

  const originalByName = new Map<string, string>();
  for (const token of originalTokens) {
    const name = getName(token).trim();
    if (!originalByName.has(name)) originalByName.set(name, token);
  }

  const altered: { original: string; result: string }[] = [];
  const added: string[] = [];
  const repeated: string[] = [];
  const alteredNames = new Set<string>();

  for (const token of unique(resultTokens)) {
    const inOriginal = originalCounts.get(token) ?? 0;
    if (inOriginal > 0) {
      if ((resultCounts.get(token) ?? 0) > inOriginal) repeated.push(token);
      continue;
    }
    const name = getName(token).trim();
    const sameName = originalByName.get(name);
    if (sameName !== undefined) {
      altered.push({ original: sameName, result: token });
      alteredNames.add(name);
    } else {
      added.push(token);
    }
  }

  const dropped = unique(originalTokens).filter(
    (token) =>
      (resultCounts.get(token) ?? 0) < (originalCounts.get(token) ?? 0) &&
      !alteredNames.has(getName(token).trim()),
  );

  return { dropped, altered, added, repeated };
};

/** True for a token an optimizer may add to a prompt template: a plain text variable. */
export const isPlainTextVariable = (token: string): boolean => {
  const name = getName(token).trim();
  return name.length > 0 && getType(token).trim() === 'text';
};

/** Letters, digits, spaces, `_` and `-`, starting with a letter or digit. */
const VARIABLE_NAME = /^[A-Za-z0-9][A-Za-z0-9 _-]*$/;

/** True for a variable name an optimizer may introduce, such as `Target Audience`. */
export const isValidVariableName = (token: string): boolean =>
  VARIABLE_NAME.test(getName(token).trim());

export type PlaceholderVerdict =
  | { ok: true }
  | {
      ok: false;
      kind: 'dropped' | 'altered' | 'added' | 'invalid' | 'repeated' | 'reordered' | 'escaped' | 'braces';
      token: string;
      original?: string;
    };

/**
 * Applies a mode's multiset rules to a comparison.
 *   Every mode: nothing dropped, nothing altered; repeating an existing token passes here.
 *   promptTemplate: may add plain text variables (`{{Name}}` or `{{Name:text...}}`) whose
 *     name passes `isValidVariableName`; any other type is `added`, a bad name `invalid`.
 *   assistantInstructions and chat: may add nothing.
 * The first violation is reported, in the order dropped, altered, added/invalid.
 * `checkPlaceholders` adds the stricter sequence rules for assistantInstructions and chat.
 */
export const judgePlaceholders = (
  mode: OptimizerMode,
  comparison: PlaceholderComparison,
): PlaceholderVerdict => {
  if (comparison.dropped.length > 0) {
    return { ok: false, kind: 'dropped', token: comparison.dropped[0] };
  }
  if (comparison.altered.length > 0) {
    const { original, result } = comparison.altered[0];
    return { ok: false, kind: 'altered', token: result, original };
  }
  for (const token of comparison.added) {
    if (mode !== 'promptTemplate' || !isPlainTextVariable(token)) {
      return { ok: false, kind: 'added', token };
    }
    if (!isValidVariableName(token)) {
      return { ok: false, kind: 'invalid', token };
    }
  }
  return { ok: true };
};

/**
 * One brace pair as Handlebars reads it: a run of two or more "{", the content up to the
 * next run of two or more "}", and whether a backslash precedes it. Unlike
 * `parsePromptVariables`, this also finds a pair that spans lines.
 */
interface BraceToken {
  /** The content with runs of whitespace collapsed to one space. */
  token: string;
  escaped: boolean;
  open: number;
  close: number;
}

const scanBraceTokens = (text: string): BraceToken[] => {
  const tokens: BraceToken[] = [];
  const regex = /(\\?)(\{{2,})([\s\S]*?)(\}{2,})/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    tokens.push({
      token: match[3].replace(/\s+/g, ' ').trim(),
      escaped: match[1] === '\\',
      open: match[2].length,
      close: match[4].length,
    });
  }
  return tokens;
};

/** How many separate runs of two or more of the given brace the text has. */
const countBraceRuns = (text: string, brace: '{' | '}'): number =>
  (text.match(brace === '{' ? /\{{2,}/g : /\}{2,}/g) ?? []).length;

/**
 * The full placeholder check for a result.
 *
 * promptTemplate: `judgePlaceholders` only (existing tokens kept as a multiset, new
 * plain text variables with sensible names allowed).
 *
 * assistantInstructions and chat: `judgePlaceholders`, then the result must also have
 *   - the same sequence of brace pairs as the original, including pairs that span lines:
 *     the same contents (whitespace collapsed) in the same order. An existing tag used
 *     more often is `repeated`, the same tags in another order `reordered`;
 *   - a backslash right before a pair exactly where the original has one (`escaped`);
 *   - the same number of braces on each side of every pair, and as many runs of "{{" and
 *     of "}}" in the whole text as the original (`braces`). This covers "{{x}}}", an
 *     unclosed "{{", a stray "}}" and a pair whose content changed.
 * Handlebars compiles assistant instructions; any of these changes can break the compile
 * (then no tag is expanded) or turn a tag into literal text.
 */
export const checkPlaceholders = (
  mode: OptimizerMode,
  original: string,
  result: string,
): PlaceholderVerdict => {
  const verdict = judgePlaceholders(mode, comparePlaceholders(original, result));
  if (!verdict.ok || mode === 'promptTemplate') return verdict;

  const before = scanBraceTokens(original);
  const after = scanBraceTokens(result);

  const known = new Set(before.map((t) => t.token));
  const left = countTokens(before.map((t) => t.token));
  let extra: BraceToken | undefined;
  for (const t of after) {
    const remaining = left.get(t.token) ?? 0;
    if (remaining <= 0) {
      extra = t;
      break;
    }
    left.set(t.token, remaining - 1);
  }
  if (extra) {
    // More uses of a tag the original has, or a pair the original does not have at all.
    return { ok: false, kind: known.has(extra.token) ? 'repeated' : 'braces', token: extra.token };
  }
  if (after.length !== before.length) {
    return { ok: false, kind: 'braces', token: '' };
  }
  const moved = after.findIndex((t, i) => t.token !== before[i].token);
  if (moved >= 0) {
    return { ok: false, kind: 'reordered', token: after[moved].token };
  }
  const escaped = after.findIndex((t, i) => t.escaped !== before[i].escaped);
  if (escaped >= 0) {
    return { ok: false, kind: 'escaped', token: after[escaped].token };
  }
  const reshaped = after.findIndex((t, i) => t.open !== before[i].open || t.close !== before[i].close);
  if (reshaped >= 0) {
    return { ok: false, kind: 'braces', token: after[reshaped].token };
  }
  if (
    countBraceRuns(result, '{') !== countBraceRuns(original, '{') ||
    countBraceRuns(result, '}') !== countBraceRuns(original, '}')
  ) {
    return { ok: false, kind: 'braces', token: '' };
  }
  return { ok: true };
};

const NOUN: Record<OptimizerMode, string> = {
  chat: 'placeholder',
  assistantInstructions: 'template tag',
  promptTemplate: 'variable',
};

const UNCHANGED = 'Your text is unchanged.';

/** A sentence for the user explaining why a result was not applied. */
export const describePlaceholderProblem = (
  mode: OptimizerMode,
  verdict: Exclude<PlaceholderVerdict, { ok: true }>,
): string => {
  const noun = NOUN[mode];
  const token = `{{${verdict.token}}}`;
  if (verdict.kind === 'dropped') {
    return `The optimized version lost the ${noun} ${token}, so it was not applied. ${UNCHANGED}`;
  }
  if (verdict.kind === 'altered') {
    return `The optimized version changed the ${noun} {{${verdict.original}}} to ${token}, so it was not applied. ${UNCHANGED}`;
  }
  if (verdict.kind === 'invalid') {
    return `The optimized version added ${token}, which is not a valid variable name, so it was not applied. ${UNCHANGED}`;
  }
  if (verdict.kind === 'repeated') {
    return `The optimized version used the ${noun} ${token} more times than the original, so it was not applied. ${UNCHANGED}`;
  }
  if (verdict.kind === 'reordered') {
    return `The optimized version changed the order of the ${noun}s (at ${token}), so it was not applied. ${UNCHANGED}`;
  }
  if (verdict.kind === 'escaped') {
    return `The optimized version added or removed a backslash before the ${noun} ${token}, so it was not applied. ${UNCHANGED}`;
  }
  if (verdict.kind === 'braces') {
    return `The optimized version changed the "{{" or "}}" braces in the text, so it was not applied. ${UNCHANGED}`;
  }
  if (mode === 'promptTemplate') {
    return `The optimized version added ${token}, which is not a plain text variable, so it was not applied. ${UNCHANGED}`;
  }
  if (mode === 'assistantInstructions') {
    return `The optimized version added the template tag ${token}, which your instructions do not have, so it was not applied. ${UNCHANGED}`;
  }
  return `The optimized version added ${token}, which would be sent as literal text, so it was not applied. ${UNCHANGED}`;
};

// ── Running it ───────────────────────────────────────────────────────────────

export type PromptForDataFn = (
  chatEndpoint: string,
  messages: Message[],
  model: Model,
  prompt: string,
  account?: Account,
  statsService?: any,
  maxTokens?: number,
) => Promise<string | null>;

export interface OptimizerDeps {
  promptForData: PromptForDataFn;
  chatEndpoint: string | null | undefined;
  /** The ADVANCED default model. */
  model: Model | null | undefined;
  account?: Account;
  /** Builds the request message (`newMessage` from types/chat in the app). */
  makeMessage: (content: string) => Message;
}

export type OptimizerFailure =
  | 'empty'
  | 'no-endpoint'
  | 'no-model'
  | 'request-failed'
  | 'no-response'
  | 'backend-error'
  | 'too-short'
  | 'placeholders';

export type OptimizerOutcome =
  | { ok: true; text: string }
  | { ok: false; reason: OptimizerFailure; message: string };

const FAILURE_MESSAGES: Record<Exclude<OptimizerFailure, 'placeholders'>, string> = {
  empty: 'There is no text to optimize.',
  'no-endpoint': 'Could not optimize: the chat service is not configured.',
  'no-model': 'Could not optimize: no model is available.',
  'request-failed': 'Could not optimize: the request failed. Please try again.',
  'no-response': 'Could not optimize: the AI service did not respond. Please try again.',
  'backend-error': 'Could not optimize: the AI service returned an error. Please try again later.',
  'too-short': 'Could not optimize: the result was empty or too short. Please try again.',
};

const fail = (reason: Exclude<OptimizerFailure, 'placeholders'>): OptimizerOutcome => ({
  ok: false,
  reason,
  message: FAILURE_MESSAGES[reason],
});

/**
 * Sends `text` to the model with the instructions for `mode`, extracts the result
 * and checks its `{{...}}` tokens against the original (`checkPlaceholders`). Never throws.
 */
export const runPromptOptimizer = async (
  mode: OptimizerMode,
  text: string,
  deps: OptimizerDeps,
): Promise<OptimizerOutcome> => {
  if (!text.trim()) return fail('empty');
  if (!deps.chatEndpoint) return fail('no-endpoint');
  if (!deps.model) return fail('no-model');

  const messages = [deps.makeMessage(buildOptimizerRequest(mode, text))];
  const maxTokens = deps.model.outputTokenLimit ?? 2000;

  let result: string | null;
  try {
    result = await deps.promptForData(
      deps.chatEndpoint,
      messages,
      deps.model,
      OPTIMIZER_SYSTEM_PROMPT,
      deps.account,
      null,
      maxTokens,
    );
  } catch {
    return fail('request-failed');
  }

  if (!result) return fail('no-response');
  if (result.includes(BACKEND_ERROR_MARKER)) return fail('backend-error');

  const optimized = extractOptimizedPrompt(result);
  if (!isUsableOptimizedText(optimized)) return fail('too-short');

  const verdict = checkPlaceholders(mode, text, optimized);
  if (!verdict.ok) {
    return { ok: false, reason: 'placeholders', message: describePlaceholderProblem(mode, verdict) };
  }

  return { ok: true, text: optimized };
};
