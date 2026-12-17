import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';

import HomeContext from '@/components/Home/home.context';

import { closeDocPanel, getPanelDocId, openDocPanel, usePanelDocId } from './DocPanel';
import { kindOfFile } from './docKinds';
import { attachmentKey, createNewMessageTracker, docIdBySource, docIdForAttachment, isEditableAttachment, type AttachmentLike } from './openAttachment';
import { OfficeThumbnail } from './preview/OfficeThumbnail';

const CARD_SELECTOR = '[data-source-card="true"]';
const CARD_ATTR = 'data-new-ui-open-doc';
const PLACEHOLDER_FACE = ':scope > .absolute.inset-0.bg-gradient-to-br';

interface CardTarget {
  face: HTMLElement;
  source: AttachmentLike;
}

export const attachmentFromCard = (card: HTMLElement): AttachmentLike => ({
  id: card.dataset.sourceId || undefined,
  name: card.dataset.sourceName || undefined,
  type: card.dataset.sourceType || undefined,
  groupId: card.dataset.sourceGroupId || undefined,
});

export function DocAttachmentLayer() {
  const {
    state: { selectedConversation, messageIsStreaming },
  } = useContext(HomeContext);
  const trackerRef = useRef(createNewMessageTracker());
  const pendingAutoOpen = useRef(new Set<string>());
  const opening = useRef(new Set<string>());

  const open = useCallback(async (attachment: AttachmentLike) => {
    const key = attachment.id ?? '';
    if (opening.current.has(key)) return;
    opening.current.add(key);
    const toastId = toast.loading(`Opening ${attachment.name ?? 'document'}…`);
    try {
      const res = await docIdForAttachment(attachment);
      if (res.success) {
        toast.dismiss(toastId);
        openDocPanel(res.data.docId);
      } else {
        toast.error(res.message, { id: toastId });
      }
    } finally {
      opening.current.delete(key);
    }
  }, []);

  useEffect(() => {
    const conv = selectedConversation;
    if (!conv) return;
    const userMessages = (conv.messages ?? []).filter((m) => m.role === 'user');
    trackerRef.current(conv.id, userMessages.map((m) => m.id)).forEach((id) => pendingAutoOpen.current.add(id));

    pendingAutoOpen.current.forEach((id) => {
      const msg = userMessages.find((m) => m.id === id);
      if (!msg) return;
      const docx = (msg.data?.dataSources ?? []).find((d: AttachmentLike) => kindOfFile(d ?? {}) !== null);
      if (!docx) {
        pendingAutoOpen.current.delete(id);
        return;
      }
      if (!isEditableAttachment(docx)) return;
      pendingAutoOpen.current.delete(id);
      void open(docx);
    });
  }, [selectedConversation, messageIsStreaming, open]);

  const panelDocId = usePanelDocId();
  const isOpen = useCallback(
    (source: AttachmentLike) => {
      const docId = docIdBySource.get(attachmentKey(source));
      return !!docId && docId === panelDocId;
    },
    [panelDocId],
  );

  const toggle = useCallback(
    (source: AttachmentLike) => {
      const docId = docIdBySource.get(attachmentKey(source));
      if (docId && docId === getPanelDocId()) closeDocPanel();
      else void open(source);
    },
    [open],
  );
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;

  const [targets, setTargets] = useState<CardTarget[]>([]);
  useEffect(() => {
    const decorate = () => {
      const container = document.querySelector<HTMLElement>('.chatcontainer');
      if (!container) return;
      const next: CardTarget[] = [];
      container.querySelectorAll<HTMLElement>(CARD_SELECTOR).forEach((card) => {
        const source = attachmentFromCard(card);
        if (!isEditableAttachment(source)) return;
        const face = card.querySelector<HTMLElement>(PLACEHOLDER_FACE);
        if (face) next.push({ face, source });
        if (card.hasAttribute(CARD_ATTR)) return;
        card.setAttribute(CARD_ATTR, 'true');
        card.style.cursor = 'pointer';
        card.setAttribute('aria-label', `Open ${source.name ?? 'document'} in the editor`);
        card.addEventListener('click', (e) => {
          if ((e.target as HTMLElement | null)?.closest('button')) return;
          e.preventDefault();
          e.stopPropagation();
          toggleRef.current(attachmentFromCard(card));
        });
      });
      setTargets((prev) =>
        prev.length === next.length && prev.every((t, i) => t.face === next[i].face && t.source.id === next[i].source.id) ? prev : next,
      );
    };

    let debounce: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let observer: MutationObserver | undefined;
    const attach = () => {
      const container = document.querySelector('.chatcontainer');
      if (!container) {
        retry = setTimeout(attach, 200);
        return;
      }
      decorate();
      observer = new MutationObserver(() => {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(decorate, 120);
      });
      observer.observe(container, { childList: true, subtree: true });
    };
    attach();
    return () => {
      if (retry) clearTimeout(retry);
      if (debounce) clearTimeout(debounce);
      observer?.disconnect();
    };
  }, [selectedConversation?.id]);

  return (
    <>
      {targets.map(({ face, source }, i) =>
        createPortal(<OfficeThumbnail attachment={source} open={isOpen(source)} />, face, `office-thumb-${source.id}-${i}`),
      )}
    </>
  );
}

export default DocAttachmentLayer;
