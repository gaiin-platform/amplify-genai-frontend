/**
 * NewAccountSection — new-UI styled Account settings section.
 * PORT: Logic ported from components/Settings/AccountComponents/Account.tsx
 *       DO NOT MODIFY the original component.
 *
 * What this section does (all from original):
 *  - Loads accounts on mount via getAccounts()
 *  - Loads month-to-date cost via getUserMtdCosts() and attributes it per account
 *    (settings/accountCosts — includes API-key spend, which the old string match missed)
 *  - Add account (COA/ID + name + rate limit), delete, edit rate limit inline
 *  - Default account selector
 *  - Save via saveAccounts()
 *  - Wires settingsSave event exactly like the original
 */

import React, { FC, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import {
  IconTrashX,
  IconPlus,
  IconCheck,
  IconX,
  IconEdit,
  IconLoader2,
  IconAlertTriangle,
  IconInfoCircle,
} from '@tabler/icons-react';
import HomeContext from '@/components/Home/home.context';
import { AccountsVersion, getAccounts, saveAccounts } from '@/services/accountService';
import { getAdminConfigs } from '@/services/adminService';
import { Account, getDefaultAccount, noCoaAccount, normalizeAccounts } from '@/types/accounts';
import {
  formatRateLimit,
  PeriodType,
  RateLimit,
  rateLimitObj,
  UNLIMITED,
  periodTypes,
} from '@/types/rateLimit';
import { getUserMtdCosts, UserMtdCosts } from '@/services/mtdCostService';
import { fetchAllApiKeys } from '@/services/apiKeysService';
import {
  AccountCost,
  KeyAccountMap,
  attributeAccountCosts,
  buildKeyAccountMap,
  describeAccountCost,
} from '@/components/NewUI/settings/accountCosts';
import { formatCurrency } from '@/utils/app/data';
import toast from 'react-hot-toast';
import { ConfirmDialog } from '@/components/NewUI/shared/ConfirmDialog';
import { InfoTooltip } from '@/components/NewUI/shared/InfoTooltip';
import { NewUILoadingStatus } from '@/components/NewUI/shared/NewUILoadingStatus';

// ─────────────────────────────────────────────────────────────────────────────
// Inline new-UI styled RateLimiter
// (does not modify RateLimit.tsx — this is a styled port for the new UI)
// ─────────────────────────────────────────────────────────────────────────────

const NewRateLimiter: FC<{
  period: PeriodType;
  setPeriod: (p: PeriodType) => void;
  rate: string;
  setRate: (r: string) => void;
  allowUnlimited?: boolean;
}> = ({ period, setPeriod, rate, setRate, allowUnlimited = false }) => {
  const formatDollar = (value: string): string => {
    if (value.length > 8) return rate;
    const numericValue = value.replace(/[^\d]/g, '');
    const integerValue = parseInt(numericValue, 10);
    if (isNaN(integerValue)) return '$0.00';
    const dollars = Math.floor(integerValue / 100);
    const cents = integerValue % 100;
    return `$${dollars}.${cents.toString().padStart(2, '0')}`;
  };

  const inputSty: React.CSSProperties = {
    height: '30px',
    background: 'var(--bg-app)',
    border: '1px solid var(--border-subtle)',
    borderRadius: '6px',
    padding: '0 10px',
    fontSize: '13px',
    color: 'var(--text-primary)',
    outline: 'none',
  };

  return (
    <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
      <select
        value={period}
        onChange={(e) => setPeriod(e.target.value as PeriodType)}
        style={{ ...inputSty, width: '106px', cursor: 'pointer' }}
      >
        {periodTypes
          .filter((p) => allowUnlimited || p !== 'Unlimited')
          .map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
      </select>
      {period !== UNLIMITED && (
        <input
          type="text"
          placeholder="$0.00"
          value={rate}
          onChange={(e) => setRate(formatDollar(e.target.value))}
          style={{ ...inputSty, width: '76px', textAlign: 'right' }}
        />
      )}
    </div>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// Main component
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_ACCOUNT_NOTICE =
  'All API usage is billed regardless of whether your provided COA (Chart of Accounts) string ' +
  'is valid or recognized. An invalid or unverified COA does not exempt you from charges. ' +
  'You are responsible for all costs incurred under your account. Please ensure your COA is ' +
  'correct and set rate limits that reflect your intended usage.';

interface NewAccountSectionProps {
  onUnsavedChange?: (unsaved: boolean) => void;
}

export const NewAccountSection: FC<NewAccountSectionProps> = ({ onUnsavedChange }) => {
  const { dispatch: homeDispatch } = useContext(HomeContext);
  const { data: session } = useSession();

  // ── Admin-configured account notice message
  const [accountNotice, setAccountNotice] = useState<string>(DEFAULT_ACCOUNT_NOTICE);

  useEffect(() => {
    getAdminConfigs(true).then((result) => {
      if (result.success && result.data) {
        const msg = result.data['accountNoticeMessage'];
        if (typeof msg === 'string' && msg.trim()) {
          setAccountNotice(msg.trim());
        }
      }
    }).catch(() => {/* fall back to default silently */});
  }, []);

  // ── Account state
  const [accounts, setAccounts] = useState<Account[]>([]);
  const defaultAccount = getDefaultAccount(accounts);
  const [loadStatus, setLoadStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [accountsVersion, setAccountsVersion] = useState<AccountsVersion | undefined>();
  const [savedBillingAccountCount, setSavedBillingAccountCount] = useState(0);
  const [deletedSavedAccountCount, setDeletedSavedAccountCount] = useState(0);

  // ── MTD cost state
  const [mtdData, setMtdData] = useState<UserMtdCosts | null>(null);
  const [mtdStatus, setMtdStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  // api_owner_id → account id, so API-key spend can be attributed to the account it bills.
  const [keyAccounts, setKeyAccounts] = useState<KeyAccountMap>({});

  // ── Unsaved-change tracking (persisted changes plus meaningful form drafts)
  const [addedAccounts, setAddedAccounts] = useState<string[]>([]);
  const [hasEdits, setHasEdits] = useState(false);

  // ── Row hover
  const [hoverAccount, setHoverAccount] = useState<number | null>(null);

  // ── Inline rate-limit editing
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editPeriod, setEditPeriod] = useState<PeriodType>(UNLIMITED);
  const [editRate, setEditRate] = useState<string>('');
  const [validationMessage, setValidationMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const isSavingRef = useRef(false);

  // ── Add-account form
  const accountNameRef = useRef<HTMLInputElement>(null);
  const accountIdRef = useRef<HTMLInputElement>(null);
  const [addPeriod, setAddPeriod] = useState<PeriodType>(UNLIMITED);
  const [addRate, setAddRate] = useState<string>('');
  const [accountNameDraft, setAccountNameDraft] = useState('');
  const [accountIdDraft, setAccountIdDraft] = useState('');

  const addFormHasDraft = Boolean(
    accountNameDraft.trim() || accountIdDraft.trim() ||
    addPeriod !== UNLIMITED || addRate.trim(),
  );
  const addFormHasIncompleteDraft = Boolean(
    (accountNameDraft.trim() || accountIdDraft.trim()) &&
    (!accountNameDraft.trim() || !accountIdDraft.trim()),
  );
  const inlineEditHasDraft = editingIndex !== null && (() => {
    const account = accounts[editingIndex];
    if (!account) return false;
    return editPeriod !== (account.rateLimit?.period ?? UNLIMITED) ||
      editRate !== (account.rateLimit?.rate != null ? String(account.rateLimit.rate) : '');
  })();
  const hasPersistableChanges = addedAccounts.length > 0 || hasEdits;
  const unsaved = hasPersistableChanges || addFormHasDraft || inlineEditHasDraft;

  useEffect(() => {
    onUnsavedChange?.(unsaved);
  }, [onUnsavedChange, unsaved]);

  // ── Load accounts on mount and when the user retries a failed read
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoadStatus('loading');
      try {
        const result = await getAccounts();
        if (cancelled) return;
        if (!result.success) {
          setLoadStatus('failed');
          return;
        }
        setAccounts(result.data);
        setAccountsVersion(result.version);
        setSavedBillingAccountCount(result.data.filter(account => account.id !== noCoaAccount.id).length);
        setLoadStatus('ready');
      } catch {
        if (!cancelled) setLoadStatus('failed');
      }
    };
    load();
    return () => { cancelled = true; };
  }, [loadAttempt]);

  // ── Load month-to-date costs (and the user's keys, for attribution) when the section opens
  useEffect(() => {
    if (!session?.user?.email) return;
    let cancelled = false;
    setMtdStatus('loading');
    getUserMtdCosts()
      .then((result) => {
        if (cancelled) return;
        if (result.success) {
          setMtdData(result.data);
          setMtdStatus('ready');
        } else {
          setMtdStatus('error');
        }
      })
      .catch(() => {
        if (!cancelled) setMtdStatus('error');
      });
    // Keys are only used to attribute key spend; if this fails the figures fall back to
    // matching on the account text alone.
    fetchAllApiKeys()
      .then((result: any) => {
        if (!cancelled && result?.success) setKeyAccounts(buildKeyAccountMap(result.data));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [session?.user?.email]);

  // ── Per-account spend (month to date, API keys included)
  const accountCosts: Map<string, AccountCost> = useMemo(
    () => attributeAccountCosts(mtdData?.accounts, accounts.map((a) => a.id), keyAccounts),
    [mtdData, accounts, keyAccounts],
  );

  // ── Add account
  const handleAddAccount = () => {
    const newName = accountNameRef.current?.value?.trim();
    const newId = accountIdRef.current?.value?.trim();
    if (!newName || !newId) {
      setValidationMessage('Please enter both an account name and COA string before adding the account.');
      return;
    }
    if (accounts.some((a) => a.id === newId)) {
      setValidationMessage('An account with this COA string already exists.');
      return;
    }
    const newAccount: Account = {
      id: newId,
      name: newName,
      rateLimit: rateLimitObj(addPeriod, addRate),
    };
    setAccounts([...accounts, newAccount]);
    setAddedAccounts([...addedAccounts, newId]);
    setAccountNameDraft('');
    setAccountIdDraft('');
    setAddPeriod(UNLIMITED);
    setAddRate('');
  };

  // ── Delete account
  const handleDeleteAccount = (account: Account, index: number) => {
    if (account.id === noCoaAccount.id) {
      alert('The "No COA" account cannot be deleted.');
      return;
    }
    if (addedAccounts.includes(account.id)) {
      setAddedAccounts(addedAccounts.filter((id) => id !== account.id));
    } else {
      setDeletedSavedAccountCount(count => count + 1);
      setHasEdits(true);
    }
    setAccounts(normalizeAccounts(accounts.filter((_, row) => row !== index)));
    setEditingIndex(current => current !== null && current > index ? current - 1 : current);
  };

  // ── Inline rate-limit editing
  const handleStartEdit = (index: number) => {
    const acc = accounts[index];
    setEditingIndex(index);
    setEditPeriod(acc.rateLimit?.period ?? UNLIMITED);
    setEditRate(acc.rateLimit?.rate != null ? String(acc.rateLimit.rate) : '');
  };

  const handleConfirmEdit = () => {
    if (editingIndex === null) return;
    const updatedRateLimit = rateLimitObj(editPeriod, editRate);
    setAccounts(
      accounts.map((a, i) =>
        i === editingIndex ? { ...a, rateLimit: updatedRateLimit } : a,
      ),
    );
    setHasEdits(true);
    setEditingIndex(null);
  };

  const handleCancelEdit = () => setEditingIndex(null);

  // ── Save (same logic as original handleSave)
  const handleSave = async () => {
    if (loadStatus !== 'ready' || isSavingRef.current) return;
    if (addFormHasIncompleteDraft) {
      setValidationMessage('Please enter both an account name and COA string before adding the account.');
      return;
    }
    if (!hasPersistableChanges) return;
    if (
      accounts.every(account => account.id === noCoaAccount.id) &&
      deletedSavedAccountCount < savedBillingAccountCount
    ) {
      setSaveError('Some saved accounts are missing. Reload Accounts before saving.');
      return;
    }

    isSavingRef.current = true;
    setIsSaving(true);
    setSaveError(null);
    toast('Saving Account changes...');
    try {
      const updatedAccounts = normalizeAccounts(accounts);
      const result = await saveAccounts(updatedAccounts, accountsVersion);
      if (!result.success) {
        setSaveError(result.message || 'Unable to save accounts. Please try again.');
      } else {
        homeDispatch({ field: 'defaultAccount', value: getDefaultAccount(updatedAccounts) });
        setAccounts(updatedAccounts);
        setAccountsVersion(result.version);
        setSavedBillingAccountCount(updatedAccounts.filter(account => account.id !== noCoaAccount.id).length);
        setDeletedSavedAccountCount(0);
        setHasEdits(false);
        setAddedAccounts([]);
        toast.success('Account changes saved.');
      }
    } catch {
      setSaveError('Unable to save accounts. Please try again.');
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  // ── Wire settingsSave event (same pattern as original)
  useEffect(() => {
    window.addEventListener('settingsSave', handleSave);
    return () => window.removeEventListener('settingsSave', handleSave);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts, accountsVersion, loadStatus, addFormHasIncompleteDraft, hasPersistableChanges, savedBillingAccountCount, deletedSavedAccountCount]);

  // ── Rate-limit warning (ported from original)
  const rateLimitWarning = (() => {
    if (!mtdData) return null;
    for (const account of accounts) {
      const limit = account.rateLimit;
      if (!limit?.rate || limit.period?.toLowerCase() === 'unlimited') continue;
      // Exact-match spend only: the backend checks an account's limit against the cost record
      // for that exact account#actor, not against spend summed across API keys.
      const cost = accountCosts.get(account.id)?.exact;
      if (!cost) continue;
      let spent = 0;
      if (limit.period === 'Daily') spent = cost.dailyCost;
      else if (limit.period === 'Monthly') spent = cost.monthlyCost + cost.dailyCost;
      else if (limit.period === 'Total') spent = cost.totalCost;
      const pct = (spent / limit.rate) * 100;
      if (pct >= 100) return { account, spent, pct, exceeded: true };
      if (pct >= 80) return { account, spent, pct, exceeded: false };
    }
    return null;
  })();

  // ─────────────────────────────────────────────────────────────
  // Shared style helpers
  // ─────────────────────────────────────────────────────────────
  const card: React.CSSProperties = {
    background: 'var(--bg-raised)',
    border: '1px solid var(--border-subtle)',
    borderRadius: '12px',
    padding: '20px',
  };

  const fieldInput: React.CSSProperties = {
    height: '34px',
    width: '100%',
    background: 'var(--bg-app)',
    border: '1px solid var(--border-subtle)',
    borderRadius: '6px',
    padding: '0 10px',
    fontSize: '13px',
    color: 'var(--text-primary)',
    outline: 'none',
    boxSizing: 'border-box',
  };

  // ─────────────────────────────────────────────────────────────
  // Render
  // ─────────────────────────────────────────────────────────────
  if (loadStatus === 'loading') {
    return <NewUILoadingStatus open message="Loading billing accounts…" variant="inline" />;
  }
  if (loadStatus === 'failed') {
    return (
      <div style={{ ...card, color: 'var(--text-error)' }} role="alert">
        <p>Unable to load billing accounts.</p>
        <button type="button" className="mt-2 underline" onClick={() => setLoadAttempt(attempt => attempt + 1)}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <fieldset disabled={isSaving} style={{ display: 'flex', flexDirection: 'column', gap: '16px', border: 0, padding: 0, minWidth: 0 }}>
      <ConfirmDialog
        isOpen={validationMessage !== null}
        title="Account details required"
        message={validationMessage ?? ''}
        confirmLabel="OK"
        cancelLabel="Close"
        variant="neutral"
        onConfirm={() => setValidationMessage(null)}
        onCancel={() => setValidationMessage(null)}
      />

      {/* ─── Important notice callout ─── */}
      <div style={{
        background: 'var(--bg-raised)',
        border: '1px solid var(--border-subtle)',
        borderLeft: '4px solid #f59e0b',
        borderRadius: '8px',
        padding: '12px 16px',
        display: 'flex',
        gap: '10px',
        alignItems: 'flex-start',
        fontSize: '13px',
        color: 'var(--text-secondary)',
      }}>
        <IconAlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1, color: '#f59e0b' }} />
        <span>
          <strong style={{ color: 'var(--text-primary)' }}>Important: </strong>
          {accountNotice}
        </span>
      </div>

      {/* ─── Rate-limit warning banner ─── */}
      {rateLimitWarning && (
        <div style={{
          background: rateLimitWarning.exceeded
            ? 'rgba(239,68,68,0.08)'
            : 'rgba(251,146,60,0.08)',
          border: `1px solid ${rateLimitWarning.exceeded ? '#ef4444' : '#fb923c'}`,
          borderRadius: '8px',
          padding: '12px 16px',
          display: 'flex',
          gap: '10px',
          alignItems: 'flex-start',
          fontSize: '13px',
        }}>
          <IconAlertTriangle
            size={16}
            style={{
              flexShrink: 0,
              marginTop: 1,
              color: rateLimitWarning.exceeded ? '#ef4444' : '#fb923c',
            }}
          />
          <div>
            <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '2px' }}>
              {rateLimitWarning.exceeded
                ? `Rate limit reached on "${rateLimitWarning.account.name}"`
                : `Approaching rate limit on "${rateLimitWarning.account.name}"`}
            </div>
            <div style={{ color: 'var(--text-secondary)' }}>
              Spent{' '}
              <strong>${rateLimitWarning.spent.toFixed(2)}</strong> of{' '}
              <strong>${rateLimitWarning.account.rateLimit.rate?.toFixed(2)}</strong>{' '}
              {rateLimitWarning.account.rateLimit.period?.toLowerCase()} limit (
              {rateLimitWarning.pct.toFixed(0)}% used).{' '}
              {rateLimitWarning.exceeded
                ? 'Your requests are currently being blocked.'
                : 'You are close to your limit.'}
            </div>
          </div>
        </div>
      )}

      {/* ─── Add account form ─── */}
      <div style={card}>
        <h3 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>
          Add New Account
        </h3>
        <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '16px' }}>
          Create a new account with COA string and rate limits
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'flex-end' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 150px' }}>
            <label style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Account Name</label>
            <input
              ref={accountNameRef}
              type="text"
              placeholder="Enter account name"
              value={accountNameDraft}
              onChange={(e) => setAccountNameDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAddAccount()}
              style={fieldInput}
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 150px' }}>
            <label style={{ fontSize: '12px', color: 'var(--text-muted)' }}>COA String</label>
            <input
              ref={accountIdRef}
              type="text"
              placeholder="Enter COA string"
              value={accountIdDraft}
              onChange={(e) => setAccountIdDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAddAccount()}
              style={fieldInput}
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <label style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Rate Limit</label>
            <NewRateLimiter
              period={addPeriod}
              setPeriod={setAddPeriod}
              rate={addRate}
              setRate={setAddRate}
              allowUnlimited
            />
          </div>
          <button
            type="button"
            onClick={handleAddAccount}
            style={{
              height: '34px',
              padding: '0 16px',
              borderRadius: '6px',
              border: 'none',
              background: 'var(--accent)',
              color: '#fff',
              fontSize: '13px',
              fontWeight: 500,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              flexShrink: 0,
              whiteSpace: 'nowrap',
            }}
          >
            <IconPlus size={14} />
            Add Account
          </button>
        </div>
      </div>

      {/* ─── Default account selector ─── */}
      {accounts.length > 0 && (
        <div style={card}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
            <h3 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)', margin: 0 }}>
              Default Account
            </h3>
            <InfoTooltip
              ariaLabel="About the default account"
              text="All usage of Amplify through the user interface is covered by the university. Selecting a default account simply associates that usage with a specific account."
            />
          </div>
          <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '12px' }}>
            Select which account to use by default for new conversations
          </p>
          <select
            id="accountSelect"
            value={defaultAccount.id}
            onChange={(e) => {
              setAccounts(normalizeAccounts(accounts, e.target.value));
              setHasEdits(true);
            }}
            style={{
              width: '100%',
              height: '36px',
              background: 'var(--bg-app)',
              border: '1px solid var(--border-subtle)',
              borderRadius: '6px',
              padding: '0 10px',
              fontSize: '13px',
              color: 'var(--text-primary)',
              outline: 'none',
              cursor: 'pointer',
              boxSizing: 'border-box',
            }}
          >
            {accounts.map((a, index) => (
              <option key={`${a.id}-${index}`} value={a.id}>
                {`${a.name} — ${a.id}`}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* ─── Accounts list ─── */}
      <div style={card}>
        <h3 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>
          Your Accounts
        </h3>
        <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '14px' }}>
          Manage your existing accounts and their settings
        </p>

        {accounts.length === 0 ? (
          <p style={{
            fontSize: '13px',
            color: 'var(--text-muted)',
            fontStyle: 'italic',
            padding: '16px 0',
          }}>
            No accounts yet. Add one above.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
            {accounts.map((account, index) => {
              const isHovered = hoverAccount === index;
              const cost = accountCosts.get(account.id);
              const isEditing = editingIndex === index;
              const isDefault = account.isDefault;

              return (
                <div
                  key={`${account.id}-${index}`}
                  onMouseEnter={() => setHoverAccount(index)}
                  onMouseLeave={() => setHoverAccount(null)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '12px',
                    padding: '11px 12px',
                    background: isHovered ? 'var(--bg-hover)' : 'var(--bg-app)',
                    borderRadius: '8px',
                    transition: 'background 0.1s',
                    minHeight: '48px',
                    flexWrap: 'wrap',
                  }}
                >
                  {/* Name + badge + COA */}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' }}>
                      <span style={{
                        fontSize: '14px',
                        fontWeight: 500,
                        color: 'var(--text-primary)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}>
                        {account.name}
                      </span>
                      {isDefault && (
                        <span style={{
                          fontSize: '11px',
                          fontWeight: 600,
                          color: 'var(--accent)',
                          background: 'rgba(217,119,87,0.12)',
                          borderRadius: '4px',
                          padding: '1px 7px',
                          whiteSpace: 'nowrap',
                        }}>
                          Default
                        </span>
                      )}
                    </div>
                    <div style={{
                      fontSize: '12px',
                      color: 'var(--text-muted)',
                      marginTop: '1px',
                      fontFamily: 'monospace',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}>
                      {account.id}
                    </div>
                  </div>

                  {/* Month-to-date spend, API keys included. Only the general (No COA On File) account
                      shows a cost; accounts with a COA on file do not. */}
                  {account.id === noCoaAccount.id && (
                    <div
                      title={mtdStatus === 'error' ? 'Cost data is unavailable right now.' : describeAccountCost(cost, account.id)}
                      style={{ flexShrink: 0, textAlign: 'right', minWidth: '84px' }}
                    >
                      <div style={{
                        fontSize: '13px',
                        fontWeight: 600,
                        lineHeight: '16px',
                        color: cost && cost.total.totalCost > 10 ? 'var(--text-error)' : 'var(--text-primary)',
                      }}>
                        {mtdStatus === 'loading' ? (
                          <IconLoader2
                            size={14}
                            aria-label="Loading cost"
                            className="motion-safe:animate-spin motion-reduce:animate-none"
                            style={{ color: 'var(--text-muted)' }}
                          />
                        ) : mtdStatus === 'error' ? (
                          <span style={{ color: 'var(--text-muted)' }}>—</span>
                        ) : (
                          formatCurrency(cost?.total.totalCost ?? 0)
                        )}
                      </div>
                      <div style={{ fontSize: '11px', color: 'var(--text-muted)', lineHeight: '14px' }}>This month</div>
                    </div>
                  )}

                  {/* Rate limit — display or edit inline */}
                  {isEditing ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                      <NewRateLimiter
                        period={editPeriod}
                        setPeriod={setEditPeriod}
                        rate={editRate}
                        setRate={setEditRate}
                        allowUnlimited
                      />
                      <button
                        title="Confirm"
                        onClick={handleConfirmEdit}
                        style={{
                          background: 'none',
                          border: 'none',
                          cursor: 'pointer',
                          color: 'var(--accent)',
                          padding: '4px',
                        }}
                      >
                        <IconCheck size={15} />
                      </button>
                      <button
                        title="Cancel"
                        onClick={handleCancelEdit}
                        style={{
                          background: 'none',
                          border: 'none',
                          cursor: 'pointer',
                          color: 'var(--text-muted)',
                          padding: '4px',
                        }}
                      >
                        <IconX size={15} />
                      </button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                      <span style={{
                        fontSize: '12px',
                        color: 'var(--text-secondary)',
                        background: 'var(--bg-active)',
                        borderRadius: '4px',
                        padding: '2px 8px',
                        whiteSpace: 'nowrap',
                      }}>
                        {formatRateLimit(account.rateLimit)}
                      </span>
                      {isHovered && (
                        <button
                          title="Edit rate limit"
                          onClick={() => handleStartEdit(index)}
                          style={{
                            background: 'none',
                            border: 'none',
                            cursor: 'pointer',
                            color: 'var(--text-muted)',
                            padding: '4px',
                            lineHeight: 0,
                          }}
                        >
                          <IconEdit size={14} />
                        </button>
                      )}
                    </div>
                  )}

                  {/* Delete button */}
                  {account.id !== noCoaAccount.id && isHovered && !isEditing && (
                    <button
                      title="Delete account"
                      onClick={() => handleDeleteAccount(account, index)}
                      style={{
                        background: 'none',
                        border: 'none',
                        cursor: 'pointer',
                        color: 'var(--text-muted)',
                        padding: '4px',
                        lineHeight: 0,
                        flexShrink: 0,
                        transition: 'color 0.1s',
                      }}
                      onMouseEnter={(e) =>
                        ((e.currentTarget as HTMLButtonElement).style.color = '#ef4444')
                      }
                      onMouseLeave={(e) =>
                        ((e.currentTarget as HTMLButtonElement).style.color = 'var(--text-muted)')
                      }
                    >
                      <IconTrashX size={16} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {saveError && <p role="alert" style={{ color: 'var(--text-error)' }}>{saveError}</p>}
      {/* ─── Save button ─── */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '4px' }}>
        <button
          onClick={handleSave}
          disabled={(!hasPersistableChanges && !addFormHasIncompleteDraft) || isSaving}
          style={{
            height: '36px',
            padding: '0 20px',
            borderRadius: '8px',
            border: 'none',
            background: (hasPersistableChanges || addFormHasIncompleteDraft) && !isSaving ? 'var(--accent)' : 'var(--bg-active)',
            color: (hasPersistableChanges || addFormHasIncompleteDraft) && !isSaving ? '#fff' : 'var(--text-muted)',
            fontSize: '14px',
            fontWeight: 500,
            cursor: (hasPersistableChanges || addFormHasIncompleteDraft) && !isSaving ? 'pointer' : 'not-allowed',
            transition: 'background 0.15s, color 0.15s',
          }}
        >
          {isSaving ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
              <IconLoader2 size={16} className="motion-safe:animate-spin motion-reduce:animate-none" />
              Saving…
            </span>
          ) : 'Save Changes'}
        </button>
      </div>
    </fieldset>
  );
};

export default NewAccountSection;
