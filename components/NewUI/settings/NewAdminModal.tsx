/**
 * NewAdminModal — New-UI two-column admin panel.
 *
 * Visual shell is identical to NewSettingsModal (left rail nav + right scrollable pane).
 * The old AdminUI top-tabs become left-rail nav items.
 * All tab content components are the same (unchanged).
 *
 * Tabs (as left-rail nav items):
 *   Configurations | Supported Models | Application Variables | OpenAI Endpoints
 *   Feature Flags  | Feature Data     | Ops | Embeddings
 *   Connectors (conditional) | Critical Errors (conditional)
 *
 * Entry points (same as before, now opens this modal instead of AdminUI):
 *   - NewSettingsModal "Admin Panel" nav item
 *   - NewSidebar "Admin" nav item
 *   - AccountMenu "Admin Panel" button
 */
import {
  IconAdjustments,
  IconAlertTriangle,
  IconCheck,
  IconCpu,
  IconCurrencyDollar,
  IconDatabase,
  IconDatabaseImport,
  IconDeviceFloppy,
  IconFileText,
  IconFlag,
  IconNetwork,
  IconRefresh,
  IconSearch,
  IconToggleRight,
  IconVariable,
  IconX,
} from '@tabler/icons-react';
import dynamic from 'next/dynamic';
import React, {
  FC,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import toast from 'react-hot-toast';

import {
  getAdminConfigs,
  getAvailableModels,
  getFeatureFlags,
  getPowerPoints,
  updateAdminConfigs,
} from '@/services/adminService';
import { checkActiveIntegrations } from '@/services/oauthIntegrationsService';

import { adminConfigLabel, adminTabHasChanges, CONNECTORS_LABEL } from '@/utils/app/admin';
import {
  DOCUMENTATION_URL_ERROR,
  getActiveSupportEmail,
  normalizeDocumentationUrl,
} from '@/utils/app/deploymentContact';
import { AMPLIFY_ASSISTANTS_GROUP_NAME } from '@/utils/app/amplifyAssistants';

import {
  AdminConfigTypes,
  AdminTab,
  DOCUMENT_RETENTION_MAX_DAYS,
  DOCUMENT_RETENTION_MIN_DAYS,
  DefaultModelsConfig,
  DocumentRetention,
  FeatureFlagConfig,
  SupportedModel,
  SupportedModelsConfig,
  SystemPromptsConfig,
  documentRetentionDaysAreValid,
} from '@/types/admin';
import { ConversationStorage } from '@/types/conversationStorage';
import {
  AdminWebSearchConfig,
  IntegrationSecretsMap,
  IntegrationsMap,
  ProviderSettingsMap,
  integrationProviders,
  integrationProvidersList,
} from '@/types/integrations';
import {
  RateLimit,
  RateLimits,
  noRateLimit,
  normalizeRateLimits,
} from '@/types/rateLimit';

import HomeContext from '@/components/Home/home.context';

import {
  ConnectorsLoadStatus,
  mergeSupportedIntegrations,
  shouldLoadConnectors,
} from '@/components/Admin/adminConnectorsLoad';
import { applyAdminLiveLookups } from '@/components/Admin/adminLiveLookups';
import type {
  Ast_Group_Data,
  Pptx_TEMPLATES,
} from '@/components/Admin/AdminComponents/FeatureData';
import { FeatureFlagsTab } from '@/components/Admin/AdminComponents/FeatureFlags';
import { IntegrationsTab } from '@/components/Admin/AdminComponents/Integrations';
import {
  SupportedModelsTab,
  emptySupportedModel,
} from '@/components/Admin/AdminComponents/SupportedModels';
import type {
  Amplify_Groups,
  CriticalErrorsConfig,
  EmailSupport,
  PromptCostAlert,
} from '@/components/Admin/AdminUI';
import { REVALIDATE_ROLLOUT_EVENT } from '@/components/NewUI/UIPreferenceBanner';
import { AdminsCard } from '@/components/NewUI/settings/admin/AdminsCard';
import { ConfigurationsTab } from '@/components/NewUI/settings/admin/ConfigurationsTab';
import { DeploymentFeaturesTab } from '@/components/NewUI/settings/admin/DeploymentFeaturesTab';
import { SystemPromptsTab } from '@/components/NewUI/settings/admin/SystemPromptsTab';
import { normalizeAdminConversationStorage } from '@/components/NewUI/settings/admin/adminDefaults';
import { findOversizedSystemPrompts } from '@/components/NewUI/settings/admin/systemPromptBytes';
import { ConfirmDialog } from '@/components/NewUI/shared/ConfirmDialog';
import { NewUILoadingStatus } from '@/components/NewUI/shared/NewUILoadingStatus';
import type { DeploymentConfigWithAnnouncement } from '@/components/NewUI/shared/announcement';
import { useStableFeatureFlags } from '@/components/NewUI/shared/useStableFeatureFlags';
import InputsMap from '@/components/ReusableComponents/InputMap';

// ── helpers re-exported from AdminUI ─────────────────────────────────────────

export const loadingState = (
  <NewUILoadingStatus
    open
    variant="inline"
    message="Loading admin configuration…"
  />
);

// ── Heavy tabs, loaded the first time they are opened ────────────────────────
const CriticalErrorTrackingTab = dynamic(
  () =>
    import('@/components/Admin/AdminComponents/Critical_Error_Tracking').then(
      (mod) => mod.CriticalErrorTrackingTab,
    ),
  { ssr: false, loading: () => loadingState },
);
const FeatureDataTab = dynamic(
  () =>
    import('@/components/Admin/AdminComponents/FeatureData').then(
      (mod) => mod.FeatureDataTab,
    ),
  { ssr: false, loading: () => loadingState },
);
const UserCostsModal = dynamic(
  () =>
    import('@/components/Admin/UserCostModal').then((mod) => mod.UserCostsModal),
  { ssr: false, loading: () => loadingState },
);
const RagMigrationTab = dynamic(
  () =>
    import('@/components/NewUI/settings/admin/RagMigrationTab').then(
      (mod) => mod.RagMigrationTab,
    ),
  { ssr: false, loading: () => loadingState },
);

// ── Nav definition ────────────────────────────────────────────────────────────

interface AdminNavItem {
  id: AdminTab | 'User Costs';
  label: string;
  Icon: FC<{ size?: number; stroke?: number }>;
}

const BASE_ADMIN_TABS: AdminNavItem[] = [
  { id: 'Configurations', label: 'Configurations', Icon: IconAdjustments },
  { id: 'System Prompts', label: 'System Prompts', Icon: IconFileText },
  { id: 'Deployment', label: 'Deployment', Icon: IconToggleRight },
  { id: 'Supported Models', label: 'Supported Models', Icon: IconCpu },
  {
    id: 'Application Variables',
    label: 'Application Variables',
    Icon: IconVariable,
  },
  { id: 'Feature Flags', label: 'Feature Flags', Icon: IconFlag },
  { id: 'Feature Data', label: 'Feature Data', Icon: IconDatabase },
  { id: 'User Costs', label: 'User Costs', Icon: IconCurrencyDollar },
  { id: 'RAG Migration', label: 'RAG Migration', Icon: IconDatabaseImport },
];

// ── Props ─────────────────────────────────────────────────────────────────────

export interface NewAdminModalProps {
  onClose: () => void;
  openToTab?: AdminTab;
}

// ── Left-rail nav row ─────────────────────────────────────────────────────────

interface NavRowProps {
  item: AdminNavItem;
  isSelected: boolean;
  hasChanges: boolean;
  onClick: () => void;
}

const NavRow: FC<NavRowProps> = ({ item, isSelected, hasChanges, onClick }) => {
  const { Icon } = item;
  return (
    <button
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        width: '100%',
        height: '36px',
        padding: '0 8px',
        borderRadius: '8px',
        border: 'none',
        cursor: 'pointer',
        fontSize: '13px',
        fontWeight: isSelected ? 500 : 400,
        background: isSelected ? 'var(--bg-active)' : 'transparent',
        color: isSelected ? 'var(--text-primary)' : 'var(--text-secondary)',
        textAlign: 'left',
        transition: 'background 0.1s, color 0.1s',
      }}
      onMouseEnter={(e) => {
        if (!isSelected) {
          (e.currentTarget as HTMLButtonElement).style.background =
            'var(--bg-hover)';
          (e.currentTarget as HTMLButtonElement).style.color =
            'var(--text-primary)';
        }
      }}
      onMouseLeave={(e) => {
        if (!isSelected) {
          (e.currentTarget as HTMLButtonElement).style.background =
            'transparent';
          (e.currentTarget as HTMLButtonElement).style.color =
            'var(--text-secondary)';
        }
      }}
    >
      <Icon size={16} stroke={1.5} />
      <span style={{ flex: 1 }}>{item.label}</span>
      {hasChanges && (
        <span
          style={{
            width: '6px',
            height: '6px',
            borderRadius: '50%',
            backgroundColor: 'var(--accent)',
            flexShrink: 0,
          }}
          title="Unsaved changes"
        />
      )}
    </button>
  );
};

