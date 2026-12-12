import { IconFileSpreadsheet, IconFileText, IconPresentation } from '@tabler/icons-react';

import type { DocKind } from './docKinds';

export function DocKindIcon({ kind, size = 17 }: { kind: DocKind; size?: number }) {
  if (kind === 'xlsx') return <IconFileSpreadsheet size={size} aria-hidden="true" />;
  if (kind === 'pptx') return <IconPresentation size={size} aria-hidden="true" />;
  return <IconFileText size={size} aria-hidden="true" />;
}

export default DocKindIcon;
