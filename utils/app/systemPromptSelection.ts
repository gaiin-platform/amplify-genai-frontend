import { DEFAULT_SYSTEM_PROMPT } from '@/utils/app/const';

import { MessageType } from '@/types/chat';
import { Prompt } from '@/types/prompt';

export const DEFAULT_INSTRUCTIONS_OPTION_ID = 'default';

const promptContentForOption = (
  optionId: string,
  prompts: Prompt[],
): string | undefined =>
  optionId === DEFAULT_INSTRUCTIONS_OPTION_ID
    ? DEFAULT_SYSTEM_PROMPT
    : prompts.find((p) => p.id === optionId)?.content;

/**
 * Which Custom Instructions option (the "Default" entry or a root prompt id) matches a
 * conversation's system prompt. Falls back to "Default" when nothing matches.
 */
export const customInstructionsOptionFor = (
  conversationPrompt: string | undefined | null,
  prompts: Prompt[],
  currentOptionId?: string,
): string => {
  // Keep the user's pick when it still describes the prompt (two prompts can share text).
  if (
    currentOptionId &&
    promptContentForOption(currentOptionId, prompts) === conversationPrompt
  ) {
    return currentOptionId;
  }
  if (!conversationPrompt || conversationPrompt === DEFAULT_SYSTEM_PROMPT) {
    return DEFAULT_INSTRUCTIONS_OPTION_ID;
  }
  const match = prompts.find(
    (p) => p.type === MessageType.ROOT && p.content === conversationPrompt,
  );
  return match ? match.id : DEFAULT_INSTRUCTIONS_OPTION_ID;
};

/**
 * The system prompt a new conversation starts with: the previous conversation's Custom
 * Instructions when they are still one of the selectable options, otherwise the default.
 * Anything else (e.g. text that is no longer in the list) is not carried over, because the
 * selector could not show it.
 */
export const inheritedSystemPrompt = (
  previousPrompt: string | undefined | null,
  prompts: Prompt[],
): string => {
  if (!previousPrompt) return DEFAULT_SYSTEM_PROMPT;
  return customInstructionsOptionFor(previousPrompt, prompts) ===
    DEFAULT_INSTRUCTIONS_OPTION_ID
    ? DEFAULT_SYSTEM_PROMPT
    : previousPrompt;
};
