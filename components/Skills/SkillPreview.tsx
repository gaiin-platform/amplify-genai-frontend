import React, { FC } from 'react';
import remarkGfm from 'remark-gfm';
import { MemoizedReactMarkdown } from '@/components/Markdown/MemoizedReactMarkdown';
import { stripSkillFrontmatter } from './skillFrontmatter';

/** Rendered Markdown of a skill's body; the YAML frontmatter is metadata, so it is not shown. */
export const SkillPreview: FC<{ content: string }> = ({ content }) => (
    <MemoizedReactMarkdown className="prose dark:prose-invert max-w-none text-sm" remarkPlugins={[remarkGfm]}>
        {stripSkillFrontmatter(content)}
    </MemoizedReactMarkdown>
);

export default SkillPreview;
