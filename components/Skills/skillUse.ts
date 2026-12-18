import type { Skill } from '@/types/skill';

/**
 * What "use this skill in a new chat" means for a card in the Skills library.
 * - `use`:           an enabled skill from My Skills; attach it directly.
 * - `copy-then-use`: a Discover (public) skill; it is not in the user's own list (the attach
 *                    picker only lists the user's enabled skills), so it must be copied first.
 * - `disabled`:      a disabled My Skills entry; the attach picker hides these, so block it.
 */
export type SkillUseAction = 'use' | 'copy-then-use' | 'disabled';

export const getSkillUseAction = (skill: Skill, viewMode: 'my-skills' | 'public'): SkillUseAction => {
    if (viewMode === 'public') return 'copy-then-use';
    return skill.isEnabled ? 'use' : 'disabled';
};

/** A click on the card body starts a chat only for plain `use`; copying is an explicit-button action. */
export const isCardClickUse = (action: SkillUseAction): boolean => action === 'use';

/** True when a card click came from a nested control (⋮ menu, buttons, links, inputs) rather than the card body. */
export const isInteractiveClickTarget = (target: EventTarget | null): boolean =>
    target instanceof Element && !!target.closest('button, a, input, select, textarea, [role="menu"]');
