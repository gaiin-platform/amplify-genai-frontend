import { describe, expect, it } from 'vitest';

import { MessageType } from '@/types/chat';
import { Prompt } from '@/types/prompt';
import { DEFAULT_SYSTEM_PROMPT } from '@/utils/app/const';
import {
  DEFAULT_INSTRUCTIONS_OPTION_ID,
  customInstructionsOptionFor,
  inheritedSystemPrompt,
} from '@/utils/app/systemPromptSelection';

const prompt = (id: string, content: string, type = MessageType.ROOT) =>
  ({ id, name: id, content, type }) as unknown as Prompt;

const prompts = [
  prompt('skeptic', 'Act as a skeptic.'),
  prompt('copy', 'Act as a skeptic.'),
  prompt('template', 'Summarize {{text}}', MessageType.PROMPT),
];

describe('customInstructionsOptionFor', () => {
  it('maps empty and default prompts to the Default option', () => {
    expect(customInstructionsOptionFor(undefined, prompts)).toBe(DEFAULT_INSTRUCTIONS_OPTION_ID);
    expect(customInstructionsOptionFor('', prompts)).toBe(DEFAULT_INSTRUCTIONS_OPTION_ID);
    expect(customInstructionsOptionFor(DEFAULT_SYSTEM_PROMPT, prompts)).toBe(DEFAULT_INSTRUCTIONS_OPTION_ID);
  });

  it('finds the matching root prompt', () => {
    expect(customInstructionsOptionFor('Act as a skeptic.', prompts)).toBe('skeptic');
  });

  it('ignores non-root prompts and unknown text', () => {
    expect(customInstructionsOptionFor('Summarize {{text}}', prompts)).toBe(DEFAULT_INSTRUCTIONS_OPTION_ID);
    expect(customInstructionsOptionFor('something else', prompts)).toBe(DEFAULT_INSTRUCTIONS_OPTION_ID);
  });

  it('keeps the current pick when two prompts share the same text', () => {
    expect(customInstructionsOptionFor('Act as a skeptic.', prompts, 'copy')).toBe('copy');
  });

  it('drops the current pick once it no longer matches', () => {
    expect(customInstructionsOptionFor(DEFAULT_SYSTEM_PROMPT, prompts, 'copy')).toBe(DEFAULT_INSTRUCTIONS_OPTION_ID);
  });
});

describe('inheritedSystemPrompt', () => {
  it('carries over a selectable custom instruction', () => {
    expect(inheritedSystemPrompt('Act as a skeptic.', prompts)).toBe('Act as a skeptic.');
  });

  it('falls back to the default when there is nothing to carry over', () => {
    expect(inheritedSystemPrompt(undefined, prompts)).toBe(DEFAULT_SYSTEM_PROMPT);
    expect(inheritedSystemPrompt('', prompts)).toBe(DEFAULT_SYSTEM_PROMPT);
    expect(inheritedSystemPrompt(DEFAULT_SYSTEM_PROMPT, prompts)).toBe(DEFAULT_SYSTEM_PROMPT);
  });

  it('does not carry over text the selector could not show', () => {
    expect(inheritedSystemPrompt('deleted instructions', prompts)).toBe(DEFAULT_SYSTEM_PROMPT);
    expect(inheritedSystemPrompt('Act as a skeptic.', [])).toBe(DEFAULT_SYSTEM_PROMPT);
  });
});
