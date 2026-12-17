import { doRequestOp } from './doRequestOp';
import type { DocKind } from '@/components/NewUI/docs/docKinds';

const URL_PATH = '/artifacts/docs';
const SERVICE_NAME = 'docs';

export const MAX_DOC_BYTES = 4 * 1024 * 1024;

export type DocSource = 'blank' | 'upload' | 'attachment' | 'ai-create';
export type DocEditor = 'user' | 'ai';

export interface DocMeta {
  docId: string;
  name: string;
  type: DocKind;
  source: DocSource;
  latestVersion: number;
  sizeBytes: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocVersion {
  version: number;
  editedBy: DocEditor;
  sizeBytes: number;
  createdAt: string;
}

export type Result<T> = { success: true; data: T } | { success: false; message: string; code?: string };

const SLICE = 0x8000;

export const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += SLICE) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + SLICE) as unknown as number[]);
  }
  return btoa(binary);
};

export const base64ToBytes = (b64: string): Uint8Array => {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

export const checkDocSize = (bytes: Uint8Array): string | null =>
  bytes.byteLength > MAX_DOC_BYTES
    ? `This document is ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB. The limit is ${MAX_DOC_BYTES / 1024 / 1024} MB.`
    : null;

const request = async <T>(op: Parameters<typeof doRequestOp>[0]): Promise<Result<T>> => {
  const res = await doRequestOp({ ...op, path: URL_PATH, service: SERVICE_NAME });
  if (res?.success) return { success: true, data: res.data as T };
  return { success: false, message: res?.message || 'Request failed.', ...(res?.code ? { code: String(res.code) } : {}) };
};

export const createDoc = (name: string, bytes: Uint8Array, source: DocSource, kind: DocKind = 'docx', sourceKey?: string) => {
  const tooBig = checkDocSize(bytes);
  if (tooBig) return Promise.resolve<Result<{ doc: DocMeta; existing?: boolean }>>({ success: false, message: tooBig });
  return request<{ doc: DocMeta; existing?: boolean }>({
    method: 'POST',
    path: URL_PATH,
    op: '/create',
    data: { name, type: kind, source, content: bytesToBase64(bytes), ...(sourceKey ? { sourceKey } : {}) },
  });
};

export interface SaveVersionOptions {
  sessionId?: string;
  replace?: boolean;
}

export const saveDocVersion = (
  docId: string,
  version: number,
  bytes: Uint8Array,
  editedBy: DocEditor = 'user',
  options: SaveVersionOptions = {},
) => {
  const tooBig = checkDocSize(bytes);
  if (tooBig) return Promise.resolve<Result<{ doc: DocMeta }>>({ success: false, message: tooBig });
  return request<{ doc: DocMeta }>({
    method: 'POST',
    path: URL_PATH,
    op: '/save_version',
    data: {
      docId,
      version,
      editedBy,
      content: bytesToBase64(bytes),
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      ...(options.replace ? { replace: true } : {}),
    },
  });
};

export const findDocForSource = (sourceKey: string) =>
  request<{ doc: DocMeta | null }>({ method: 'GET', path: URL_PATH, op: '/for_source', queryParams: { sourceKey } });

export const listDocs = async (): Promise<Result<{ docs: DocMeta[] }>> => {
  const docs: DocMeta[] = [];
  const seen = new Set<string>();
  let cursor: string | null | undefined;
  do {
    const res = await request<{ docs: DocMeta[]; nextCursor?: string | null }>({
      method: 'GET',
      path: URL_PATH,
      op: '/list',
      ...(cursor ? { queryParams: { cursor } } : {}),
    });
    if (!res.success) return res;
    docs.push(...res.data.docs);
    cursor = res.data.nextCursor;
    if (cursor && seen.has(cursor)) break;
    if (cursor) seen.add(cursor);
  } while (cursor);
  return { success: true, data: { docs } };
};

export const getDoc = async (docId: string, version?: number): Promise<Result<{ doc: DocMeta; version: number; bytes: Uint8Array }>> => {
  const queryParams: Record<string, string> = { docId };
  if (version !== undefined) queryParams.version = String(version);
  const res = await request<{ doc: DocMeta; version: number; content: string }>({
    method: 'GET',
    path: URL_PATH,
    op: '/get',
    queryParams,
  });
  if (!res.success) return res;
  return { success: true, data: { doc: res.data.doc, version: res.data.version, bytes: base64ToBytes(res.data.content) } };
};

export const listDocVersions = (docId: string) =>
  request<{ versions: DocVersion[] }>({ method: 'GET', path: URL_PATH, op: '/versions', queryParams: { docId } });

export const renameDoc = (docId: string, name: string) =>
  request<{ doc: DocMeta }>({ method: 'POST', path: URL_PATH, op: '/rename', data: { docId, name } });

export const deleteDoc = (docId: string) =>
  request<{ docId: string }>({ method: 'DELETE', path: URL_PATH, op: '/delete', queryParams: { docId } });
