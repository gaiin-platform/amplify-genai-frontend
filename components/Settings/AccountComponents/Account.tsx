import React, { FC, useContext, useEffect, useRef, useState, useCallback } from 'react';
import { useTranslation } from 'next-i18next';
import { IconTrashX, IconPlus, IconCheck, IconX, IconEdit, IconLoader2} from "@tabler/icons-react";
import HomeContext from '@/components/Home/home.context';
import { AccountsVersion, saveAccounts } from "@/services/accountService";
import { Account, getDefaultAccount, noCoaAccount, normalizeAccounts } from "@/types/accounts";
import { RateLimiter } from './RateLimit';
import { formatRateLimit, noRateLimit, PeriodType, RateLimit, rateLimitObj, UNLIMITED } from '@/types/rateLimit';
import ActionButton from '@/components/ReusableComponents/ActionButton';
import toast from 'react-hot-toast';
import { getUserMtdCosts } from '@/services/mtdCostService';
import { useSession } from 'next-auth/react';
import { formatCurrency } from "@/utils/app/data";

interface Props {
    accounts: Account[];
    setAccounts: (a: Account[]) => void;
    defaultAccount: Account; 
    setDefaultAccount: (s:Account) => void;
    setUnsavedChanged: (b: boolean) => void;
    accountsVersion?: AccountsVersion;
    setAccountsVersion: (version?: AccountsVersion) => void;
}

interface AccountCostData {
    accountInfo: string;
    dailyCost: number;
    monthlyCost: number;
    totalCost: number;
}

interface UserMtdData {
    email: string;
    dailyCost: number;
    monthlyCost: number;
    totalCost: number;
    accounts: AccountCostData[];
}


export const isValidCOA = (coa: any) => {
    return coa !== null && coa !== undefined;
}

