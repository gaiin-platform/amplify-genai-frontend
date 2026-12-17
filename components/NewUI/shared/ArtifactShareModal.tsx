/**
 * ArtifactShareModal — share an artifact live, and manage who has access.
 *
 * Unlike NewUIShareModal (which sends a copy through /state/share), this grants read
 * access to the artifact itself: recipients see every version, including ones made
 * after sharing, until the owner removes them here. Recipients can't edit or reshare.
 *
 * Reuses the New UI share pieces: EmailChipsInput, resolveUsernameForEmail,
 * interpretShareResult and SignInRequiredNote.
 *
 * Location: components/NewUI/shared/ArtifactShareModal.tsx
 */
import { IconCheck, IconLoader2, IconX } from '@tabler/icons-react';
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSession } from 'next-auth/react';
import toast from 'react-hot-toast';

import HomeContext from '@/components/Home/home.context';
import { getUserIdentifier } from '@/utils/app/data';
import {
  type ArtifactAccessEntry,
  getArtifactAccess,
  revokeArtifactAccess,
  shareArtifactAccess,
} from '@/services/artifactsService';

import type { ArtifactLibraryItem } from './artifactLibraryModel';
import {
  MAX_ARTIFACT_SHARE_MESSAGE_LENGTH,
  artifactShareKeys,
  artifactShareLineage,
  artifactShareLineageHint,
  failedShareRecipients,
  normalizeAccessList,
  outsideOrganization,
  outsideOrganizationMessage,
} from './artifactSharing';
import { EmailChipsInput } from './EmailChipsInput';
import { looksLikeEmail, resolveUsernameForEmail } from './emailSuggestions';
import { interpretShareResult, noneSignedInMessage, partialSignedInMessage } from './shareOutcome';
import { SignInRequiredNote } from './SignInRequiredNote';

interface Props {
  item: ArtifactLibraryItem;
  onClose: () => void;
  /** Called after a share, so the Library can pick up a lineage the server just stamped. */
  onShared?: () => void;
}

const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--text-secondary)',
  marginBottom: 6,
  letterSpacing: '0.05em',
  textTransform: 'uppercase',
};

