import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_SKILL_TEMPLATE } from '@/types/skill';
import { parseSkillFrontmatter } from '@/services/skillsService';
import { frontmatterChanges, stripSkillFrontmatter } from '../skillFrontmatter';
import { SkillPreview } from '../SkillPreview';

describe('stripSkillFrontmatter', () => {
    it('removes the YAML block and keeps the Markdown body', () => {
        const body = stripSkillFrontmatter(DEFAULT_SKILL_TEMPLATE);
        expect(body.startsWith('# Skill Name')).toBe(true);
        expect(body).not.toContain('priority:');
        expect(body).not.toContain('triggerPhrases');
    });

    it('leaves content without frontmatter unchanged', () => {
        expect(stripSkillFrontmatter('# Title\n\ntext')).toBe('# Title\n\ntext');
    });

    it('does not treat a later horizontal rule as frontmatter', () => {
        const text = '# Title\n\n---\n\nmore';
        expect(stripSkillFrontmatter(text)).toBe(text);
    });
});

describe('SkillPreview', () => {
    it('renders the Markdown body instead of repeating the raw text', () => {
        const html = renderToStaticMarkup(<SkillPreview content={DEFAULT_SKILL_TEMPLATE} />);
        expect(html).toContain('<h1>Skill Name</h1>');
        expect(html).toContain('<h2>Capabilities</h2>');
        expect(html).toContain('<li>Capability 1</li>');
        expect(html).not.toContain('<pre');
        expect(html).not.toContain('priority:');
        expect(html).not.toContain('# Skill Name');
    });
});

describe('frontmatterChanges', () => {
    const base = parseSkillFrontmatter(DEFAULT_SKILL_TEMPLATE);

    it('reports nothing when the frontmatter is unchanged (e.g. a body edit)', () => {
        const edited = parseSkillFrontmatter(DEFAULT_SKILL_TEMPLATE + '\nAnother line.');
        expect(frontmatterChanges(base, edited)).toEqual({});
    });

    it('keeps a Category chosen in the form when other fields are edited (the reported reset)', () => {
        // The form says "coding" while the frontmatter text still says "general"; later edits re-parse the
        // same frontmatter, which must not push "general" back into the form.
        let last = base;
        for (const next of [DEFAULT_SKILL_TEMPLATE + ' ', DEFAULT_SKILL_TEMPLATE + '  x']) {
            const parsed = parseSkillFrontmatter(next);
            expect(frontmatterChanges(last, parsed).category).toBeUndefined();
            expect(frontmatterChanges(last, parsed).priority).toBeUndefined();
            last = parsed;
        }
    });

    it('does not re-fill name, description or tags that the user cleared', () => {
        const parsed = parseSkillFrontmatter(DEFAULT_SKILL_TEMPLATE + '\nmore');
        const changes = frontmatterChanges(base, parsed);
        expect(changes.name).toBeUndefined();
        expect(changes.description).toBeUndefined();
        expect(changes.tags).toBeUndefined();
        expect(changes.triggerPhrases).toBeUndefined();
    });

    it('follows frontmatter that the user edits in the text', () => {
        const edited = parseSkillFrontmatter(
            DEFAULT_SKILL_TEMPLATE.replace('priority: 5', 'priority: 8')
                .replace('category: "general"', 'category: "coding"')
                .replace('name: "My New Skill"', 'name: "Renamed"')
                .replace('tags: ["general"]', 'tags: ["a", "b"]'),
        );
        expect(frontmatterChanges(base, edited)).toEqual({
            name: 'Renamed',
            tags: ['a', 'b'],
            priority: 8,
            category: 'coding',
        });
    });

    it('ignores a key that was removed or left blank', () => {
        const stripped = parseSkillFrontmatter('---\nname: "X"\n---\nbody');
        expect(frontmatterChanges(base, stripped)).toEqual({ name: 'X' });
    });
});
