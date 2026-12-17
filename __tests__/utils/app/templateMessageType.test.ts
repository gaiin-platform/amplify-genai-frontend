import { describe, it, expect } from 'vitest';
import { getTemplateMessageType } from '@/utils/app/prompts';
import { MessageType } from '@/types/chat';

describe('getTemplateMessageType', () => {
  it('treats legacy automation templates as prompts', () => {
    expect(getTemplateMessageType('automation')).toBe(MessageType.PROMPT);
  });

  it('defaults to prompt when no type is set', () => {
    expect(getTemplateMessageType(undefined)).toBe(MessageType.PROMPT);
    expect(getTemplateMessageType(null)).toBe(MessageType.PROMPT);
    expect(getTemplateMessageType('')).toBe(MessageType.PROMPT);
  });

  it('leaves other template types unchanged', () => {
    expect(getTemplateMessageType(MessageType.ROOT)).toBe(MessageType.ROOT);
    expect(getTemplateMessageType(MessageType.PREFIX_PROMPT)).toBe(MessageType.PREFIX_PROMPT);
    expect(getTemplateMessageType(MessageType.PROMPT)).toBe(MessageType.PROMPT);
  });
});