export const ArtifactShareModal: React.FC<Props> = ({ item, onClose, onShared }) => {
  const { state: { amplifyUsers, statsService } } = useContext(HomeContext);
  const { data: session } = useSession();
  const sharedBy = getUserIdentifier(session?.user) ?? '';

  const [mounted, setMounted] = useState(false);
  const [recipients, setRecipients] = useState<string[]>([]);
  const [recipientInput, setRecipientInput] = useState('');
  const [inputError, setInputError] = useState('');
  const [message, setMessage] = useState('');
  const [isSharing, setIsSharing] = useState(false);
  const [shareError, setShareError] = useState('');
  const [notSignedIn, setNotSignedIn] = useState<string[]>([]);
  const [outsideOrg, setOutsideOrg] = useState<{ emails: string[]; message?: string }>({ emails: [] });
  const [failedEmails, setFailedEmails] = useState<string[]>([]);
  const [shared, setShared] = useState(false);

  const [lineageId, setLineageId] = useState(() => artifactShareLineage(item));
  const [access, setAccess] = useState<ArtifactAccessEntry[]>([]);
  const [accessLoading, setAccessLoading] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setMounted(true);
    const t = window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => window.clearTimeout(t);
  }, []);

  useEffect(() => () => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const loadAccess = useCallback(async (lineage: string) => {
    setAccessLoading(true);
    try {
      const result = await getArtifactAccess(lineage);
      if (result?.success) setAccess(normalizeAccessList(result.data));
    } catch {
      // The list is a convenience; sharing still works without it.
    } finally {
      setAccessLoading(false);
    }
  }, []);

  useEffect(() => {
    if (lineageId) void loadAccess(lineageId);
  }, [lineageId, loadAccess]);

  const displayName = (user: string) => amplifyUsers?.[user] || user;
  const selfIdentifiers = useMemo(
    () => [sharedBy, session?.user?.email ?? ''].filter(Boolean) as string[],
    [sharedBy, session?.user?.email],
  );
  const hasAccess = useMemo(
    () => access.flatMap((entry) => [entry.user, displayName(entry.user)].map((v) => v.toLowerCase())),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [access, amplifyUsers],
  );

  const handleShare = async () => {
    const typed = recipientInput.trim().replace(/,/g, '').toLowerCase();
    let finalRecipients = recipients;
    if (typed) {
      if (!looksLikeEmail(typed)) {
        setInputError('Please enter a valid email address');
        return;
      }
      finalRecipients = recipients.some((r) => r.toLowerCase() === typed) ? recipients : [...recipients, typed];
      setRecipients(finalRecipients);
      setRecipientInput('');
    }
    if (!finalRecipients.length) return;

    const keys = artifactShareKeys(item);
    if (!keys.length) {
      setShareError('This artifact has not been saved yet.');
      return;
    }

    setIsSharing(true);
    setShareError('');
    try {
      const sentAs = finalRecipients.map((email) => resolveUsernameForEmail(email, amplifyUsers));
      const result = await shareArtifactAccess(keys, sentAs, message.trim(), artifactShareLineageHint(item));
      const refused = outsideOrganization(result, finalRecipients, sentAs);
      // The server takes back access from anyone it couldn't deliver to
      const failed = failedShareRecipients(result, finalRecipients, sentAs);
      setFailedEmails(failed);
      // The server checks the organization domain; its "outside" list is not "never signed in"
      const outcome = interpretShareResult(
        result,
        finalRecipients.filter((email) => !refused.includes(email)),
        sentAs.filter((_, i) => !refused.includes(finalRecipients[i])),
      );
      setOutsideOrg({ emails: refused, message: result?.message });
      if (!result?.success && refused.length) {
        setShareError(outsideOrganizationMessage(refused, result?.message));
        return;
      }
      if (outcome.status === 'none') {
        setShareError(noneSignedInMessage(outcome.notSignedIn));
        return;
      }
      if (!result?.success) {
        setShareError(result?.message || 'Sharing failed. Please try again.');
        return;
      }
      const reached = outcome.reached.filter((email) => !failed.includes(email));
      statsService?.trackEvent?.('Item Shared', {
        'Item Type': 'artifact',
        'Recipient Count': reached.length,
        'Has Note': message.trim().length > 0,
      });
      const lineage = typeof result.data?.lineageId === 'string' ? result.data.lineageId : lineageId;
      setLineageId(lineage);
      if (lineage) void loadAccess(lineage);
      onShared?.();
      // Keep anyone it failed for in the box so Share retries just them
      setRecipients(failed);
      if (!failed.length) setMessage('');
      setShared(true);
      setNotSignedIn(outcome.notSignedIn);
      if (outcome.status === 'all' && !refused.length && !failed.length) {
        closeTimerRef.current = window.setTimeout(() => setShared(false), 2000);
      }
    } catch {
      setShareError('An unexpected error occurred. Please try again.');
    } finally {
      setIsSharing(false);
    }
  };

  const handleRemove = async (user: string) => {
    if (!lineageId) return;
    setRemoving(user);
    try {
      const result = await revokeArtifactAccess(lineageId, [user]);
      if (!result?.success) {
        toast.error(result?.message || 'Unable to remove access');
        return;
      }
      setAccess((current) => current.filter((entry) => entry.user !== user));
      toast.success(`${displayName(user)} no longer has access`);
    } catch {
      toast.error('Unable to remove access');
    } finally {
      setRemoving(null);
    }
  };

  if (!mounted || typeof document === 'undefined') return null;

  const canShare = (recipients.length > 0 || looksLikeEmail(recipientInput)) && !isSharing;
  const versionCount = item.versions.length || 1;
  const muted = { color: 'var(--text-muted)' };

  return createPortal(
    <div
      className="fixed inset-0 z-[10012] flex items-center justify-center p-4"
      data-new-ui-shell="true"
      style={{ backgroundColor: 'rgba(0,0,0,.5)' }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="artifact-share-title"
        className="flex flex-col w-full max-w-[560px] max-h-[90dvh] rounded-[14px] border shadow-2xl"
        style={{ backgroundColor: 'var(--bg-raised)', borderColor: 'var(--border-subtle)' }}
      >
        <header className="flex items-start gap-3 px-6 pt-5 pb-4 flex-shrink-0">
          <div className="min-w-0 flex-1">
            <h2 id="artifact-share-title" className="truncate text-[18px] font-bold" style={{ color: 'var(--text-primary)' }}>
              Share “{item.name}”
            </h2>
            <p className="text-[12px] mt-1" style={muted}>
              People you add can view {versionCount > 1 ? `all ${versionCount} versions` : 'it'} and every future edit. They can’t change or reshare it. Only people in your organization can be added.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="h-8 w-8 flex-shrink-0 rounded-[8px] flex items-center justify-center"
            style={{ color: 'var(--text-secondary)' }}
          >
            <IconX size={20} />
          </button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-5 flex flex-col gap-5">
          {shared && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-[8px] border px-3 py-2 text-[13px]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)', backgroundColor: 'var(--bg-app)' }}
            >
              <IconCheck size={16} className="mt-0.5 flex-shrink-0" style={{ color: 'var(--accent)' }} />
              <span>
                Shared.
                {notSignedIn.length > 0 && ` ${partialSignedInMessage(notSignedIn)} Once they sign in, you can share with them again.`}
                {outsideOrg.emails.length > 0 && ` ${outsideOrganizationMessage(outsideOrg.emails)}`}
                {failedEmails.length > 0 && ` Couldn’t share with ${failedEmails.join(', ')}. Select Share to try again.`}
              </span>
            </div>
          )}

          <div>
            <label htmlFor="artifact-share-recipients" style={labelStyle}>Share with</label>
            <EmailChipsInput
              selected={recipients}
              onChange={setRecipients}
              placeholder="Search or type an email…"
              placeholderWithSelection="Add another address…"
              fontSize={14}
              inputValue={recipientInput}
              onInputChange={(value) => {
                setRecipientInput(value);
                if (inputError) setInputError('');
              }}
              onError={setInputError}
              invalid={!!inputError}
              excludeEmails={[...selfIdentifiers, ...hasAccess]}
              inputRef={inputRef}
              inputId="artifact-share-recipients"
              ariaLabel="Share with — email addresses"
              disabled={isSharing}
            />
            {inputError
              ? <p className="mt-1 text-[12px]" style={{ color: '#e05252' }}>{inputError}</p>
              : <p className="mt-1 text-[12px]" style={muted}>Pick a suggestion, or press Enter, comma, or Tab to add an address</p>}
            <SignInRequiredNote action="share" />
          </div>

          <div>
            <label htmlFor="artifact-share-message" style={labelStyle}>
              Message <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>(optional)</span>
            </label>
            <textarea
              id="artifact-share-message"
              value={message}
              onChange={(event) => setMessage(event.target.value.slice(0, MAX_ARTIFACT_SHARE_MESSAGE_LENGTH))}
              placeholder="Add a note about what you’re sharing…"
              rows={2}
              disabled={isSharing}
              className="w-full rounded-[8px] border px-3 py-2 text-[14px] leading-normal resize-none focus:outline-none"
              style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-app)', color: 'var(--text-primary)' }}
            />
            <p className="mt-1 text-[12px] text-right" style={muted}>{message.length}/{MAX_ARTIFACT_SHARE_MESSAGE_LENGTH}</p>
          </div>

          {shareError && (
            <p
              role="alert"
              className="m-0 rounded-[8px] border px-3 py-2 text-[13px]"
              style={{ color: '#e05252', backgroundColor: 'rgba(224,82,82,.1)', borderColor: 'rgba(224,82,82,.25)' }}
            >
              {shareError}
            </p>
          )}

          <div data-new-ui-artifact-access="true">
            <p style={labelStyle}>People with access</p>
            {accessLoading && !access.length ? (
              <p className="flex items-center text-[13px]" style={muted}>
                <IconLoader2 size={14} className="motion-safe:animate-spin motion-reduce:animate-none mr-2" /> Loading…
              </p>
            ) : access.length === 0 ? (
              <p className="text-[13px]" style={muted}>Only you.</p>
            ) : (
              <ul className="flex flex-col rounded-[8px] border overflow-hidden" style={{ borderColor: 'var(--border-subtle)' }}>
                {access.map((entry) => (
                  <li
                    key={entry.user}
                    className="flex items-center gap-2 px-3 py-2 border-b last:border-b-0"
                    style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-app)' }}
                  >
                    <span className="min-w-0 flex-1 truncate text-[13px]" style={{ color: 'var(--text-primary)' }} title={entry.user}>
                      {displayName(entry.user)}
                    </span>
                    <span className="text-[12px] flex-shrink-0" style={muted}>Can view</span>
                    <button
                      type="button"
                      disabled={removing === entry.user}
                      onClick={() => void handleRemove(entry.user)}
                      aria-label={`Remove access for ${displayName(entry.user)}`}
                      className="h-7 px-2 rounded-[6px] border text-[12px] disabled:opacity-60"
                      style={{ color: 'var(--text-secondary)', borderColor: 'var(--border-subtle)' }}
                    >
                      {removing === entry.user
                        ? <IconLoader2 size={12} className="motion-safe:animate-spin motion-reduce:animate-none" />
                        : 'Remove'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <footer className="flex justify-end gap-2 px-6 pt-3 pb-5 border-t flex-shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded-[8px] border text-[13px] font-medium"
            style={{ color: 'var(--text-secondary)', borderColor: 'var(--border-subtle)' }}
          >
            Done
          </button>
          <button
            type="button"
            onClick={canShare ? () => void handleShare() : undefined}
            disabled={!canShare}
            aria-label="Share artifact"
            className="h-9 px-5 rounded-[8px] text-[13px] font-medium inline-flex items-center justify-center gap-1.5 min-w-[90px]"
            style={{
              color: canShare ? 'var(--accent-fg)' : 'var(--text-muted)',
              backgroundColor: canShare ? 'var(--accent)' : 'var(--bg-active)',
            }}
          >
            {isSharing
              ? <><IconLoader2 size={14} className="motion-safe:animate-spin motion-reduce:animate-none" /> Sharing…</>
              : 'Share →'}
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  );
};

export default ArtifactShareModal;
