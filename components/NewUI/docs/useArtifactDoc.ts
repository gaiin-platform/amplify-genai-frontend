import { useCallback, useContext, useState } from 'react';
import toast from 'react-hot-toast';

import HomeContext from '@/components/Home/home.context';
import { lzwUncompress } from '@/utils/app/lzwCompression';

import { artifactDocId, artifactDocKind, docForArtifact, type ArtifactLike } from './artifactDocs';
import type { DocKind } from './docKinds';
import { closeDocPanel, openDocPanel, usePanelDocId } from './DocPanel';
import { isDocsEditorEnabled } from './docsFlag';

export interface ArtifactWithContents extends ArtifactLike {
  contents?: unknown;
}

export const artifactText = (artifact: ArtifactWithContents | null | undefined): string => {
  const contents = artifact?.contents;
  if (typeof contents === 'string') return contents;
  if (Array.isArray(contents) && contents.length > 0) {
    try {
      return lzwUncompress(contents as number[]);
    } catch {
      return '';
    }
  }
  return '';
};

export interface ArtifactDocState {
  opensAsDoc: boolean;
  kind: DocKind | null;
  isOpen: boolean;
  busy: boolean;
  toggle: () => Promise<void>;
}

export function useArtifactDoc(artifact: ArtifactWithContents | null | undefined): ArtifactDocState {
  const featureFlags = useContext(HomeContext)?.state?.featureFlags;
  const kind = artifact ? artifactDocKind(artifact.type) : null;
  const opensAsDoc = isDocsEditorEnabled(featureFlags) && !!kind;

  const panelDocId = usePanelDocId(opensAsDoc);
  const [busy, setBusy] = useState(false);

  const docId = artifactDocId(artifact?.artifactId);
  const isOpen = opensAsDoc && !!docId && panelDocId === docId;

  const toggle = useCallback(async () => {
    if (!artifact || !opensAsDoc || busy) return;
    if (isOpen) {
      closeDocPanel();
      return;
    }
    setBusy(true);
    try {
      const res = await docForArtifact(artifact, artifactText(artifact));
      if (res.success) openDocPanel(res.data.docId);
      else toast.error(res.message);
    } finally {
      setBusy(false);
    }
  }, [artifact, opensAsDoc, busy, isOpen]);

  return { opensAsDoc, kind, isOpen, busy, toggle };
}
