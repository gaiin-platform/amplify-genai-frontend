import { describe, expect, it } from 'vitest';
import type { Skill } from '@/types/skill';
import { getSkillUseAction, isCardClickUse } from '../skillUse';
import {
    getConversationSkillSelection,
    withConversationSkillSelection,
} from '@/components/NewUI/shared/conversationSkillSelection';

const skill = (over: Partial<Skill> = {}): Skill => ({
    id: 's1', user: 'u', name: 'S', description: '', content: '', tags: [], triggerPhrases: [],
    priority: 1, category: '', isEnabled: true, isPublic: false,
    metadata: { version: 1, createdAt: '', updatedAt: '', usageCount: 0, lastUsedAt: null },
    ...over,
});

describe('getSkillUseAction', () => {
    it('uses an enabled My Skills entry directly', () => {
        expect(getSkillUseAction(skill(), 'my-skills')).toBe('use');
    });
    it('blocks a disabled My Skills entry', () => {
        expect(getSkillUseAction(skill({ isEnabled: false }), 'my-skills')).toBe('disabled');
    });
    it('requires a copy for Discover skills, whatever their flags', () => {
        expect(getSkillUseAction(skill({ isPublic: true }), 'public')).toBe('copy-then-use');
        expect(getSkillUseAction(skill({ isEnabled: false }), 'public')).toBe('copy-then-use');
    });
    it('only lets a card click start a chat for plain use (copying needs the explicit button)', () => {
        expect(isCardClickUse('use')).toBe(true);
        expect(isCardClickUse('copy-then-use')).toBe(false);
        expect(isCardClickUse('disabled')).toBe(false);
    });
});

describe('new-chat params for a skill', () => {
    it('round-trips through the conversation skill selection NewHome reads', () => {
        const params = withConversationSkillSelection({}, ['s1'], 'manual');
        expect(getConversationSkillSelection(params)).toEqual({ skillIds: ['s1'], mode: 'manual' });
    });
});
