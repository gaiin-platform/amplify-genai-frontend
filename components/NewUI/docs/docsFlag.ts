import type { Features } from '@/types/features';

export const isDocsEditorEnabled = (
  featureFlags: Features | undefined,
  env: { NODE_ENV?: string; NEXT_PUBLIC_DOCS_EDITOR_LOCAL?: string } = {
    NODE_ENV: process.env.NODE_ENV,
    NEXT_PUBLIC_DOCS_EDITOR_LOCAL: process.env.NEXT_PUBLIC_DOCS_EDITOR_LOCAL,
  },
): boolean => {
  if (featureFlags?.docsEditor) return true;
  return env.NODE_ENV === 'development' && env.NEXT_PUBLIC_DOCS_EDITOR_LOCAL === 'true';
};