// ── Main modal ────────────────────────────────────────────────────────────────

export const NewAdminModal: FC<NewAdminModalProps> = ({
  onClose,
  openToTab,
}) => {
  const {
    state: { statsService, storageSelection, amplifyUsers, featureFlags },
    dispatch: homeDispatch,
  } = useContext(HomeContext);
  const stableFeatureFlags = useStableFeatureFlags();

  // ── Loading / data state ──────────────────────────────────────────────────
  const [loadData, setLoadData] = useState(true);
  // Two-phase load: `fastLoaded` = the saved configs are in (tabs that only need those can show);
  // `stillLoadingData` stays true until the slow data (secrets, models, groups) is in too.
  const [fastLoaded, setFastLoaded] = useState(false);
  const [stillLoadingData, setStillLoadingData] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [activeTab, setActiveTab] = useState<AdminTab | 'User Costs'>(
    openToTab ?? 'Configurations',
  );
  const [searchQuery, setSearchQuery] = useState('');
  const contentRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // ── Unsaved changes ───────────────────────────────────────────────────────
  const [unsavedConfigs, setUnsavedConfigs] = useState<Set<AdminConfigTypes>>(
    new Set(),
  );
  const [promptSaveError, setPromptSaveError] = useState<string | null>(null);
  const updateUnsavedConfigs = (type: AdminConfigTypes) =>
    setUnsavedConfigs((prev) => new Set(prev).add(type));

  // ── Admin data ────────────────────────────────────────────────────────────
  const [admins, setAdmins] = useState<string[]>([]);
  const [allEmails, setAllEmails] = useState<string[] | null>(null);
  const [rateLimits, setRateLimits] = useState<RateLimits>([]);
  const [honorPersonalRateLimit, setHonorPersonalRateLimit] = useState<{
    enabled: boolean;
    scope?: 'both' | 'apiKey' | 'amplifyAccount';
  }>({ enabled: false });
  const [promptCostAlert, setPromptCostAlert] = useState<PromptCostAlert>({
    isActive: false,
    alertMessage: '',
    cost: 0,
  });
  const [emailSupport, setEmailSupport] = useState<EmailSupport>({
    isActive: false,
    email: '',
  });
  const [documentRetention, setDocumentRetention] = useState<DocumentRetention>({
    isActive: false,
    days: 90,
  });
  const [criticalErrorsConfig, setCriticalErrorsConfig] =
    useState<CriticalErrorsConfig>({ isActive: false, email: '' });
  const [aiEmailDomain, setAiEmailDomain] = useState<string>('');
  const [defaultConversationStorage, setDefaultConversationStorage] =
    useState<ConversationStorage>(normalizeAdminConversationStorage(undefined));
  const [availableModels, setAvailableModels] = useState<SupportedModelsConfig>(
    {},
  );
  const [defaultModels, setDefaultModels] = useState<DefaultModelsConfig>({
    user: '',
    advanced: '',
    cheapest: '',
    agent: '',
    documentCaching: '',
    embeddings: '',
  });
  const [features, setFeatures] = useState<FeatureFlagConfig>({});
  const [appVars, setAppVars] = useState<{ [key: string]: string }>({});
  const [appSecrets, setAppSecrets] = useState<{ [key: string]: string }>({});
  const [userDocumentationUrl, setUserDocumentationUrl] = useState<string>('');
  const documentationUrl = normalizeDocumentationUrl(userDocumentationUrl);
  const [defaultTimezone, setDefaultTimezone] =
    useState<string>('America/Chicago');
  const [smartMessagesEnabled, setSmartMessagesEnabled] =
    useState<boolean>(false);
  const [systemPrompts, setSystemPrompts] = useState<SystemPromptsConfig>({
    schemaVersion: 1,
    prompts: {
      'ordinaryChat.base': { version: 1, text: '' },
      'webSearch.use': { version: 1, text: '' },
      'artifacts.generate': { version: 1, text: '' },
      'codeInterpreter.use': { version: 1, text: '' },
      'amplifyHelper.base': { version: 1, text: '' },
    },
  });
  const [deploymentFeatures, setDeploymentFeatures] =
    useState<DeploymentConfigWithAnnouncement>({
      schemaVersion: 1,
      availability: {
        promptHighlighter: false,
        artifacts: true,
        webSearch: true,
        codeInterpreter: true,
        memory: false,
      },
      allowClassicUiSwitch: true,
      routingEnabled: true,
    });
  const [astGroups, setAstGroups] = useState<Ast_Group_Data[]>([]);
  const [changedAstGroups, setChangedAstGroups] = useState<string[]>([]);
  const [amplifyAstGroupId, setAmplifyAstGroupId] = useState<string>('');
  const [templates, setTemplates] = useState<Pptx_TEMPLATES[]>([]);
  const [changedTemplates, setChangedTemplates] = useState<string[]>([]);
  const [ampGroups, setAmpGroups] = useState<Amplify_Groups>({});
  const [integrations, setIntegrations] = useState<IntegrationsMap | null>(
    null,
  );
  const [integrationSecrets, setIntegrationSecrets] =
    useState<IntegrationSecretsMap>({});
  const [providerSettings, setProviderSettings] = useState<ProviderSettingsMap>(
    {},
  );
  // The connector provider requests (one per provider) are sent when the Connectors tab is first
  // opened, not on load. `supportedIntegrationsRef` holds the saved connector config from the load,
  // to merge into the providers' lists when they arrive; `connectorsGenerationRef` lets a reload
  // discard the answer of a request that was still in flight.
  const connectorsStatusRef = useRef<ConnectorsLoadStatus>('idle');
  const supportedIntegrationsRef = useRef<IntegrationsMap | null>(null);
  const connectorsGenerationRef = useRef(0);
  const [connectorsLoading, setConnectorsLoading] = useState(false);
  const [webSearchConfig, setWebSearchConfig] =
    useState<AdminWebSearchConfig | null>(null);
  const [hasChildModalOpen, setHasChildModalOpen] = useState<boolean>(false);
  const [pendingConfirm, setPendingConfirm] = useState<
    'reload' | 'close' | null
  >(null);

  // ── Account notice message (customisable by admins; shown to all users in Account settings)
  const ACCOUNT_NOTICE_CONFIG_KEY = 'accountNoticeMessage';
  const [accountNoticeMessage, setAccountNoticeMessage] = useState<string>('');
  const [accountNoticeUnsaved, setAccountNoticeUnsaved] =
    useState<boolean>(false);

  // ── Tab list (dynamic, based on loaded data) ──────────────────────────────
  // The Connectors tab is offered whenever the deployment has the connectors feature, even before
  // the provider lists (fetched on first open) are in.
  const connectorsEnabled = Object.keys(features).includes('integrations');
  const tabs: AdminNavItem[] = [
    ...BASE_ADMIN_TABS,
    ...(integrations ||
    connectorsEnabled ||
    featureFlags.webSearch ||
    features.webSearch?.enabled
      ? [
          {
            id: 'Integrations' as AdminTab,
            label: CONNECTORS_LABEL,
            Icon: IconNetwork,
          },
        ]
      : []),
    ...(featureFlags.criticalErrorTracking ||
    features.criticalErrorTracking?.enabled
      ? [
          {
            id: 'Critical Errors' as AdminTab,
            label: 'Critical Errors',
            Icon: IconAlertTriangle,
          },
        ]
      : []),
  ];

  // ── Helpers ───────────────────────────────────────────────────────────────
  const isAvailableCheck = (
    isAvailable: boolean,
    handleClick: () => void,
    styling: string = '',
  ) => (
    <button
      title={
        isAvailable
          ? 'Click to set as unavailable'
          : 'Click to set as available'
      }
      className={`cursor-pointer ${styling}`}
      style={{ color: 'var(--text-primary)' }}
      onClick={handleClick}
    >
      {isAvailable ? (
        <IconCheck className="text-green-500 hover:opacity-60" size={18} />
      ) : (
        <IconX className="text-red-500 hover:opacity-60" size={18} />
      )}
    </button>
  );

  const admin_text =
    'rounded-r border border-neutral-500 px-4 py-1 dark:bg-[#40414F] bg-gray-200 dark:text-neutral-100 text-neutral-900 shadow focus:outline-none dark:border-neutral-800 dark:border-opacity-50';

  // ── Integrations ──────────────────────────────────────────────────────────
  const loadConnectors = async () => {
    const generation = connectorsGenerationRef.current;
    connectorsStatusRef.current = 'loading';
    setConnectorsLoading(true);
    let loaded = false;
    try {
      const result = await checkActiveIntegrations(integrationProvidersList);
      if (generation !== connectorsGenerationRef.current) return;
      const map = mergeSupportedIntegrations(
        result.integrationLists,
        supportedIntegrationsRef.current,
      );
      if (Object.keys(map).length > 0) {
        setIntegrations(map);
        setIntegrationSecrets(result.secrets);
        loaded = true;
      }
    } finally {
      // An empty answer (every provider failed) or an error may be retried the next time the tab opens.
      if (generation === connectorsGenerationRef.current) {
        connectorsStatusRef.current = loaded ? 'loaded' : 'idle';
        setConnectorsLoading(false);
      }
    }
  };

  useEffect(() => {
    if (
      shouldLoadConnectors({
        activeTab,
        fastLoaded,
        enabled: connectorsEnabled,
        status: connectorsStatusRef.current,
      })
    )
      loadConnectors();
  }, [activeTab, fastLoaded, connectorsEnabled]);

  // ── Load data ─────────────────────────────────────────────────────────────
  useEffect(() => {
    const getConfigs = async () => {
      setLoadData(false);
      setFastLoaded(false);
      setStillLoadingData(true);
      // A (re)load starts the connectors over: they are fetched again the next time the tab is open.
      connectorsGenerationRef.current += 1;
      connectorsStatusRef.current = 'idle';
      supportedIntegrationsRef.current = null;
      setConnectorsLoading(false);
      setIntegrations(null);
      setIntegrationSecrets({});
      const nonlazyReq = getAdminConfigs();
      const lazyResult = await getAdminConfigs(true);

      if (lazyResult.success) {
        const d = lazyResult.data;
        setAdmins(d[AdminConfigTypes.ADMINS] || []);
        const featureData = d[AdminConfigTypes.FEATURE_FLAGS];
        setFeatures(featureData || {});

        if (Object.keys(featureData).includes('integrations')) {
          const intData = d[AdminConfigTypes.INTEGRATIONS];
          if (intData) {
            const intList = intData.integrations || intData;
            let provSet = intData.provider_settings || {};
            Object.keys(intList).forEach((p) => {
              if (p === integrationProviders.Microsoft) {
                if (!provSet[p]) provSet[p] = {};
                if (provSet[p].azure_admin_consent_provided === undefined)
                  provSet[p].azure_admin_consent_provided = false;
              }
            });
            supportedIntegrationsRef.current = intList;
            setProviderSettings(provSet);
          }
        }

        setAmpGroups(d[AdminConfigTypes.AMPLIFY_GROUPS] || {});
        setTemplates(d[AdminConfigTypes.PPTX_TEMPLATES] || []);
        const rlc = d[AdminConfigTypes.RATE_LIMIT];
        if (rlc && typeof rlc === 'object' && 'limits' in rlc) {
          setRateLimits(normalizeRateLimits(rlc.limits));
          const rawHonor = rlc.honorPersonalRateLimit;
          if (rawHonor && typeof rawHonor === 'object' && 'enabled' in rawHonor)
            setHonorPersonalRateLimit(rawHonor);
          else if (typeof rawHonor === 'boolean')
            setHonorPersonalRateLimit({ enabled: rawHonor });
          else setHonorPersonalRateLimit({ enabled: false });
        } else {
          setRateLimits(normalizeRateLimits(rlc));
          setHonorPersonalRateLimit({ enabled: false });
        }
        setPromptCostAlert(
          d[AdminConfigTypes.PROMPT_COST_ALERT] || promptCostAlert,
        );
        setDefaultConversationStorage(
          normalizeAdminConversationStorage(
            d[AdminConfigTypes.DEFAULT_CONVERSATION_STORAGE],
          ),
        );
        setEmailSupport(d[AdminConfigTypes.EMAIL_SUPPORT] || emailSupport);
        setDocumentRetention(
          d[AdminConfigTypes.DOCUMENT_RETENTION] || documentRetention,
        );
        setCriticalErrorsConfig(
          d[AdminConfigTypes.CRITICAL_ERRORS] || criticalErrorsConfig,
        );
        setAiEmailDomain(d[AdminConfigTypes.AI_EMAIL_DOMAIN] || aiEmailDomain);
        setDefaultModels(d[AdminConfigTypes.DEFAULT_MODELS] || {});
        setWebSearchConfig(d[AdminConfigTypes.WEB_SEARCH] || null);
        setUserDocumentationUrl(
          d[AdminConfigTypes.USER_DOCUMENTATION_URL] || '',
        );
        setDefaultTimezone(
          d[AdminConfigTypes.DEFAULT_TIMEZONE] || 'America/Chicago',
        );
        setSmartMessagesEnabled(
          d[AdminConfigTypes.DEFAULT_SMART_MESSAGES] ?? false,
        );
        if (d[AdminConfigTypes.SYSTEM_PROMPTS])
          setSystemPrompts(d[AdminConfigTypes.SYSTEM_PROMPTS]);
        if (d[AdminConfigTypes.DEPLOYMENT_FEATURES])
          setDeploymentFeatures(d[AdminConfigTypes.DEPLOYMENT_FEATURES]);
        setAccountNoticeMessage(d[ACCOUNT_NOTICE_CONFIG_KEY] || '');
        setFastLoaded(true);
        const nonlazyResult = await nonlazyReq;
        if (nonlazyResult.success) {
          const nd = nonlazyResult.data;
          applyAdminLiveLookups(nd, setCriticalErrorsConfig, setWebSearchConfig);
          setAppVars(nd[AdminConfigTypes.APP_VARS] || {});
          setAppSecrets(nd[AdminConfigTypes.APP_SECRETS] || {});
          const am = nd[AdminConfigTypes.AVAILABLE_MODELS] || {};
          const base = emptySupportedModel();
          const updated = Object.entries(am).map(([k, m]) => {
            const up = Object.fromEntries(
              Object.entries(m as SupportedModel).map(([p, v]) => [
                p,
                v === null ? base[p as keyof SupportedModel] : v,
              ]),
            );
            return [k, up];
          });
          setAvailableModels(Object.fromEntries(updated));
          const astAdminGroups: Ast_Group_Data[] =
            nd[AdminConfigTypes.AST_ADMIN_GROUPS] || [];
          const amplifyAstGroupFound = astAdminGroups.find(
            (g: Ast_Group_Data) =>
              g.groupName === AMPLIFY_ASSISTANTS_GROUP_NAME,
          );
          if (amplifyAstGroupFound)
            setAmplifyAstGroupId(amplifyAstGroupFound.group_id);
          setAstGroups(astAdminGroups);
          setStillLoadingData(false);
          return;
        }
      }
      alert(
        'Unable to fetch admin configurations at this time. Please try again.',
      );
      onClose();
    };

    if (loadData) {
      getConfigs().catch(() => {
        alert(
          'Unable to fetch admin configurations at this time. Please try again.',
        );
        onClose();
      });
    }
    if (!allEmails) setAllEmails(Object.values(amplifyUsers));
  }, [loadData]);

  // ── Keyboard / overlay close + focus trap ────────────────────────────────
  // Move focus into the modal on open only. This must not live in the handler effect below:
  // that effect re-runs on every edit (`unsavedConfigs` is a new Set each time) and would
  // pull focus out of the field being typed in after each keystroke.
  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  useEffect(() => {
    const FOCUSABLE = [
      'a[href]',
      'button:not([disabled])',
      'textarea:not([disabled])',
      'input:not([disabled])',
      'select:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',');

    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !hasChildModalOpen) {
        if (unsavedConfigs.size === 0) onClose();
        else setPendingConfirm('close');
        return;
      }
      if (e.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(FOCUSABLE),
      ).filter((el) => !el.closest('[aria-hidden="true"]'));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose, hasChildModalOpen, unsavedConfigs]);

  // Scroll to top on tab change
  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [activeTab]);

  const handleOverlayClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget || hasChildModalOpen) return;
      if (unsavedConfigs.size === 0) onClose();
      else setPendingConfirm('close');
    },
    [onClose, hasChildModalOpen, unsavedConfigs],
  );

  // ── getConfigTypeData (identical logic to AdminUI) ────────────────────────
  const getConfigTypeData = (type: AdminConfigTypes) => {
    switch (type) {
      case AdminConfigTypes.ADMINS:
        return admins;
      case AdminConfigTypes.RATE_LIMIT:
        return { limits: rateLimits, honorPersonalRateLimit };
      case AdminConfigTypes.PROMPT_COST_ALERT:
        return {
          ...promptCostAlert,
          cost:
            typeof promptCostAlert.cost === 'string'
              ? parseFloat(promptCostAlert.cost as string) || 0
              : Number(promptCostAlert.cost) || 0,
        };
      case AdminConfigTypes.DEFAULT_CONVERSATION_STORAGE:
        return defaultConversationStorage;
      case AdminConfigTypes.EMAIL_SUPPORT:
        return emailSupport;
      case AdminConfigTypes.DOCUMENT_RETENTION:
        return {
          isActive: Boolean(documentRetention.isActive),
          days: Number(documentRetention.days),
        };
      case AdminConfigTypes.CRITICAL_ERRORS: {
        const isActive = Boolean(criticalErrorsConfig.isActive);
        return {
          isActive,
          email: isActive ? String(criticalErrorsConfig.email || '') : '',
        };
      }
      case AdminConfigTypes.AI_EMAIL_DOMAIN:
        return aiEmailDomain;
      case AdminConfigTypes.APP_SECRETS:
        return appSecrets;
      case AdminConfigTypes.APP_VARS:
        return appVars;
      case AdminConfigTypes.FEATURE_FLAGS:
        return features;
      case AdminConfigTypes.AVAILABLE_MODELS: {
        const sanitized: SupportedModelsConfig = {};
        Object.entries(availableModels).forEach(([k, m]) => {
          const s = { ...m } as SupportedModel;
          (['inputContextWindow', 'outputTokenLimit'] as const).forEach((f) => {
            (s as any)[f] =
              typeof m[f] === 'string'
                ? parseInt(String(m[f]), 10) || 0
                : (m[f] as number) || 0;
          });
          (
            [
              'outputTokenCost',
              'inputTokenCost',
              'inputCachedTokenCost',
              'inputWriteCachedTokenCost',
            ] as const
          ).forEach((f) => {
            (s as any)[f] =
              typeof m[f] === 'string'
                ? parseFloat(String(m[f])) || 0.0
                : (m[f] as number) || 0.0;
          });
          (
            [
              'supportsImages',
              'supportsReasoning',
              'supportsSystemPrompts',
              'supportsImageGeneration',
              'supportsVideo',
              'isAvailable',
              'isBuiltIn',
            ] as const
          ).forEach((f) => {
            (s as any)[f] = Boolean(m[f]);
          });
          (
            ['id', 'name', 'provider', 'description', 'systemPrompt'] as const
          ).forEach((f) => {
            (s as any)[f] = String(m[f] || '');
          });
          s.exclusiveGroupAvailability = Array.isArray(
            m.exclusiveGroupAvailability,
          )
            ? m.exclusiveGroupAvailability
            : [];
          sanitized[k] = s;
        });
        return sanitized;
      }
      case AdminConfigTypes.DEFAULT_MODELS: {
        const d: any = { ...defaultModels };
        Object.keys(d).forEach((k) => {
          if (d[k] === '') d[k] = null;
        });
        return d;
      }
      case AdminConfigTypes.AST_ADMIN_GROUPS:
        return astGroups
          .filter((g: Ast_Group_Data) => changedAstGroups.includes(g.group_id))
          .map((g: Ast_Group_Data) => ({
            group_id: g.group_id,
            isPublic: g.isPublic,
            amplifyGroups: g.amplifyGroups,
            supportConvAnalysis: g.supportConvAnalysis,
          }));
      case AdminConfigTypes.AMPLIFY_GROUPS: {
        const ag = { ...ampGroups };
        Object.keys(ag).forEach((k) => {
          if (!ag[k].isBillingGroup) ag[k].isBillingGroup = false;
          if (!ag[k].rateLimit) ag[k].rateLimit = [noRateLimit];
          else ag[k].rateLimit = normalizeRateLimits(ag[k].rateLimit as any);
          delete ag[k].groupName;
        });
        return ag;
      }
      case AdminConfigTypes.PPTX_TEMPLATES:
        return templates.filter((p: Pptx_TEMPLATES) =>
          changedTemplates.includes(p.name),
        );
      case AdminConfigTypes.INTEGRATIONS:
        return { integrations, provider_settings: providerSettings };
      case AdminConfigTypes.WEB_SEARCH: {
        if (!webSearchConfig) return null;
        const cfg: any = {
          allowUserWebSearchKeys: webSearchConfig.allowUserWebSearchKeys,
        };
        if (webSearchConfig.provider) cfg.provider = webSearchConfig.provider;
        if ('api_key' in webSearchConfig && webSearchConfig.api_key)
          cfg.api_key = webSearchConfig.api_key;
        const acFields = [
          'bedrockAgentCoreGatewayUrl',
          'bedrockAgentCoreAuthMode',
          'bedrockAgentCoreRegion',
          'bedrockAgentCoreTokenUrl',
          'bedrockAgentCoreClientId',
          'bedrockAgentCoreScope',
          'bedrockAgentCoreToolName',
        ] as const;
        acFields.forEach((f) => {
          const v = (webSearchConfig as any)[f];
          if (typeof v === 'string' && v.trim()) cfg[f] = v.trim();
        });
        if (webSearchConfig.webSearchUserMessage?.trim())
          cfg.webSearchUserMessage =
            webSearchConfig.webSearchUserMessage.trim();
        return cfg;
      }
      case AdminConfigTypes.USER_DOCUMENTATION_URL:
        return documentationUrl;
      case AdminConfigTypes.DEFAULT_TIMEZONE:
        return defaultTimezone;
      case AdminConfigTypes.DEFAULT_SMART_MESSAGES:
        return smartMessagesEnabled;
      case AdminConfigTypes.SYSTEM_PROMPTS: {
        if (stableFeatureFlags.amplifyHelper === true) return systemPrompts;
        const prompts: Record<string, any> = { ...systemPrompts.prompts };
        delete prompts['amplifyHelper.base'];
        return { ...systemPrompts, prompts };
      }
      case AdminConfigTypes.DEPLOYMENT_FEATURES:
        return deploymentFeatures;
    }
  };

  // ── Validate + Save ───────────────────────────────────────────────────────
  const validateSavedData = () => {
    if (
      unsavedConfigs.has(AdminConfigTypes.USER_DOCUMENTATION_URL) &&
      documentationUrl === null
    ) {
      alert(DOCUMENTATION_URL_ERROR);
      return false;
    }
    const models = Object.values(availableModels);
    if (
      models.filter(
        (m: SupportedModel) => m.isAvailable && !m.id.includes('embedding'),
      ).length === 0
    )
      alert(
        "No models are available. Update models under 'Supported Models' to enable chat.",
      );
    if (
      Object.keys(defaultModels).some(
        (k) =>
          defaultModels[k as keyof DefaultModelsConfig] === '' && k !== 'agent',
      )
    ) {
      alert("Ensure all default models are set in the 'Supported Models' tab.");
      return false;
    }
    if (emailSupport.isActive && !emailSupport.email) {
      alert(
        'Support Email requires an email address. Please add one or disable the feature.',
      );
      return false;
    }
    const banner = deploymentFeatures.announcement;
    if (
      unsavedConfigs.has(AdminConfigTypes.DEPLOYMENT_FEATURES) &&
      banner?.enabled &&
      !banner.message.trim()
    ) {
      alert(
        'The announcement banner is on but has no message. Add a message or turn the banner off.',
      );
      return false;
    }
    if (
      unsavedConfigs.has(AdminConfigTypes.DOCUMENT_RETENTION) &&
      !documentRetentionDaysAreValid(Number(documentRetention.days))
    ) {
      alert(
        `Document Retention needs a whole number of days from ${DOCUMENT_RETENTION_MIN_DAYS} to ${DOCUMENT_RETENTION_MAX_DAYS}.`,
      );
      return false;
    }
    if (criticalErrorsConfig.isActive && !criticalErrorsConfig.email) {
      alert(
        'Critical Error Notifications require an email address. Please add one or disable the feature.',
      );
      return false;
    }
    return true;
  };

  const updateOnSave = () => {
    const act = (types: AdminConfigTypes[], fn: () => void) => {
      if (types.some((t) => unsavedConfigs.has(t))) fn();
    };
    act(
      [AdminConfigTypes.FEATURE_FLAGS, AdminConfigTypes.DEPLOYMENT_FEATURES],
      async () => {
        const r = await getFeatureFlags();
        if (r.success && r.data) {
          homeDispatch({ field: 'featureFlags', value: r.data });
          localStorage.setItem(
            'mixPanelOn',
            JSON.stringify(r.data.mixPanel ?? false),
          );
          window.dispatchEvent(new Event('updateFeatureSettings'));
          // The New UI rollout may have just changed: re-resolve it for this tab now.
          window.dispatchEvent(new Event(REVALIDATE_ROLLOUT_EVENT));
        }
      },
    );
    act(
      [AdminConfigTypes.AVAILABLE_MODELS, AdminConfigTypes.DEFAULT_MODELS],
      async () => {
        const r = await getAvailableModels();
        if (r.success && r.data && r.data.models.length > 0) {
          const dm = r.data.default;
          const models = r.data.models;
          if (dm) homeDispatch({ field: 'defaultModelId', value: dm.id });
          if (r.data.cheapest)
            homeDispatch({
              field: 'cheapestModelId',
              value: r.data.cheapest.id,
            });
          if (r.data.advanced)
            homeDispatch({
              field: 'advancedModelId',
              value: r.data.advanced.id,
            });
          homeDispatch({
            field: 'availableModels',
            value: models.reduce((a: any, m: any) => ({ ...a, [m.id]: m }), {}),
          });
          localStorage.setItem('defaultModel', JSON.stringify(dm));
        }
      },
    );
    act([AdminConfigTypes.PPTX_TEMPLATES], async () => {
      const r = await getPowerPoints();
      const pptx =
        r.success && r.data
          ? r.data
          : templates
              .filter((p: Pptx_TEMPLATES) => p.isAvailable)
              .map((p: Pptx_TEMPLATES) => p.name);
      homeDispatch({ field: 'powerPointTemplateOptions', value: pptx });
    });
    act([AdminConfigTypes.EMAIL_SUPPORT], () =>
      homeDispatch({
        field: 'supportEmail',
        value: getActiveSupportEmail(emailSupport),
      }),
    );
    act([AdminConfigTypes.AI_EMAIL_DOMAIN], () =>
      homeDispatch({ field: 'aiEmailDomain', value: aiEmailDomain }),
    );
    act([AdminConfigTypes.PROMPT_COST_ALERT], () =>
      homeDispatch({ field: 'promptCostAlert', value: promptCostAlert }),
    );
    act([AdminConfigTypes.WEB_SEARCH], () => {
      homeDispatch({
        field: 'canAddWebSearchApiKey',
        value: webSearchConfig?.allowUserWebSearchKeys ?? false,
      });
      homeDispatch({
        field: 'webSearchUserMessage',
        value: webSearchConfig?.webSearchUserMessage?.trim() ?? null,
      });
    });
    act([AdminConfigTypes.USER_DOCUMENTATION_URL], () =>
      homeDispatch({
        field: 'userDocumentationUrl',
        value: documentationUrl ?? '',
      }),
    );
    act([AdminConfigTypes.DEFAULT_SMART_MESSAGES], () =>
      homeDispatch({
        field: 'featureFlags',
        value: { ...featureFlags, smartMessages: smartMessagesEnabled },
      }),
    );
    act([AdminConfigTypes.RATE_LIMIT], () => {
      homeDispatch({ field: 'adminRateLimits', value: rateLimits });
      homeDispatch({
        field: 'honorPersonalRateLimit',
        value: honorPersonalRateLimit,
      });
    });
    if (!storageSelection)
      act([AdminConfigTypes.DEFAULT_CONVERSATION_STORAGE], () =>
        homeDispatch({
          field: 'storageSelection',
          value: defaultConversationStorage,
        }),
      );
  };

  const handleSave = async () => {
    if (isSaving) return;
    if (unsavedConfigs.size === 0 && !accountNoticeUnsaved) {
      toast('No changes to save');
      return;
    }
    if (unsavedConfigs.has(AdminConfigTypes.SYSTEM_PROMPTS)) {
      const promptValues =
        stableFeatureFlags.amplifyHelper === true
          ? systemPrompts.prompts
          : Object.fromEntries(
              Object.entries(systemPrompts.prompts).filter(
                ([key]) => key !== 'amplifyHelper.base',
              ),
            );
      const oversized = findOversizedSystemPrompts(promptValues);
      if (oversized.length > 0) {
        const first = oversized[0];
        const message = `System prompt "${
          first.key
        }" is ${first.bytes.toLocaleString()} UTF-8 bytes; each prompt must be no more than 16,384 bytes.`;
        setPromptSaveError(message);
        alert(message);
        return;
      }
    }
    setPromptSaveError(null);
    const payload: any[] = Array.from(unsavedConfigs).map((t) => ({
      type: t,
      data: getConfigTypeData(t),
    }));
    if (accountNoticeUnsaved) {
      payload.push({
        type: ACCOUNT_NOTICE_CONFIG_KEY,
        data: accountNoticeMessage,
      });
    }
    if (!validateSavedData()) return;

    setIsSaving(true);
    try {
      const result = await updateAdminConfigs(payload);
      if (result.success) {
        if (result.data?.[AdminConfigTypes.ADMINS]?.error) {
          toast(
            `Admin config warning: ${
              result.data[AdminConfigTypes.ADMINS].error
            }`,
            { icon: '⚠️', duration: 5000 },
          );
        }
        updateOnSave();
        toast('Configurations saved');
        setUnsavedConfigs(new Set());
        setAccountNoticeUnsaved(false);
      } else {
        if (
          result.data &&
          Object.keys(result.data).length !== unsavedConfigs.size
        ) {
          const failed = Array.from(unsavedConfigs).filter(
            (k) => !(k in result.data) || !result.data[k].success,
          );
          if (failed.length > 0) alert(`Failed to save: ${failed.map(adminConfigLabel).join(', ')}`);
        } else {
          alert(
            'Unable to save configurations at this time. Please try again.',
          );
        }
      }
    } catch {
      alert('Unable to save configurations at this time. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  // ── Tab label helper ──────────────────────────────────────────────────────
  const tabHasChanges = (tab: AdminTab | 'User Costs') =>
    tab !== 'User Costs' &&
    (adminTabHasChanges(Array.from(unsavedConfigs), tab as AdminTab) ||
      (tab === 'Configurations' && accountNoticeUnsaved));

  // ── Filtered tabs ─────────────────────────────────────────────────────────
  const filteredTabs = searchQuery.trim()
    ? tabs.filter((t) =>
        t.label.toLowerCase().includes(searchQuery.toLowerCase()),
      )
    : tabs;

  // ── Tab content ───────────────────────────────────────────────────────────
  // Tabs that need the slow data (Supported Models, Application Variables, Critical Errors, Integrations, Deployment
  // and the group list in Feature Data) show their own loader until it arrives; every other tab opens with the fast load.
  const renderContent = () => {
    if (!fastLoaded || isSaving) {
      return (
        <NewUILoadingStatus
          open
          variant="inline"
          message={
            isSaving
              ? 'Saving admin configuration…'
              : 'Loading admin configuration…'
          }
        />
      );
    }
    switch (activeTab) {
      case 'Configurations':
        return (
          /* AdminsCard renders the new-UI admins section above ConfigurationsTab.
             The original admins card inside ConfigurationsTab is hidden via CSS:
               [data-new-ui-admin-content="true"] .admin-style-settings-card:has(#csvUploadButton)
             so both never show at the same time. */
          <>
            <AdminsCard
              admins={admins}
              setAdmins={setAdmins}
              amplifyUsers={amplifyUsers}
              allEmails={allEmails}
              updateUnsavedConfigs={updateUnsavedConfigs}
              onModalStateChange={setHasChildModalOpen}
            />
            <ConfigurationsTab
              admins={admins}
              setAdmins={setAdmins}
              ampGroups={ampGroups}
              setAmpGroups={setAmpGroups}
              amplifyUsers={amplifyUsers}
              availableModels={availableModels}
              rateLimits={rateLimits}
              setRateLimits={setRateLimits}
              honorPersonalRateLimit={honorPersonalRateLimit}
              setHonorPersonalRateLimit={setHonorPersonalRateLimit}
              promptCostAlert={promptCostAlert}
              setPromptCostAlert={setPromptCostAlert}
              defaultConversationStorage={defaultConversationStorage}
              setDefaultConversationStorage={setDefaultConversationStorage}
              emailSupport={emailSupport}
              setEmailSupport={setEmailSupport}
              documentRetention={documentRetention}
              setDocumentRetention={setDocumentRetention}
              aiEmailDomain={aiEmailDomain}
              setAiEmailDomain={
                featureFlags.assistantEmailEvents ? setAiEmailDomain : undefined
              }
              defaultTimezone={defaultTimezone}
              setDefaultTimezone={setDefaultTimezone}
              smartMessagesEnabled={smartMessagesEnabled}
              setSmartMessagesEnabled={setSmartMessagesEnabled}
              features={features}
              allEmails={allEmails}
              admin_text={admin_text}
              updateUnsavedConfigs={updateUnsavedConfigs}
              onModalStateChange={setHasChildModalOpen}
            />

            {/* ── Account Notice Message ── */}
            <div
              style={{
                background: 'var(--bg-raised)',
                border: '1px solid var(--border-subtle)',
                borderRadius: '12px',
                padding: '20px',
                marginTop: '16px',
              }}
            >
              <h3
                style={{
                  fontSize: '14px',
                  fontWeight: 600,
                  color: 'var(--text-primary)',
                  marginBottom: '4px',
                }}
              >
                Account Notice Message
              </h3>
              <p
                style={{
                  fontSize: '13px',
                  color: 'var(--text-secondary)',
                  marginBottom: '12px',
                }}
              >
                This message is shown to all users in the Account settings
                section. Use it to communicate billing and COA policies. Leave
                blank to display the default message.
              </p>
              <textarea
                rows={5}
                placeholder="Enter the account notice message shown to users…"
                value={accountNoticeMessage}
                onChange={(e) => {
                  setAccountNoticeMessage(e.target.value);
                  setAccountNoticeUnsaved(true);
                }}
                style={{
                  width: '100%',
                  background: 'var(--bg-app)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '6px',
                  padding: '10px',
                  fontSize: '13px',
                  color: 'var(--text-primary)',
                  outline: 'none',
                  resize: 'vertical',
                  boxSizing: 'border-box',
                  lineHeight: 1.5,
                }}
              />
              <p
                style={{
                  fontSize: '12px',
                  color: 'var(--text-muted)',
                  marginTop: '6px',
                }}
              >
                Default:{' '}
                <em>
                  All API usage is billed regardless of whether your provided
                  COA string is valid or recognized.
                </em>
              </p>
            </div>
          </>
        );
      case 'Supported Models':
        return stillLoadingData ? (
          loadingState
        ) : (
          <SupportedModelsTab
            availableModels={availableModels}
            setAvailableModels={setAvailableModels}
            defaultModels={defaultModels}
            setDefaultModels={setDefaultModels}
            ampGroups={ampGroups}
            isAvailableCheck={isAvailableCheck}
            updateUnsavedConfigs={updateUnsavedConfigs}
            featureFlags={features}
          />
        );
      case 'Application Variables':
        return stillLoadingData ? (
          loadingState
        ) : (
          <div className="flex flex-col gap-6">
            {/* App Secrets */}
            <div className="admin-style-settings-card">
              <div className="admin-style-settings-card-header">
                <div className="flex flex-row items-center gap-3 mb-2">
                  <h3 className="admin-style-settings-card-title">
                    Application Secrets
                  </h3>
                </div>
                <p className="admin-style-settings-card-description">
                  Manage sensitive application configuration secrets
                </p>
              </div>
              {Object.keys(appSecrets).length > 0 ? (
                <div className="mx-4">
                  <InputsMap
                    id={AdminConfigTypes.APP_SECRETS}
                    inputs={Object.keys(appSecrets)
                      .sort((a, b) => b.length - a.length)
                      .map((s) => ({ label: s, key: s }))}
                    state={appSecrets}
                    inputChanged={(key: string, value: string) => {
                      setAppSecrets({ ...appSecrets, [key]: value });
                      updateUnsavedConfigs(AdminConfigTypes.APP_SECRETS);
                    }}
                    obscure
                  />
                </div>
              ) : (
                <div
                  style={{
                    color: 'var(--text-muted)',
                    fontSize: '13px',
                    padding: '8px 16px',
                  }}
                >
                  No application secrets retrieved
                </div>
              )}
            </div>

            {/* App Vars */}
            <div className="admin-style-settings-card">
              <div className="admin-style-settings-card-header">
                <div className="flex flex-row items-center gap-3 mb-2">
                  <h3 className="admin-style-settings-card-title">
                    Application Environment Variables
                  </h3>
                </div>
                <p className="admin-style-settings-card-description">
                  Configure application environment variables and settings
                </p>
              </div>
              {Object.keys(appVars).length > 0 ? (
                <div className="mx-4 truncate">
                  <InputsMap
                    id={AdminConfigTypes.APP_VARS}
                    inputs={Object.keys(appVars)
                      .sort((a, b) => b.length - a.length)
                      .map((s) => ({ label: s, key: s }))}
                    state={appVars}
                    inputChanged={(key: string, value: string) => {
                      setAppVars({ ...appVars, [key]: value });
                      updateUnsavedConfigs(AdminConfigTypes.APP_VARS);
                    }}
                    obscure
                  />
                </div>
              ) : (
                <div
                  style={{
                    color: 'var(--text-muted)',
                    fontSize: '13px',
                    padding: '8px 16px',
                  }}
                >
                  No application variables retrieved
                </div>
              )}
            </div>

            {/* User Documentation URL */}
            <div className="admin-style-settings-card">
              <div className="admin-style-settings-card-header">
                <div className="flex flex-row items-center gap-3 mb-2">
                  <h3 className="admin-style-settings-card-title">
                    <label htmlFor="new-documentation-url">Documentation URL</label>
                  </h3>
                </div>
                <p className="admin-style-settings-card-description">
                  Enter an HTTPS link to your documentation. Leave it blank to
                  hide the link.
                </p>
              </div>
              <div className="mx-4">
                <input
                  id="new-documentation-url"
                  type="url"
                  placeholder="https://docs.example.com"
                  aria-invalid={documentationUrl === null}
                  value={userDocumentationUrl}
                  onChange={(e) => {
                    setUserDocumentationUrl(e.target.value);
                    updateUnsavedConfigs(
                      AdminConfigTypes.USER_DOCUMENTATION_URL,
                    );
                  }}
                  className="w-full rounded border border-neutral-500 px-4 py-2 dark:bg-[#40414F] dark:text-neutral-100 text-neutral-900 shadow focus:outline-none dark:border-neutral-800 dark:border-opacity-50"
                />
              </div>
            </div>
          </div>
        );
      case 'Feature Flags':
        return (
          <FeatureFlagsTab
            features={features}
            setFeatures={setFeatures}
            ampGroups={ampGroups}
            amplifyUsers={amplifyUsers}
            allEmails={allEmails}
            admin_text={admin_text}
            updateUnsavedConfigs={updateUnsavedConfigs}
          />
        );
      case 'Feature Data':
        return (
          <FeatureDataTab
            stillLoadingData={stillLoadingData}
            admins={admins}
            ampGroups={ampGroups}
            amplifyUsers={amplifyUsers}
            astGroups={astGroups}
            setAstGroups={setAstGroups}
            amplifyAstGroupId={amplifyAstGroupId}
            setAmplifyAstGroupId={setAmplifyAstGroupId}
            changedAstGroups={changedAstGroups}
            setChangedAstGroups={setChangedAstGroups}
            templates={templates}
            setTemplates={setTemplates}
            changedTemplates={changedTemplates}
            setChangedTemplates={setChangedTemplates}
            isAvailableCheck={isAvailableCheck}
            admin_text={admin_text}
            updateUnsavedConfigs={updateUnsavedConfigs}
          />
        );
      case 'Critical Errors':
        return (
          <CriticalErrorTrackingTab
            stillLoadingData={stillLoadingData}
            criticalErrorsConfig={criticalErrorsConfig}
            setCriticalErrorsConfig={setCriticalErrorsConfig}
            updateUnsavedConfigs={updateUnsavedConfigs}
          />
        );
      case 'Integrations':
        return stillLoadingData ? (
          loadingState
        ) : (
          <IntegrationsTab
            integrations={integrations}
            connectorsLoading={connectorsLoading}
            setIntegrations={setIntegrations}
            integrationSecrets={integrationSecrets}
            setIntegrationSecrets={setIntegrationSecrets}
            azureAdminConsentProvided={
              providerSettings[integrationProviders.Microsoft]
                ?.azure_admin_consent_provided || false
            }
            setAzureAdminConsentProvided={(value: boolean) => {
              setProviderSettings({
                ...providerSettings,
                [integrationProviders.Microsoft]: {
                  ...providerSettings[integrationProviders.Microsoft],
                  azure_admin_consent_provided: value,
                },
              });
              updateUnsavedConfigs(AdminConfigTypes.INTEGRATIONS);
            }}
            updateUnsavedConfigs={updateUnsavedConfigs}
            webSearchConfig={webSearchConfig}
            setWebSearchConfig={(config: AdminWebSearchConfig | null) => {
              setWebSearchConfig(config);
              updateUnsavedConfigs(AdminConfigTypes.WEB_SEARCH);
            }}
          />
        );
      case 'System Prompts':
        return (
          <>
            {promptSaveError && (
              <p
                role="alert"
                style={{
                  color: 'var(--text-error)',
                  fontSize: '13px',
                  marginBottom: '12px',
                }}
              >
                {promptSaveError}
              </p>
            )}
            <SystemPromptsTab
              config={systemPrompts}
              setConfig={setSystemPrompts}
              updateUnsavedConfigs={updateUnsavedConfigs}
            />
          </>
        );
      case 'Deployment':
        return stillLoadingData ? (
          loadingState
        ) : (
          <DeploymentFeaturesTab
            config={deploymentFeatures}
            setConfig={setDeploymentFeatures}
            updateUnsavedConfigs={updateUnsavedConfigs}
            availableModels={availableModels}
          />
        );
      default:
        return (
          <div
            style={{
              color: 'var(--text-muted)',
              fontSize: '14px',
              padding: '20px',
            }}
          >
            Select a section from the left rail.
          </div>
        );
      case 'RAG Migration':
        return <RagMigrationTab />;
      case 'User Costs':
        return (
          <UserCostsModal
            open={true}
            onClose={() => setActiveTab('Configurations')}
            inline={true}
          />
        );
    }
  };

  const activeTabItem = tabs.find((t) => t.id === activeTab);
  const totalChanges = unsavedConfigs.size;

  const confirmPendingAction = () => {
    const action = pendingConfirm;
    setPendingConfirm(null);
    if (action === 'close') {
      onClose();
      return;
    }
    setStillLoadingData(true);
    setLoadData(true);
    setUnsavedConfigs(new Set());
  };

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <>
      <ConfirmDialog
        isOpen={pendingConfirm !== null}
        title={
          pendingConfirm === 'reload'
            ? 'Reload admin data?'
            : 'Close admin panel?'
        }
        message={
          pendingConfirm === 'reload'
            ? 'Reload will discard unsaved changes. Continue?'
            : 'You have unsaved changes! Close anyway?'
        }
        confirmLabel={pendingConfirm === 'reload' ? 'Continue' : 'Close anyway'}
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={confirmPendingAction}
        onCancel={() => setPendingConfirm(null)}
      />
      <div
        className="new-ui-admin-modal-overlay"
        onClick={handleOverlayClick}
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 10000,
          backgroundColor: 'rgba(0,0,0,0.65)',
          backdropFilter: 'blur(3px)',
          WebkitBackdropFilter: 'blur(3px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '8px',
          boxSizing: 'border-box',
        }}
      >
        {/* Modal panel */}
        <div
          className="new-ui-admin-modal-panel"
          style={{
            width: 'calc(100vw - 16px)',
            maxWidth: 'none',
            height: 'calc(100dvh - 16px)',
            background: 'var(--bg-app)',
            border: '1px solid var(--border-subtle)',
            borderRadius: '16px',
            overflow: 'hidden',
            display: 'grid',
            gridTemplateColumns: '220px 1fr',
            gridTemplateRows: '100%',
            boxShadow: '0 24px 64px rgba(0,0,0,0.45)',
            outline: 'none',
            boxSizing: 'border-box',
          }}
          ref={panelRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-modal-heading"
          onClick={(e) => e.stopPropagation()}
        >
          {/* ── Left Rail ───────────────────────────────────────────────────── */}
          <div
            className="new-ui-admin-modal-rail"
            style={{
              background: 'var(--bg-sidebar)',
              borderRight: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              height: '100%',
              boxSizing: 'border-box',
              overflow: 'hidden',
            }}
          >
            {/* Header area */}
            <div style={{ padding: '14px 10px 8px', flexShrink: 0 }}>
              {/* Title row */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  marginBottom: '10px',
                  padding: '0 4px',
                }}
              >
                <span
                  id="admin-modal-heading"
                  style={{
                    fontSize: '13px',
                    fontWeight: 700,
                    color: 'var(--text-primary)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    flex: 1,
                  }}
                >
                  Admin Panel
                </span>
                {totalChanges > 0 && (
                  <span
                    style={{
                      fontSize: '10px',
                      padding: '2px 6px',
                      borderRadius: '10px',
                      backgroundColor: 'rgba(217,119,87,0.15)',
                      color: 'var(--accent)',
                      fontWeight: 600,
                    }}
                  >
                    {totalChanges} unsaved
                  </span>
                )}
              </div>

              {/* Search */}
              <div style={{ position: 'relative', marginBottom: '4px' }}>
                <IconSearch
                  size={13}
                  style={{
                    position: 'absolute',
                    left: '9px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    color: 'var(--text-muted)',
                    pointerEvents: 'none',
                  }}
                />
                <input
                  type="text"
                  placeholder="Search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{
                    width: '100%',
                    height: '32px',
                    background: 'var(--bg-raised)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '0 10px 0 26px',
                    fontSize: '12px',
                    color: 'var(--text-primary)',
                    outline: 'none',
                    boxSizing: 'border-box',
                  }}
                />
              </div>
            </div>

            {/* Nav items — scrollable */}
            <div
              style={{
                flex: 1,
                overflowY: 'auto',
                padding: '0 10px',
                overscrollBehavior: 'contain',
              }}
            >
              {filteredTabs.map((tab) => (
                <NavRow
                  key={tab.id}
                  item={tab}
                  isSelected={activeTab === tab.id}
                  hasChanges={tabHasChanges(tab.id)}
                  onClick={() => {
                    setActiveTab(tab.id);
                  }}
                />
              ))}
            </div>

            {/* Footer: reload + save */}
            <div
              style={{
                flexShrink: 0,
                padding: '10px',
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              }}
            >
              {/* Reload */}
              <button
                onClick={() => {
                  if (!stillLoadingData && !isSaving) {
                    if (unsavedConfigs.size === 0) {
                      setStillLoadingData(true);
                      setLoadData(true);
                      setUnsavedConfigs(new Set());
                    } else {
                      setPendingConfirm('reload');
                    }
                  }
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  width: '100%',
                  height: '32px',
                  background: 'transparent',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  fontSize: '12px',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  transition: 'background 0.1s, color 0.1s',
                }}
                onMouseEnter={(e) => {
                  (e.currentTarget as HTMLElement).style.background =
                    'var(--bg-hover)';
                  (e.currentTarget as HTMLElement).style.color =
                    'var(--text-primary)';
                }}
                onMouseLeave={(e) => {
                  (e.currentTarget as HTMLElement).style.background =
                    'transparent';
                  (e.currentTarget as HTMLElement).style.color =
                    'var(--text-secondary)';
                }}
                title={
                  unsavedConfigs.size > 0
                    ? 'Reload — unsaved changes will be lost'
                    : 'Reload admin data'
                }
              >
                <IconRefresh size={13} />
                Reload
              </button>

              {/* Save */}
              <button
                onClick={handleSave}
                disabled={totalChanges === 0 || stillLoadingData || isSaving}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  width: '100%',
                  height: '34px',
                  background:
                    totalChanges > 0 && !stillLoadingData && !isSaving
                      ? 'var(--accent)'
                      : 'var(--bg-raised)',
                  border: 'none',
                  borderRadius: '8px',
                  fontSize: '13px',
                  fontWeight: 500,
                  color:
                    totalChanges > 0 && !stillLoadingData && !isSaving
                      ? '#fff'
                      : 'var(--text-muted)',
                  cursor:
                    totalChanges > 0 && !stillLoadingData && !isSaving
                      ? 'pointer'
                      : 'default',
                  transition: 'background 0.15s, color 0.15s, opacity 0.15s',
                  opacity: totalChanges === 0 ? 0.5 : 1,
                }}
                onMouseEnter={(e) => {
                  if (totalChanges > 0 && !stillLoadingData && !isSaving)
                    (e.currentTarget as HTMLElement).style.opacity = '0.88';
                }}
                onMouseLeave={(e) => {
                  (e.currentTarget as HTMLElement).style.opacity =
                    totalChanges === 0 ? '0.5' : '1';
                }}
                title={stillLoadingData ? 'Still loading data…' : undefined}
              >
                <IconDeviceFloppy size={14} />
                {isSaving
                  ? 'Saving…'
                  : stillLoadingData
                  ? 'Still loading…'
                  : totalChanges > 0
                  ? `Save ${totalChanges} change${totalChanges > 1 ? 's' : ''}`
                  : 'Save changes'}
              </button>
            </div>
          </div>

          {/* ── Right Content Pane ───────────────────────────────────────────── */}
          {/* text-neutral-900 dark:text-white establishes the default inherited text color for all
            admin tab components — matching the old AdminUI wrapper so they all render correctly. */}
          <div
            className="new-ui-admin-modal-content text-neutral-900 dark:text-white"
            style={{
              display: 'flex',
              flexDirection: 'column',
              height: '100%',
              minHeight: 0,
              overflow: 'hidden',
              boxSizing: 'border-box',
            }}
          >
            {/* Header row — [Section Title .............. ×]
              flexShrink:0 keeps it fixed while the content below scrolls. */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '20px 24px 16px 24px',
                flexShrink: 0,
              }}
            >
              {/* Section heading */}
              <h2
                style={{
                  fontSize: '18px',
                  fontWeight: 700,
                  color: 'var(--text-primary)',
                  margin: 0,
                }}
              >
                {activeTabItem?.label ?? activeTab}
                {tabHasChanges(activeTab) && (
                  <span
                    style={{
                      fontSize: '13px',
                      color: 'var(--accent)',
                      marginLeft: '8px',
                      fontWeight: 500,
                    }}
                  >
                    ● unsaved
                  </span>
                )}
              </h2>

              <button
                onClick={() => {
                  if (unsavedConfigs.size === 0) onClose();
                  else setPendingConfirm('close');
                }}
                aria-label="Close"
                style={{
                  flexShrink: 0,
                  width: '32px',
                  height: '32px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: '8px',
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  transition: 'background 0.1s, color 0.1s',
                }}
                onMouseEnter={(e) => {
                  (e.currentTarget as HTMLButtonElement).style.background =
                    'var(--bg-hover)';
                  (e.currentTarget as HTMLButtonElement).style.color =
                    'var(--text-primary)';
                }}
                onMouseLeave={(e) => {
                  (e.currentTarget as HTMLButtonElement).style.background =
                    'transparent';
                  (e.currentTarget as HTMLButtonElement).style.color =
                    'var(--text-secondary)';
                }}
              >
                <IconX size={20} stroke={2} />
              </button>
            </div>

            {/* Scrollable content area — sits below the fixed header row */}
            <div
              ref={contentRef}
              data-new-ui-admin-content="true"
              style={{
                flex: 1,
                minHeight: 0,
                padding: '0 24px 40px',
                overflowY: 'auto',
                overscrollBehavior: 'contain',
                position: 'relative',
                boxSizing: 'border-box',
              }}
            >
              {/* Tab content */}
              <React.Suspense
                fallback={
                  <div style={{ color: 'var(--text-muted)', fontSize: '14px' }}>
                    Loading…
                  </div>
                }
              >
                {renderContent()}
              </React.Suspense>
            </div>
          </div>
        </div>

      </div>
    </>
  );
};

export default NewAdminModal;
