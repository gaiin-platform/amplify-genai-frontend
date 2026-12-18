import { Skill } from '@/types/skill';

/** Fields a skill's YAML frontmatter can set (see parseSkillFrontmatter). */
const FRONTMATTER_KEYS = ['name', 'description', 'tags', 'triggerPhrases', 'priority', 'category'] as const;

type FrontmatterFields = Pick<Skill, (typeof FRONTMATTER_KEYS)[number]>;

// Same delimiters parseSkillFrontmatter uses, so the preview hides exactly what that parser reads.
const FRONTMATTER_BLOCK = /^---\n[\s\S]*?\n---/;

/** The Markdown body of a skill, without its leading YAML frontmatter block. */
export const stripSkillFrontmatter = (content: string): string =>
    content.replace(FRONTMATTER_BLOCK, '').replace(/^\s*\n/, '');

const isBlank = (value: unknown) =>
    value === undefined || value === null || value === '' || value === 0 || (Array.isArray(value) && value.length === 0);

/**
 * The form fields whose frontmatter value differs between two parses of the content.
 *
 * The editor keeps each metadata field both as a form field and as a frontmatter key inside the
 * content. Only a frontmatter value that actually changed (typed or pasted by the user) should
 * overwrite the form field; re-applying an unchanged one would revert what the user chose in the form.
 */
export const frontmatterChanges = (
    previous: Partial<FrontmatterFields>,
    next: Partial<FrontmatterFields>,
): Partial<FrontmatterFields> => {
    const changes: Record<string, unknown> = {};
    for (const key of FRONTMATTER_KEYS) {
        const value = next[key];
        if (isBlank(value)) continue;
        if (JSON.stringify(previous[key]) !== JSON.stringify(value)) changes[key] = value;
    }
    return changes as Partial<FrontmatterFields>;
};
