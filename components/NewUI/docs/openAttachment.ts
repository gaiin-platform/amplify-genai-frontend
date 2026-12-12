import { getFileDownloadUrl } from '@/services/fileService';
import { createDoc, findDocForSource, type DocMeta, type Result } from '@/services/docsService';

import { DOC_KINDS, kindOfFile, type DocKind } from './docKinds';
import { docNameFromFile } from './docsLibraryModel';

export interface AttachmentLike {
  id?: string;
  name?: string;
  type?: string;
  groupId?: string;
}

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

export const editableKindOf = (a: AttachmentLike | undefined | null): DocKind | null =>
  a?.id ? kindOfFile(a) : null;

export const isEditableAttachment = (a: AttachmentLike | undefined | null): boolean => editableKindOf(a) !== null;


export const attachmentKey = (a: AttachmentLike): string => (a.id ?? '').replace(/^s3:\/\//, '');

export const docIdBySource = new Map<string, string>();

export async function findSourceDoc(key: string, find: typeof findDocForSource = findDocForSource): Promise<DocMeta | null> {
  const found = await find(key);
  const doc = found.success ? found.data.doc : null;
  if (doc) docIdBySource.set(key, doc.docId);
  return doc;
}

export interface OpenAttachmentDeps {
  find?: typeof findDocForSource;
  create?: typeof createDoc;
  downloadUrl?: typeof getFileDownloadUrl;
  fetchBytes?: (url: string) => Promise<Uint8Array>;
}

const defaultFetchBytes = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
};

export async function downloadAttachment(
  attachment: AttachmentLike,
  { downloadUrl = getFileDownloadUrl, fetchBytes = defaultFetchBytes }: Pick<OpenAttachmentDeps, 'downloadUrl' | 'fetchBytes'> = {},
): Promise<Uint8Array | null> {
  const link = await downloadUrl(attachmentKey(attachment), attachment.groupId);
  return link.success && link.downloadUrl ? fetchBytes(link.downloadUrl) : null;
}

export async function docIdForAttachment(
  attachment: AttachmentLike,
  deps: OpenAttachmentDeps = {},
): Promise<Result<{ docId: string }>> {
  const find = deps.find ?? findDocForSource;
  const create = deps.create ?? createDoc;

  const kind = editableKindOf(attachment);
  if (!kind) return { success: false, message: 'Only Word (.docx), Excel (.xlsx) and PowerPoint (.pptx) attachments can be opened in the editor.' };
  const info = DOC_KINDS[kind];
  const key = attachmentKey(attachment);

  const existing = await findSourceDoc(key, find);
  if (existing) return { success: true, data: { docId: existing.docId } };

  let downloaded: Uint8Array | null;
  try {
    downloaded = await downloadAttachment(attachment, deps);
  } catch (e) {
    return { success: false, message: `Could not download the attached file. ${(e as Error).message}` };
  }
  if (!downloaded) return { success: false, message: 'Could not get the attached file.' };
  const bytes = downloaded;
  if (!ZIP_MAGIC.every((b, i) => bytes[i] === b)) {
    return { success: false, message: `The attached file is not a valid .${info.extension}.` };
  }

  const created = await create(docNameFromFile(attachment.name ?? `Attachment.${info.extension}`, info.untitled), bytes, 'attachment', kind, key);
  if (!created.success) return created;
  docIdBySource.set(key, created.data.doc.docId);
  return { success: true, data: { docId: created.data.doc.docId } };
}

export function createNewMessageTracker() {
  const seen = new Map<string, Set<string>>();
  return (conversationId: string, messageIds: string[]): string[] => {
    const known = seen.get(conversationId);
    if (!known) {
      seen.set(conversationId, new Set(messageIds));
      return [];
    }
    const fresh = messageIds.filter((id) => !known.has(id));
    fresh.forEach((id) => known.add(id));
    return fresh;
  };
}
