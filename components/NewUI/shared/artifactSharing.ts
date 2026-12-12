/**
 * Live artifact sharing — the pieces ArtifactShareModal and the Library share.
 *
 * A share gives read access to the whole artifact (every version, now and future)
 * until the owner removes it; nothing is copied. The server ties versions together
 * by lineageId, and an older stack saved without one gets it on first share, so the
 * request sends every version's key and the response says which lineage it used.
 *
 * Pure helpers only, no React.
 */
import type { ArtifactAccessEntry } from '@/services/artifactsService';

import type { ArtifactLibraryItem } from './artifactLibraryModel';
import { isOwnArtifact } from './artifactLibraryModel';

/** Mirrors the backend's limit (`MAX_SHARE_MESSAGE_LENGTH`). */
export const MAX_ARTIFACT_SHARE_MESSAGE_LENGTH = 500;

/** Every version's key, oldest first, de-duplicated. */
export function artifactShareKeys(item: ArtifactLibraryItem): string[] {
  const versions = item.versions.length ? item.versions : [item];
  const keys = versions
    .map((version) => version.artifact.key)
    .filter((key): key is string => typeof key === 'string' && key.length > 0);
  return Array.from(new Set(keys));
}

/** The lineage access is recorded under; undefined until an older stack is first shared. */
export function artifactShareLineage(item: ArtifactLibraryItem): string | undefined {
  const versions = item.versions.length ? item.versions : [item];
  const lineage = versions.map((version) => version.artifact.lineageId).find(Boolean);
  return typeof lineage === 'string' ? lineage : undefined;
}

/**
 * The lineage to ask the server to stamp on versions saved without one: the chat's
 * artifact id when a loaded chat ties the stack together. Later versions from that chat
 * are saved under it, so they reach the people it was shared with.
 */
export function artifactShareLineageHint(item: ArtifactLibraryItem): string | undefined {
  return artifactShareLineage(item) ?? item.lineageHint;
}

/**
 * Typed addresses the server could not deliver the share to (`data.failed`). It takes
 * back their access, so they are not shared with and can be retried.
 */
export function failedShareRecipients(result: unknown, emails: string[], sentAs: string[]): string[] {
  const failed = (result as { data?: { failed?: unknown } } | null)?.data?.failed;
  if (!Array.isArray(failed) || failed.length === 0) return [];
  const ids = new Set(failed.filter((v): v is string => typeof v === 'string').map((v) => v.trim().toLowerCase()));
  return emails.filter((email, i) => ids.has(email.trim().toLowerCase()) || ids.has(String(sentAs[i] ?? '').trim().toLowerCase()));
}

/**
 * Any of your own saved artifacts can be shared. A share covers exactly the versions on
 * the row; for older saves without a lineage (stacked by name) the server stamps one
 * lineage on all of them, so from then on they stay linked as the user saw them.
 */
export function canShareArtifact(item: ArtifactLibraryItem): boolean {
  return isOwnArtifact(item.artifact) && artifactShareKeys(item).length > 0;
}

/** People with access, newest share first; tolerates the server sending anything. */
export function normalizeAccessList(value: unknown): ArtifactAccessEntry[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is ArtifactAccessEntry => Boolean(entry) && typeof entry.user === 'string' && entry.user.length > 0)
    .sort((a, b) => String(b.sharedAt ?? '').localeCompare(String(a.sharedAt ?? '')));
}

/** "Shared by a@x.edu · Nov 5, 2026" for a live share's row. */
export function sharedByLabel(item: ArtifactLibraryItem, displayName = (user: string) => user): string {
  const owner = item.artifact.sharedBy;
  if (!owner) return '';
  const sharedAt = item.artifact.sharedAt ? Date.parse(item.artifact.sharedAt) : NaN;
  const date = Number.isFinite(sharedAt)
    ? new Date(sharedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : '';
  return `Shared by ${displayName(owner)}${date ? ` · ${date}` : ''}`;
}

/**
 * Typed addresses the server refused because they are outside the organization's email
 * domain (`outsideOrganization` holds the resolved ids, which may be the usernames sent).
 */
export function outsideOrganization(result: unknown, emails: string[], sentAs: string[]): string[] {
  const outside = (result as { outsideOrganization?: unknown } | null)?.outsideOrganization;
  if (!Array.isArray(outside) || outside.length === 0) return [];
  const refused = new Set(outside.filter((v): v is string => typeof v === 'string').map((v) => v.trim().toLowerCase()));
  return emails.filter((email, i) => refused.has(email.trim().toLowerCase()) || refused.has(String(sentAs[i] ?? '').trim().toLowerCase()));
}

/** "Not shared with a@gmail.com — artifacts can only be shared within your organization." */
export function outsideOrganizationMessage(emails: string[], serverMessage?: string): string {
  const who = emails.length <= 1 ? emails[0] ?? '' : `${emails.slice(0, -1).join(', ')} and ${emails[emails.length - 1]}`;
  const rule = serverMessage && /only be shared with/i.test(serverMessage)
    ? serverMessage
    : 'Artifacts can only be shared within your organization.';
  return who ? `Not shared with ${who}. ${rule}` : rule;
}