export const Accounts: FC<Props> = ({ accounts, setAccounts, defaultAccount, setDefaultAccount, setUnsavedChanged, accountsVersion, setAccountsVersion }) => {
    const isSavingRef = useRef(false);
    const [isSaving, setIsSaving] = useState(false);
    const { state: {}, dispatch: homeDispatch } = useContext(HomeContext);
    const { data: session } = useSession();
    const user = session?.user;

    const { t } = useTranslation('settings');

    const accountIdRef = useRef<HTMLInputElement>(null);
    const accountNameRef = useRef<HTMLInputElement>(null);

    const [accountRateLimitPeriod, setAccountRateLimitPeriod] = useState<PeriodType>(UNLIMITED);
    const [accountRateLimitRate, setAccountRateLimitRate] = useState<string>('');
    
    // helps keep track of cases like added act (unsavechanges) -> delete newly addded act (no unsavedchanges)
    const [addedAccounts, setAddedAccounts ] = useState<string[]>([]);
    const [hasEdits, setHasEdits ] = useState(false);

    const [hoverAccount, setHoverAccount] = useState<number | null>(null);
    // MTD Cost state
    const [mtdCostData, setMtdCostData] = useState<UserMtdData | null>(null);
    const [mtdCostLoading, setMtdCostLoading] = useState(false);

    // Fetch MTD costs for current user
    const fetchMTDCosts = async () => {
        if (!user?.email) return;
        
        setMtdCostLoading(true);
        try {
            const result = await getUserMtdCosts();
            // console.log('MTD Costs API Result:', result);
            if (result.success && result.data) setMtdCostData(result.data);
            
        } catch (err) {
            console.error('Error fetching MTD costs:', err);
        } finally {
            setMtdCostLoading(false);
        }
    };


    // Get MTD cost for specific account
    const getAccountMtdCost = (accountId: string) => {
        if (!mtdCostData?.accounts) return null;
        
        // Find all accounts that match the accountId (before the #)
        const matchingAccounts = mtdCostData.accounts.filter(acc => {
            const accIdPart = acc.accountInfo.split('#')[0];
            return accIdPart === accountId;
        });
        
        if (matchingAccounts.length === 0) return null;
        
        // Count unique API keys (amp- entries, excluding NA)
        const uniqueApiKeys = new Set(
            matchingAccounts
                .map(acc => acc.accountInfo.split('#')[1])
                .filter(apiKey => apiKey && apiKey.startsWith('amp-'))
        ).size;
        
        // Accumulate costs
        const totalDailyCost = matchingAccounts.reduce((sum, acc) => sum + acc.dailyCost, 0);
        const totalMonthlyCost = matchingAccounts.reduce((sum, acc) => sum + acc.monthlyCost, 0);
        const totalCost = matchingAccounts.reduce((sum, acc) => sum + acc.totalCost, 0);
        
        return {
            accountInfo: accountId,
            dailyCost: totalDailyCost,
            monthlyCost: totalMonthlyCost,
            totalCost: totalCost,
            uniqueApiKeyCount: uniqueApiKeys
        };
    };

    // Fetch MTD costs on component mount
    useEffect(() => {
        fetchMTDCosts();
    }, [user?.email]);


    const handleAddAccount = () => {
        const newAccountId = accountIdRef.current?.value;
        const newAccountName = accountNameRef.current?.value;
        if (newAccountId && newAccountName && validateCOA(newAccountId)) {
            if (accounts.some(account => account.id === newAccountId)) {
                alert("An account with this COA string already exists.");
                return 
            }
            const updatedAccounts = [...accounts, { id: newAccountId, name: newAccountName, rateLimit: rateLimitObj(accountRateLimitPeriod, accountRateLimitRate)}];
            setAccounts(updatedAccounts);
            setAddedAccounts([...addedAccounts, newAccountId]);

            // Clear input fields after adding an account
            if (accountIdRef.current) accountIdRef.current.value = '';
            if (accountNameRef.current) accountNameRef.current.value = '';
            setAccountRateLimitPeriod(UNLIMITED);
            setAccountRateLimitRate('');
        } 
    };

    const validateCOA = (coa: string) => {
        const isValid = isValidCOA(coa);
        if (!isValid) {
            const message = "Invalid COA\n\n" +
                "This does not look like a valid COA String. If this is a COA String, please verify it is valid. If this is a poet or project number, click OK to accept.\n\n" 


            const userChoice = confirm(message);

            return userChoice;
        }
        return true;
    }

    useEffect(() => {
        setUnsavedChanged(!(addedAccounts.length === 0 && !hasEdits));
    }, [addedAccounts, hasEdits]);

    const handleDeleteAccount = (account: Account, index: number) => {
        if (account.id === noCoaAccount.id) return;
        if (addedAccounts.includes(account.id)) {
            setAddedAccounts(addedAccounts.filter(id => id !== account.id));
        } else {
            setHasEdits(true);
        }
        const remaining = normalizeAccounts(accounts.filter((_, row) => row !== index), defaultAccount.id);
        setAccounts(remaining);
        setDefaultAccount(getDefaultAccount(remaining));
    };
    const handleEdit = (account: Account, rateLimit: RateLimit) => {
        setHasEdits(true);
        setAccounts(accounts.map(row => row === account ? { ...row, rateLimit } : row));
    }

    const handleSave = async () => {
        if (isSavingRef.current || (!hasEdits && addedAccounts.length === 0)) return;

        isSavingRef.current = true;
        setIsSaving(true);
        toast("Saving Account changes...");
        try {
            const updatedAccounts = normalizeAccounts(accounts, defaultAccount.id);
            const result = await saveAccounts(updatedAccounts, accountsVersion);
            if (!result.success) {
                alert(result.message || "Unable to save accounts. Please try again.");
                return;
            }
            const updatedDefault = getDefaultAccount(updatedAccounts);
            setAccounts(updatedAccounts);
            setDefaultAccount(updatedDefault);
            setAccountsVersion(result.version);
            homeDispatch({ field: 'defaultAccount', value: updatedDefault });
            setUnsavedChanged(false);
            setHasEdits(false);
            setAddedAccounts([]);
            toast("Account changes saved.");
        } catch {
            alert("Unable to save accounts. Please try again.");
        } finally {
            isSavingRef.current = false;
            setIsSaving(false);
        }
    };

    useEffect(() => {
        window.addEventListener('settingsSave', handleSave);
        return () => window.removeEventListener('settingsSave', handleSave);
    }, [accounts, accountsVersion, defaultAccount, addedAccounts, hasEdits, homeDispatch, setAccounts, setDefaultAccount, setAccountsVersion, setUnsavedChanged]);

    // Compute rate limit warning for the user: find any account where spend >= 80% of limit
    const rateLimitWarning = (() => {
        if (!mtdCostData) return null;
        for (const account of accounts) {
            const limit = account.rateLimit;
            if (!limit || !limit.rate || limit.period?.toLowerCase() === 'unlimited') continue;
            const cost = getAccountMtdCost(account.id);
            if (!cost) continue;
            let spent = 0;
            if (limit.period === 'Daily') spent = cost.dailyCost;
            else if (limit.period === 'Monthly') spent = cost.dailyCost + cost.monthlyCost;
            else if (limit.period === 'Total') spent = cost.totalCost;
            const pct = (spent / limit.rate) * 100;
            if (pct >= 100) return { account, spent, pct, exceeded: true };
            if (pct >= 80)  return { account, spent, pct, exceeded: false };
        }
        return null;
    })();

    return <fieldset disabled={isSaving} className='accounts-settings-container'>
            <div className="accounts-info-banner">
                <div className="accounts-info-content">
                    <h3 className="accounts-info-title flex flex-row items-center gap-3">Account Management 
                        <div className="accounts-info-icon">💳</div>
                    </h3>
                    <p className="accounts-info-description">
                        Add COA strings for billing charges back to specific accounts.
                        Certain features require at least one COA string. You can edit rate limits and must save your changes to apply them.
                    </p>
                    <div className="mt-3 flex items-start gap-2 rounded-md border border-yellow-400 bg-yellow-50 dark:bg-yellow-900/20 dark:border-yellow-600 px-4 py-3">
                        <span className="text-yellow-600 dark:text-yellow-400 text-lg leading-tight">⚠️</span>
                        <p className="text-sm text-yellow-800 dark:text-yellow-300">
                            <strong>Important:</strong> By configuring a rate limit on an account, you acknowledge that usage up to that limit may result in charges. Any spending beyond what is covered under your plan or organization remains your responsibility. Please set limits that reflect your intended usage.
                        </p>
                    </div>
                </div>
            </div>

            {/* Rate limit warning banner for the user */}
            {rateLimitWarning && (
                <div className={`mx-4 mb-4 flex items-start gap-3 rounded-md border px-4 py-3 ${
                    rateLimitWarning.exceeded
                        ? 'border-red-400 bg-red-50 dark:bg-red-900/20 dark:border-red-600'
                        : 'border-orange-400 bg-orange-50 dark:bg-orange-900/20 dark:border-orange-600'
                }`}>
                    <span className="text-lg leading-tight">
                        {rateLimitWarning.exceeded ? '🚫' : '⚠️'}
                    </span>
                    <div>
                        <p className={`text-sm font-semibold ${rateLimitWarning.exceeded ? 'text-red-800 dark:text-red-300' : 'text-orange-800 dark:text-orange-300'}`}>
                            {rateLimitWarning.exceeded
                                ? `Rate limit reached on account "${rateLimitWarning.account.name}"`
                                : `Approaching rate limit on account "${rateLimitWarning.account.name}"`}
                        </p>
                        <p className={`text-sm mt-0.5 ${rateLimitWarning.exceeded ? 'text-red-700 dark:text-red-400' : 'text-orange-700 dark:text-orange-400'}`}>
                            You have spent <strong>${rateLimitWarning.spent.toFixed(2)}</strong> of your <strong>${rateLimitWarning.account.rateLimit.rate?.toFixed(2)}</strong> {rateLimitWarning.account.rateLimit.period?.toLowerCase()} limit ({rateLimitWarning.pct.toFixed(0)}% used).
                            {rateLimitWarning.exceeded ? ' Your requests are currently being blocked.' : ' You are close to your limit.'}
                        </p>
                    </div>
                </div>
            )}

            <div className="settings-card">
                <div className="settings-card-header flex flex-row items-center gap-4">
                    <h3 className="settings-card-title">Add New Account</h3>
                    <p className="settings-card-description">Create a new account with COA string and rate limits</p>
                </div>
                <div className="settings-card-content">
                <div className="accounts-add-form">
                    <div className="accounts-form-row">
                        <div className="accounts-input-group">
                            <label htmlFor="accountNameInput" className="accounts-input-label">Account Name</label>
                            <input
                                ref={accountNameRef}
                                type="text"
                                id="accountNameInput"
                                placeholder="Enter account name"
                                className="accounts-input"
                            />
                        </div>
                        
                        <div className="accounts-input-group">
                            <label htmlFor="coaStringInput" className="accounts-input-label">COA String</label>
                            <input
                                ref={accountIdRef}
                                type="text"
                                id="coaStringInput"
                                placeholder="Enter COA string"
                                className="accounts-input"
                            />
                        </div>
                        
                        <div className="accounts-input-group">
                            <label className="accounts-input-label">Rate Limit</label>
                            <div className="accounts-rate-limit-wrapper">
                                <RateLimiter
                                    period={accountRateLimitPeriod}
                                    setPeriod={setAccountRateLimitPeriod}
                                    rate={accountRateLimitRate}
                                    setRate={setAccountRateLimitRate}
                                    allowUnlimited={true}
                                />
                            </div>
                        </div>
                        
                        <div className="accounts-add-button-wrapper">
                            <button
                                type="button"
                                title="Add Account"
                                id="addAccountButton"
                                className="accounts-add-button"
                                onClick={handleAddAccount}
                            >
                                <IconPlus size={20} />
                                <span>Add Account</span>
                            </button>
                        </div>
                    </div>
                </div>
                </div>
            </div>

            <div className="settings-card">
                <div className="settings-card-header flex flex-row items-center gap-4">
                    <h3 className="settings-card-title">Default Account</h3>
                    <p className="settings-card-description">Select which account to use by default for new conversations</p>
                </div>
                <div className="settings-card-content mt-[-10px]">
                    <AccountSelect
                        accounts={accounts}
                        defaultAccount={defaultAccount}
                        setDefaultAccount={(a:Account) => {
                            setHasEdits(true);
                            const updated = normalizeAccounts(accounts, a.id);
                            setAccounts(updated);
                            setDefaultAccount(getDefaultAccount(updated));
                        }}
                    />
                </div>
            </div>


            <div className="accounts-list-section">
                <div className="settings-card-header">
                    <h3 className="settings-card-title">Your Accounts</h3>
                    <p className="settings-card-description">Manage your existing accounts and their settings</p>
                </div>

                {accounts.length === 0 ? (
                    <div className="text-center mb-10 text-md italic text-black dark:text-neutral-200">
                        You do not have any accounts set up. Add one above.
                    </div>
                ) : 
                (<>
                    <div className="mb-8">
                        <table className="modern-table hide-last-column w-full mt-4 " style={{boxShadow: 'none'}}>
                            <thead>
                                <tr className="gradient-header hide-last-column">
                                    <th className="px-6 py-1 text-left text-sm font-semibold text-gray-900 dark:text-gray-100">Account Name</th>
                                    <th className="px-6 py-1 text-left text-sm font-semibold text-gray-900 dark:text-gray-100">Account ID</th>
                                    <th className="px-6 py-1 text-left text-sm font-semibold text-gray-900 dark:text-gray-100">MTD Cost</th>
                                    <th className="px-6 py-1 text-left text-sm font-semibold text-gray-900 dark:text-gray-100">Rate Limit</th>
                                </tr>
                            </thead>
                            <tbody >
                                {[...accounts].map((account, index) => {
                                    const accountCost = getAccountMtdCost(account.id);
                                    return (
                                        <tr 
                                            key={index} 
                                            onMouseEnter={() => setHoverAccount(index)} 
                                            onMouseLeave={() => setHoverAccount(null)}
                                        >
                                            <td className="px-6 bg-gray-100 dark:bg-gray-900">
                                                <div className="flex items-center gap-3">
                                                    <span className="font-medium text-gray-900 dark:text-gray-100">{account.name}</span>
                                                    {account.isDefault && <span className="ml-4 accounts-default-badge">Default</span>}
                                                </div>
                                            </td>
                                            <td className="px-6 bg-gray-100 dark:bg-gray-900">
                                                <span className="text-sm text-gray-600 dark:text-gray-400 font-mono">{account.id}</span>
                                            </td>
                                            <td className="px-6 bg-gray-100 dark:bg-gray-900">
                                                {mtdCostLoading ? (
                                                    <span className="ml-2 text-gray-500"><IconLoader2 size={18} className="animate-spin" /></span>
                                                ) : accountCost ? (
                                                    <span 
                                                        className={`font-semibold ${accountCost.totalCost > 10 ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'}`}
                                                        title={account.id !== 'general_account' ? `Used by ${accountCost.uniqueApiKeyCount} API key${accountCost.uniqueApiKeyCount !== 1 ? 's' : ''}` : undefined}
                                                    >
                                                        {formatCurrency(accountCost.totalCost)}
                                                    </span>
                                                ) : (
                                                    <span className="text-gray-500">$0.00</span>
                                                )}
                                            </td>
                                            <td className="px-6 bg-gray-100 dark:bg-gray-900">
                                                <div className="flex items-center mt-3">
                                                    <EditableRateLimit 
                                                        account={account}
                                                        handleAccountEdit={handleEdit}
                                                        showEdit={hoverAccount === index}
                                                    />
                                                </div>
                                            </td>
                                            <td>
                                            <div className="accounts-row-actions">
                                                {account.id !== noCoaAccount.id  && hoverAccount === index ? 
                                                <button
                                                    type="button"
                                                    id="deleteAccount"
                                                    disabled={account.id === noCoaAccount.id}
                                                    className={`ml-6 mt-4 accounts-delete-button ${account.id === noCoaAccount.id ? 'invisible' : 'visible'}`}
                                                    onClick={() => handleDeleteAccount(account, index)}
                                                    title="Delete Account"
                                                    style={{ transform: 'translateX(-8px)' }}
                                                >
                                                    <IconTrashX size={18} />
                                                </button> : <div className="w-[60px]"></div>}
                                            </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>

                </>
                )}
            </div>
        </fieldset>
                        
};




interface SelectProps {
    accounts:  Account[];
    defaultAccount: Account;
    setDefaultAccount: (s:Account) => void;
    showId?: boolean
}

export const AccountSelect: FC<SelectProps> = ({accounts, defaultAccount, setDefaultAccount, showId=true}) => {
    const cn = "mb-2 w-full rounded-lg border border-neutral-500 px-4 py-1 text-neutral-900 shadow focus:outline-none dark:border-neutral-800 dark:border-opacity-50 dark:bg-[#40414F] dark:text-neutral-100  custom-shadow";
    return (
        <> 
        {accounts.length > 0 ? 
        <select className={cn}
            id="accountSelect"
            value={defaultAccount.id}
            onChange={(event) => {
                const selectedAccount = accounts.find(acc => acc.id === event.target.value);
                if (selectedAccount) {
                    setDefaultAccount(selectedAccount);
                }
            }}
        > 
            {accounts.map((account, index) => (
                <option key={`${account.id}-${index}`} value={account.id}>
                    {`${account.name}${showId ? ` - ${account.id}`:""}`}
                </option>
            ))}
        </select>

        :
            <div className={cn}>YOU HAVE NO VALID ACCOUNTS TO LIST</div>
        }
        
        </>
    );
}




interface LabelProps {
    account: Account;
    handleAccountEdit: (account: Account, rateLimit: RateLimit) => void;
    showEdit: boolean;
}

//rateLimit, expiration, accessTypes, account
const EditableRateLimit: FC<LabelProps> = ({ account, handleAccountEdit, showEdit}) => {
    const [displayLabel, setDisplayLabel] = useState<string | null>(formatRateLimit(account.rateLimit));
    const [isEditing, setIsEditing] = useState<boolean>(false);
    const labelRef = useRef<HTMLDivElement>(null);

    const [rateLimitPeriod, setRateLimitPeriod] = useState<PeriodType>(account.rateLimit.period);
    const [rateLimitRate, setRateLimitRate] = useState<string>(account.rateLimit.rate ? String(account.rateLimit.rate) : '0');


    const handleEdit = () => {
        const updatedRateLimit = rateLimitObj(rateLimitPeriod, rateLimitRate);
        handleAccountEdit(account, updatedRateLimit);
        setDisplayLabel(formatRateLimit(updatedRateLimit));
        setIsEditing(false);
    }

    return (
        <div
            ref={labelRef}
            style={{
                whiteSpace:'nowrap',
                overflowWrap: 'break-word',
                position: 'relative',
                flex: 'shrink-0',
            }}
            className={`overflow-auto mb-2 p-2 flex-1 text-sm rounded flex flex-row `}
            id="accountRateLimitHover"
        >
        {!isEditing && <> {displayLabel}</>}

        {isEditing && (
            (
                <div className="flex flex-row gap-2 relative z-40"  >
                 <RateLimiter
                    period={rateLimitPeriod as PeriodType}
                    setPeriod={setRateLimitPeriod}
                    rate={rateLimitRate}
                    setRate={setRateLimitRate}
                    allowUnlimited={true}
                />
                <div>
                    <ActionButton
                        title='Confirm Change'
                        id="confirmChange"
                        className='text-green-500 p-1'
                        handleClick={(e) => {
                            e.stopPropagation();
                            handleEdit();
                        }}
                    >
                        <IconCheck size={18} />

                    </ActionButton>
                    <ActionButton
                        title='Discard Change'
                        id="discardChange"
                        className='text-red-500 p-1'
                        handleClick={(e) => {
                        e.stopPropagation();
                        setIsEditing(false);
                        }}
                    >
                        <IconX size={18} />
                    </ActionButton>
                    </div>
                </div>
              )

        )}

        {!isEditing && <button
            type="button"
            id="editRate"
            disabled={!showEdit}
            className={`accounts-rate-edit-button ${!showEdit ? 'invisible' : 'visible'}`}
            onClick={() => setIsEditing(true)}
            title="Edit Rate Limit"
            style={{ transform: 'translate(8px, -8px)' }}
        >
            <IconEdit size={18} />
        </button>}
        
        </div>
       
    );
}

