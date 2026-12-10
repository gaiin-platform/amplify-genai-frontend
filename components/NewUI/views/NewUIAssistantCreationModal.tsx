/**
 * NewUIAssistantCreationModal — unified ONE-STEP assistant creation form.
 *
 * Replaces the two-popup flow (NewAssistantTypeSelector → AssistantModal) with a
 * single CreationModalShell containing:
 *
 *   Section A — "Who can access this assistant?"
 *     Three option cards: Private / Managed URL / Team
 *
 *   Section B — Form fields
 *     Name · Description · Instructions / System Prompt
 *     Disclaimer to Append to Responses
 *     Data Sources (unified) — method buttons: From your computer / Website URL / OneDrive&SharePoint
 *     Skills · Tools / APIs
 *     Enforce Model
 *
 *   Advanced Settings ▾ (inline accordion at the bottom)
 *     Tags · Conversation Tags · Assistant Type · Allow Request Access
 *     Data Source Options · Message Options · Feature Options · API Options
 *     Email Events (featureFlag-gated, non-collaborative only)
 *
 * Implementation path: Option A (ported fields from AssistantModal).
 *
 * AI builder (flag `aiFormBuilder`): a "Build with AI" chat column beside the form in
 * create, edit and copy — open on create/copy, closed on edit. Wiring lives in
 * assistant/useAssistantCopilot.ts; rules in assistant/assistantCopilotAdapter.ts. The AI
 * never touches access, team/group, publishing, sharing, icon or workflows.
 *
 * Location: components/NewUI/views/NewUIAssistantCreationModal.tsx
 */

import React, {
    useState,
    useRef,
    useCallback,
    useContext,
    useEffect,
} from 'react';
import { v4 as uuidv4 } from 'uuid';
import {
    IconSparkles,
    IconLock,
    IconShare,
    IconSettings,
    IconUsers,
    IconChevronDown,
    IconChevronRight,
    IconAlertTriangle,
    IconFiles,
    IconUpload,
    IconWorldWww,
    IconCloudUpload,
    IconBrain,
    IconPlugConnected,
    IconTemplate,
    IconCheck,
    IconX,
    IconCopy,
} from '@tabler/icons-react';
import { WorkflowTemplatePicker } from './assistant/WorkflowTemplatePicker';
import { decideWorkflowTemplateSave } from './assistant/workflowTemplateSave';
import { AssistantWorkflowDisplay } from '@/components/Promptbar/components/AssistantModalComponents/AssistantWorkflowDisplay';
import { registerAstWorkflowTemplate } from '@/services/assistantWorkflowService';
import type { AstWorkflow } from '@/types/assistantWorkflows';
import { useSession } from 'next-auth/react';
import HomeContext from '@/components/Home/home.context';
import { CreationModalShell } from '@/components/NewUI/shared/CreationModalShell';
import { FormCopilotPanel } from '@/components/NewUI/shared/formCopilot/FormCopilotPanel';
import { useCopilotCloseGuard } from '@/components/NewUI/shared/formCopilot/useCopilotCloseGuard';
import { useAssistantCopilot } from '@/components/NewUI/views/assistant/useAssistantCopilot';
import { ModelPicker, EffortLevel } from '@/components/NewUI/shared/ModelPicker';
import { AssistantDefinition, AssistantProviderID } from '@/types/assistant';
import { Prompt } from '@/types/prompt';
import { MessageType, newMessage } from '@/types/chat';
import { DefaultModels } from '@/types/model';
import { Group, GroupAccessType, GroupUpdateType } from '@/types/groups';
import { AstPathData } from '@/components/Promptbar/components/AssistantModalComponents/AssistantPathEditor';
import { AttachedDocument } from '@/types/attacheddocument';
import { DriveFilesDataSources } from '@/types/integrations';
import { SkillReference, SkillSelectionMode } from '@/types/skill';
import { createAssistant, addAssistantPath, lookupAssistant } from '@/services/assistantService';
import { startMissingEmbeddings } from '@/services/adminService';
import { deleteFile, getFileDownloadUrl } from '@/services/fileService';
import { deleteScheduledTask, getScheduledTask } from '@/services/scheduledTasksService';
import { cronToDriveRescanSchedule, determineDriveScanCron, determineWebsiteScanCron, manageScheduledTasks } from '@/utils/app/scheduledTasks';
import type { DriveRescanSchedule } from '@/components/Promptbar/components/AssistantModalComponents/AssistantDriveDataSources';
import { Filter } from 'bad-words';
import { updateGroupAssistants } from '@/services/groupsService';
import { collectOtherMembers, createGroupWithMembers } from '@/components/NewUI/views/assistant/groupCreationModel';
import { ConfirmDialog } from '@/components/NewUI/shared/ConfirmDialog';
import { PromptOptimizerButton } from '@/components/NewUI/shared/PromptOptimizerButton';
import { useStableFeatureFlags } from '@/components/NewUI/shared/useStableFeatureFlags';
import { checkSlugSystemTerms, cleanSlug, validateSlug } from '@/components/NewUI/views/assistant/assistantPathRules';
import { buildThinkingFields, readEnforcedEffort } from '@/components/NewUI/views/assistant/enforcedEffortModel';
import { GroupAssistantSettingsPanel } from '@/components/NewUI/views/assistant/GroupAssistantSettingsPanel';
import { AssistantPublishLinkSection } from '@/components/NewUI/views/assistant/AssistantPublishLinkSection';
import { AssistantPathField } from '@/components/NewUI/views/assistant/AssistantPathField';
import {
    ACCESS_KIND_KEY,
    GENERATED_PATH_PATTERN,
    GROUP_PUBLIC_ACCESS,
    deriveAccessKind,
    isPublishedLink,
    isRestrictedLink,
    planAssistantPath,
} from '@/components/NewUI/views/assistant/assistantLinkModel';
import {
    GroupSettings,
    buildGroupData,
    hasPendingGroupTypeUploads,
    preserveUnmanagedData,
    readGroupSettings,
} from '@/components/NewUI/views/assistant/groupAssistantSettingsModel';
import {
    conversionDialogCopy,
    copyModalTitle,
    copyName,
    crossesGroupBoundary,
} from '@/components/NewUI/views/assistant/assistantTypeSwitch';
import { getAgentTools } from '@/services/agentService';
import { getOpsForUser } from '@/services/opsService';
import { filterSupportedIntegrationOps } from '@/utils/app/ops';
import { createAssistantPrompt, handleUpdateAssistantPrompt } from '@/utils/app/assistants';
import { getUserIdentifier } from '@/utils/app/data';
import { shareAssistantWithEmails, AssistantShareResult } from '@/components/NewUI/shared/shareAssistantWithEmails';
import { joinEmails } from '@/components/NewUI/shared/shareOutcome';
import toast from 'react-hot-toast';
import { promptForData } from '@/utils/app/llm';
import { COMMON_DISALLOWED_FILE_EXTENSIONS } from '@/utils/app/const';
import { getSettings } from '@/utils/app/settings';
import { filterModels } from '@/utils/app/models';
import { opLanguageOptionsMap } from '@/types/op';
import { Flag } from '@/components/ReusableComponents/FlagsMap';
import { ToggleSwitch } from '@/components/NewUI/shared/ToggleSwitch';
import { EmailChipsInput } from '@/components/NewUI/shared/EmailChipsInput';
import { SignInRequiredNote } from '@/components/NewUI/shared/SignInRequiredNote';
import { InfoTooltip } from '@/components/NewUI/shared/InfoTooltip';
import { AssistantEmailEventsPanel } from '@/components/NewUI/views/assistant/AssistantEmailEventsPanel';
import { addEventTemplate } from '@/services/emailEventService';
import { compareEmailEventTemplates, formatEmailEventTemplate, safeEmailEventTag } from '@/utils/app/assistantEmailEvents';
import { isWebsiteDs } from '@/components/DataSources/WebsiteURLInput';
import { NewWebsiteSourceInput } from '@/components/NewUI/views/assistant/NewWebsiteSourceInput';
import { DriveSourcesPanel } from '@/components/NewUI/views/assistant/DriveSourcesPanel';
import { AttachFile } from '@/components/Chat/AttachFile';
import { DataSourceCardStatus } from '@/components/NewUI/shared/DataSourceCard';
import { AttachedDataSources } from '@/components/NewUI/views/assistant/AttachedDataSources';
import {
    SitemapEditResult,
    applySitemapEdit,
    mergeSitemapExclusions,
    scrapedFileKey,
    scrapedFilesToDelete,
    websiteUrlsAfterRemoval,
    withSitemapExclusions,
} from '@/components/NewUI/views/assistant/dataSourceGroupingModel';
import {
    DataSourceLibraryPicker,
    PickedLibraryFile,
} from '@/components/NewUI/shared/DataSourceLibraryPicker';
import { FileDropZone } from '@/components/NewUI/shared/FileDropZone';
import { processDragDropFiles } from '@/utils/fileHandler';
import { totalSelectionCount, asDriveSelection } from '@/components/NewUI/views/assistant/driveBrowserModel';
import { SkillsCapabilityPanel } from './assistant/SkillsCapabilityPanel';
import { CapabilityCard } from './assistant/CapabilityCard';
import { AssistantIconField } from './assistant/AssistantIconField';
import { iconKeysToDelete, readIconRef, toStoredIcon, withAstIcon } from './assistant/assistantIconModel';
import { RefreshSchedulePanel } from './assistant/RefreshSchedulePanel';
import {
    DEFAULT_DRIVE_SCHEDULE,
    setWebsiteScanFrequency,
    websiteScheduleRows,
    withDriveDefaults,
} from './assistant/refreshScheduleModel';
import { RescanTaskIds, hasRescanWork, rescanSignature, rescanSignatureChanged, sameTaskIds, syncRescanTasks, withScheduledTaskIds } from './assistant/rescanTaskSync';
import { ToolsCapabilityPanel } from './assistant/ToolsCapabilityPanel';
import {
    buildStoredOperations,
    describeToolSelection,
    httpApisFromStoredOperations,
    integrationOpsFromStoredOperations,
} from './assistant/toolSelectionModel';

// ── Constants ──────────────────────────────────────────────────────────────────

/** id of AttachFile's hidden <input type="file"> — reused by the card Retry action. */
const ATTACH_FILE_INPUT_ID = '__attachFile_newui_assistant';

/**
 * How long a data source may sit without forward progress before its card flips
 * to the error state. AttachFile polls the content-ready endpoint for up to 120s
 * and reports nothing while it does, so this must sit comfortably above that.
 */
const UPLOAD_STALL_MS = 150_000;
const SLUG_CHECK_DEBOUNCE_MS = 2_000;

// ── Types ──────────────────────────────────────────────────────────────────────

type AccessModel = 'private' | 'managed' | 'collaborative';
type TeamMode = 'existing' | 'new';

export interface NewUIAssistantCreationModalProps {
    onClose: () => void;
    /**
     * Pre-selected group ID — passed from "New Assistant" in the Teams tab so
     * that card 3 is pre-selected and the group is already chosen.
     */
    initialGroupId?: string;
    /**
     * When provided, the modal opens in **edit mode**:
     *  - All form fields are pre-populated from the existing assistant's definition.
     *  - Title changes to "Edit Assistant", save button to "Save Changes".
     *  - Save calls createAssistant() with the existing assistantId so the backend
     *    treats the call as an update rather than a create.
     */
    editingAssistant?: Prompt;
    /** Prefill a new assistant from a received shared assistant; never edits the source. */
    copyingAssistant?: Prompt;
    /**
     * Copy mode only: which access card the copy starts on, and what its name/header say
     * ("… (Group copy)"). Used when an edit crossed the group boundary — see assistantTypeSwitch.ts.
     */
    copyTargetAccess?: AccessModel;
    /**
     * Edit mode only: the user chose to switch between a group and a regular assistant. The
     * backend cannot convert one into the other, so the host closes this editor and opens the
     * creation modal as a copy of `source` on `target`. Without it, the cross-boundary cards are
     * disabled rather than saving a type change that would not be honored.
     */
    onRequestCopy?: (source: Prompt, target: AccessModel) => void;
    /**
     * Editing a group assistant: show a "Group settings" button next to the group note. The host closes
     * this editor and opens the group's settings (one modal at a time). Without it the button is hidden.
     */
    onManageGroup?: (group: Group) => void;
    copyProvenance?: {
        sharedBy: string;
        sharedAt?: number;
        note?: string;
        sourceAssistantId?: string;
        sourcePromptId?: string;
    };
}

// ── Shared field styles ────────────────────────────────────────────────────────

const inputStyle: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    borderRadius: 8,
    border: '1px solid var(--border-subtle)',
    background: 'var(--bg-app)',
    color: 'var(--text-primary)',
    padding: '8px 12px',
    fontSize: 14,
    fontFamily: 'Inter, ui-sans-serif, sans-serif',
    outline: 'none',
    transition: 'border-color 120ms ease',
};

const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: 13,
    fontWeight: 500,
    color: 'var(--text-secondary)',
    marginBottom: 6,
};

const fieldGroupStyle: React.CSSProperties = {
    marginBottom: 20,
};

const sectionHeadingStyle: React.CSSProperties = {
    fontSize: 13,
    fontWeight: 600,
    color: 'var(--text-secondary)',
    margin: '0 0 12px',
    textTransform: 'uppercase' as const,
    letterSpacing: '0.04em',
};

// ── Flag definitions (copied from AssistantModal.tsx — not exported from there) ─

/** Only includeDownloadLinks is surfaced to users; the rest keep default values. */
const DATA_SOURCE_FLAGS: Flag[] = [
    { label: 'Include Download Links for Referenced Documents', key: 'includeDownloadLinks', defaultValue: false,
      description: 'Assistant can include hyperlinks to relevant downloadable documents in its responses.' },
    { label: 'Include Attached Documents in RAG', key: 'ragAttachedDocuments', defaultValue: false,
      description: 'Allows Retrieval-Augmented Generation (RAG) to be performed on user-attached documents.' },
    { label: 'Include Attached Documents in Prompt', key: 'insertAttachedDocuments', defaultValue: true,
      description: 'The assistant will receive the full content of user-attached documents. (Recommended)' },
    { label: 'Include Conversation Documents in RAG', key: 'ragConversationDocuments', defaultValue: true,
      description: 'Applies RAG to documents from earlier in the conversation. (Recommended)' },
    { label: 'Include Conversation Documents in Prompt', key: 'insertConversationDocuments', defaultValue: false,
      description: 'The assistant receives the full content of documents from earlier in the conversation.' },
    { label: 'Include Attached Data Source Metadata in Prompt', key: 'insertAttachedDocumentsMetadata', defaultValue: false,
      description: 'Provides metadata of currently attached documents. (NOT Recommended)' },
    { label: 'Include Conversation Data Source Metadata in Prompt', key: 'insertConversationDocumentsMetadata', defaultValue: false,
      description: 'Provides metadata of documents from earlier in the conversation. (NOT Recommended)' },
    { label: 'Disable Data Source Insertion', key: 'disableDataSources', defaultValue: false,
      description: 'Ignores all user-provided documents. (NOT Recommended)' },
];
const VISIBLE_DATA_SOURCE_FLAGS = DATA_SOURCE_FLAGS.filter((f) => f.key === 'includeDownloadLinks');

const MESSAGE_OPTION_FLAGS: Flag[] = [
    { label: 'Include Message IDs in Messages',              key: 'includeMessageIds',           defaultValue: false },
    { label: 'Insert Line Numbers in User Messages',         key: 'includeUserLineNumbers',       defaultValue: false },
    { label: 'Insert Line Numbers in Assistant Messages',    key: 'includeAssistantLineNumbers',  defaultValue: false },
];

const FEATURE_OPTION_FLAGS: Flag[] = [
    { label: 'Allow Assistant to Create Artifacts', key: 'IncludeArtifactsInstr', defaultValue: true },
];

const API_OPTION_FLAGS: Flag[] = [
    { label: 'Allow Assistant to Use API Capabilities', key: 'IncludeApiInstr', defaultValue: false },
];


// ── AccessRadioCard ────────────────────────────────────────────────────────────
// Individual tile in the horizontal "who can access?" radio group.
// Implements role="radio" + aria-checked + roving tabindex (part of a radiogroup).
// Space / Enter selects; arrow keys are handled by the parent radiogroup container.

interface AccessRadioCardProps {
    id: string;
    value: AccessModel;
    selected: boolean;
    disabled?: boolean;
    icon: React.ReactNode;
    title: string;
    description: string;
    onSelect: () => void;
    /** id of the config panel this card controls — wires aria-controls */
    panelId: string;
}

const AccessRadioCard = React.forwardRef<HTMLDivElement, AccessRadioCardProps>(
    ({ id, value, selected, disabled = false, icon, title, description, onSelect, panelId }, ref) => {
        const [hovered, setHovered] = useState(false);

        return (
            <div
                ref={ref}
                id={id}
                role="radio"
                aria-checked={selected}
                aria-disabled={disabled}
                aria-controls={panelId}
                // Roving tabindex: selected card is the tab stop for the group
                tabIndex={selected ? 0 : -1}
                onClick={disabled ? undefined : onSelect}
                onKeyDown={(e) => {
                    if (disabled) return;
                    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); onSelect(); }
                    // Arrow keys are handled by the parent radiogroup container
                }}
                onMouseEnter={() => !disabled && setHovered(true)}
                onMouseLeave={() => setHovered(false)}
                onFocus={(e) => {
                    (e.currentTarget as HTMLElement).style.boxShadow =
                        '0 0 0 3px color-mix(in srgb, var(--accent) 28%, transparent)';
                }}
                onBlur={(e) => {
                    (e.currentTarget as HTMLElement).style.boxShadow = 'none';
                }}
                style={{
                    // Equal-height column layout
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-start',
                    gap: 10,
                    padding: '14px 15px',
                    borderRadius: 10,
                    border: `2px solid ${
                        selected
                            ? 'var(--accent)'
                            : hovered && !disabled
                                ? 'color-mix(in srgb, var(--accent) 35%, var(--border-subtle))'
                                : 'var(--border-subtle)'
                    }`,
                    background: selected
                        ? 'color-mix(in srgb, var(--accent) 8%, var(--bg-raised))'
                        : hovered && !disabled
                            ? 'var(--bg-hover)'
                            : 'var(--bg-raised)',
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    opacity: disabled ? 0.45 : 1,
                    transition: 'border-color 140ms ease, background 140ms ease',
                    userSelect: 'none',
                    outline: 'none',
                }}
            >
                {/* Icon */}
                <span style={{
                    lineHeight: 0,
                    color: selected ? 'var(--accent)' : 'var(--text-secondary)',
                    transition: 'color 140ms ease',
                }}>
                    {icon}
                </span>

                {/* Text block — always same layout so cards stay equal height */}
                <div>
                    <div style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: 'var(--text-primary)',
                        marginBottom: 4,
                        lineHeight: 1.3,
                    }}>
                        {title}
                    </div>
                    <div style={{
                        fontSize: 12,
                        color: 'var(--text-muted)',
                        lineHeight: 1.45,
                    }}>
                        {description}
                    </div>
                </div>
            </div>
        );
    }
);
AccessRadioCard.displayName = 'AccessRadioCard';

// ── Field style helpers ────────────────────────────────────────────────────────

const fieldStyle: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    borderRadius: 8,
    border: '1px solid var(--border-subtle)',
    background: 'var(--bg-app)',
    color: 'var(--text-primary)',
    padding: '7px 10px',
    fontSize: 13,
    fontFamily: 'Inter, ui-sans-serif, sans-serif',
    outline: 'none',
};

// ── SectionDivider ─────────────────────────────────────────────────────────────

const SectionDivider: React.FC<{ label?: string }> = ({ label }) => (
    <div
        style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            margin: '24px 0 20px',
        }}
    >
        <div style={{ height: 1, flex: 1, background: 'var(--border-subtle)' }} />
        {label && (
            <span
                style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: 'var(--text-muted)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    whiteSpace: 'nowrap',
                }}
            >
                {label}
            </span>
        )}
        {label && <div style={{ height: 1, flex: 1, background: 'var(--border-subtle)' }} />}
    </div>
);

// ── Main component ─────────────────────────────────────────────────────────────

export const NewUIAssistantCreationModal: React.FC<NewUIAssistantCreationModalProps> = ({
    onClose,
    initialGroupId,
    editingAssistant,
    copyingAssistant,
    copyTargetAccess,
    onRequestCopy,
    onManageGroup,
    copyProvenance,
}) => {
    const isEditMode = !!editingAssistant;
    const sourceAssistant = editingAssistant ?? copyingAssistant;
    const isCopyMode = !isEditMode && !!copyingAssistant;
    const {
        state: {
            featureFlags,
            groups,
            amplifyUsers,
            prompts,
            availableModels,
            selectedAssistant,
            chatEndpoint,
            // Needed by the drag-and-drop path so dropped files log the same stats event as picked files.
            statsService,
            defaultAccount,
        },
        dispatch: homeDispatch,
        setLoadingMessage,
        getDefaultModel,
    } = useContext(HomeContext);
    // PromptOptimizerButton reads the stable flags; the Instructions label row uses the same source.
    const stableFeatureFlags = useStableFeatureFlags();

    const { data: session } = useSession();
    const userIdentifier = getUserIdentifier(session?.user);

    // ── Section A: access type ─────────────────────────────────────────────
    // In edit mode, derive initial access type from the existing assistant.
    const deriveInitialAccessType = (): AccessModel => {
        if (editingAssistant) {
            const def = editingAssistant.data?.assistant?.definition as AssistantDefinition | undefined;
            return deriveAccessKind({
                groupId: editingAssistant.groupId ?? undefined,
                astPath: def?.astPath || (def?.data?.astPath as string | undefined),
                accessKind: def?.data?.[ACCESS_KIND_KEY] as string | undefined,
            });
        }
        // Copies begin as private, recipient-owned assistants unless the caller picked a kind.
        if (isCopyMode) return copyTargetAccess ?? 'private';
        return initialGroupId ? 'collaborative' : 'private';
    };
    const [accessType, setAccessType] = useState<AccessModel>(deriveInitialAccessType);

    /** Edit mode: a group <-> regular switch the user asked for, awaiting "create a copy instead". */
    const [pendingConversion, setPendingConversion] = useState<AccessModel | null>(null);
    // Leaving for the group's settings discards this editor's unsaved changes, so ask first.
    const [confirmManageGroup, setConfirmManageGroup] = useState(false);
    const sourceIsGroup = !!sourceAssistant?.groupId;
    /** Editing an existing group assistant: group, owner and settings are fixed; the group panel shows. */
    const isGroupEdit = isEditMode && !!editingAssistant?.groupId;
    const editGroup: Group | undefined = isGroupEdit
        ? (groups as Group[]).find((g) => g.id === editingAssistant!.groupId)
        : undefined;
    const groupContext = {
        groupTypes: editGroup?.groupTypes ?? [],
        supportConvAnalysis: !!editGroup?.supportConvAnalysis,
    };
    // Group-only settings (publish, tracking/analysis, group types). Seeded once from the stored
    // definition; see groupAssistantSettingsModel for what the save carries forward.
    const [groupSettings, setGroupSettings] = useState<GroupSettings>(() =>
        readGroupSettings(
            (editingAssistant?.data?.assistant?.definition as AssistantDefinition | undefined)?.data as Record<string, any> | undefined,
            groupContext,
        ),
    );
    /** True when picking `value` in edit mode would change the assistant's owner (user <-> group). */
    const switchNeedsCopy = (value: AccessModel): boolean =>
        isEditMode && crossesGroupBoundary(sourceIsGroup, value);
    /** The one door for access-card changes (click and arrow keys alike). */
    const requestAccessChange = (value: AccessModel) => {
        if (value === accessType) return;
        if (switchNeedsCopy(value)) {
            setPendingConversion(value);
            return;
        }
        setAccessType(value);
    };

    // 'I manage it' sub-state: the people it is shared with
    const [emailList, setEmailList] = useState<string[]>([]);
    /** Emails already on the allow-list when editing — only newly added people get a share on save. */
    const alreadyAllowedEmails = useRef<string[]>([]);
    const [slug, setSlug] = useState('');
    const generatedRestrictedPath = useRef(`a-${uuidv4().replace(/-/g, '')}`);
    const [slugError, setSlugError] = useState('');
    const slugCheckRequestSeq = useRef(0);

    // Group (Team) sub-state
    const [teamMode, setTeamMode] = useState<TeamMode>(() => {
        if (initialGroupId) return 'existing';
        const hasManageableGroup = groups.some((group: Group) => {
            const access = userIdentifier ? group.members?.[userIdentifier] : undefined;
            return access === GroupAccessType.ADMIN || access === GroupAccessType.WRITE;
        });
        return hasManageableGroup ? 'existing' : 'new';
    });
    const [selectedGroupId, setSelectedGroupId] = useState<string | null>(() => {
        if (initialGroupId) return initialGroupId;
        const manageableGroup = groups.find((group: Group) => {
            const access = userIdentifier ? group.members?.[userIdentifier] : undefined;
            return access === GroupAccessType.ADMIN || access === GroupAccessType.WRITE;
        });
        return manageableGroup?.id ?? null;
    });
    const createdGroupRef = useRef<Group | null>(null);
    const [newTeamName, setNewTeamName] = useState('');
    const [selectedMemberEmails, setSelectedMemberEmails] = useState<string[]>([]);
    const [newMemberAccessMap, setNewMemberAccessMap] = useState<Record<string, GroupAccessType>>({});

    // "Publish at a link" — offered by every access type. Seeded from the stored definition, so an edit that
    // doesn't touch the setting keeps the link; switching it off and saving unpublishes.
    const storedDef = isEditMode
        ? (editingAssistant?.data?.assistant?.definition as AssistantDefinition | undefined)
        : undefined;
    const storedAstPath = storedDef ? (storedDef.astPath ?? (storedDef.data?.astPath as string | undefined)) : undefined;
    const storedAstPathData = storedDef?.data?.astPathData as AstPathData | undefined;
    const publishedNow = isPublishedLink(deriveInitialAccessType(), storedAstPath);
    const [publishEnabled, setPublishEnabled] = useState<boolean>(publishedNow);
    /** Published, but only people with access (you; for 'I manage it', the shared people) can open it. */
    const [linkRestricted, setLinkRestricted] = useState<boolean>(
        publishedNow && isRestrictedLink(deriveInitialAccessType(), storedAstPathData),
    );
    /** The slug input is live (and being availability-checked) whenever the link switch is on. */
    const pathInputActive = publishEnabled && !!featureFlags.assistantPathPublishing;

    // Slug availability check state
    const [isCheckingSlug, setIsCheckingSlug] = useState(false);
    const [slugAvailable, setSlugAvailable] = useState<boolean | null>(null);
    const [slugCheckMessage, setSlugCheckMessage] = useState('');

    // ── Section B: core form fields ───────────────────────────────────────
    const [name, setName] = useState('');
    const [nameError, setNameError] = useState('');
    const [description, setDescription] = useState('');
    const [instructions, setInstructions] = useState('');
    const [disclaimer, setDisclaimer] = useState('');
    const [enforceModel, setEnforceModel] = useState(false);
    const [enforcedModelId, setEnforcedModelId] = useState<string | undefined>(undefined);
    const [effortLevel, setEffortLevel] = useState<EffortLevel>('off');

    // ── Data sources state ────────────────────────────────────────────────
    const [dataSources, setDataSources] = useState<AttachedDocument[]>([]);
    const [documentState, setDocumentState] = useState<{ [key: string]: number }>({});
    /** Which data-source input panel is open: null = none. 'library' browses already-uploaded files. */
    const [activeDataSourceMethod, setActiveDataSourceMethod] = useState<'upload' | 'library' | 'website' | 'drive' | null>(null);
    const [websiteUrls, setWebsiteUrls] = useState<any[]>([]);
    /**
     * Ids of the sources the server already has (loaded with the assistant). Only these have an
     * embedding status to show; anything added in this editing session is not embedded until saved.
     */
    const savedSourceIds = useRef<ReadonlySet<string>>(new Set());
    /**
     * Stored files of scraped website pages the user removed. They belong to this assistant alone,
     * so they are deleted once a save succeeds (never before — cancelling must leave them intact).
     */
    const queuedScrapedDeletes = useRef<string[]>([]);
    /** id → failure reason. Drives the card's error state (icon + subtitle only). */
    const [dataSourceErrors, setDataSourceErrors] = useState<{ [key: string]: string }>({});
    /** id → cancel closure handed back by AttachFile for in-flight uploads. */
    const abortUploadRef = useRef<{ [key: string]: (() => void) | undefined }>({});
    const [integrationDataSources, setIntegrationDataSources] = useState<DriveFilesDataSources | undefined>(undefined);
    /**
     * The drive selection as it arrived from a saved assistant. Re-ticking a row
     * that was already saved has to restore its captured file list and
     * datasource pointers rather than blanking them, or the save step orphans
     * the S3 objects behind them.
     */
    const initIntegrationDataSources = useRef<DriveFilesDataSources | undefined>(undefined);

    // ── Refresh schedules (website + drive sources) ───────────────────────
    /** The drive refresh schedule. `null` until the saved one has loaded; saving leaves the task alone while null. */
    const [driveSchedule, setDriveSchedule] = useState<DriveRescanSchedule | null>(null);
    const [driveScheduleLoadFailed, setDriveScheduleLoadFailed] = useState(false);
    /** The drive schedule as it was saved; `null` until loaded (or if it could not be). Baseline for "did the schedule change". */
    const loadedDriveSchedule = useRef<DriveRescanSchedule | null>(null);

    // ── Assistant icon ────────────────────────────────────────────────────
    const [astIcon, setAstIcon] = useState<AttachedDocument | undefined>(undefined);
    const [iconUploading, setIconUploading] = useState(false);
    /** Icon files the user replaced or removed. Deleted only after a successful save. */
    const queuedIconDeletes = useRef<string[]>([]);
    /** Files attached from the library since the last save, by file id. Their embeddings may not exist (uploaded
     *  with RAG off), unlike files uploaded here, which are embedded as part of the upload. */
    const newLibraryFiles = useRef<Record<string, { name: string; type: string }>>({});

    // ── Skills state ──────────────────────────────────────────────────────
    const [selectedSkills, setSelectedSkills] = useState<SkillReference[]>([]);
    const [skillSelectionMode, setSkillSelectionMode] = useState<SkillSelectionMode>('auto');

    // ── Tools / APIs state ────────────────────────────────────────────────
    const [selectedApis, setSelectedApis] = useState<any[]>([]);
    const [apiInfo, setApiInfo] = useState<any[]>([]);
    const [availableApis, setAvailableApis] = useState<any[] | null>(null);
    const [availableAgentTools, setAvailableAgentTools] = useState<Record<string, any> | null>(null);
    const [builtInAgentTools, setBuiltInAgentTools] = useState<string[]>([]);
    const apiRequestSeq = useRef(0);

    // ── Workflow template state ───────────────────────────────────────────
    /** ID of the selected base workflow template. Empty string → undefined on save. */
    const [baseWorkflowTemplateId, setBaseWorkflowTemplateId] = useState<string | undefined>(undefined);
    /** Display name of that template, saved with the assistant so a viewer who cannot read the
     *  template (private, owned by someone else) can still be told which workflow it runs. */
    const [workflowTemplateName, setWorkflowTemplateName] = useState<string | undefined>(undefined);
    /** The assistant's OWN configured copy of the base template (`data.workflowTemplateId`).
     *  Cleared when the base template changes. See assistant/workflowTemplateSave. */
    const [astWorkflowTemplateId, setAstWorkflowTemplateId] = useState<string | undefined>(undefined);
    /** `workflowTemplateId` as loaded into the editor (edit OR copy), to tell "unchanged" from
     *  "base template switched". Not `existingDef`: that is undefined when copying. */
    const [loadedWorkflowTemplateId, setLoadedWorkflowTemplateId] = useState<string | undefined>(undefined);
    /** The configured template AssistantWorkflowDisplay last reported; null while only viewing. */
    const [currentWorkflowTemplate, setCurrentWorkflowTemplate] = useState<AstWorkflow | null>(null);

    // ── Advanced section state ────────────────────────────────────────────
    const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
    const [copiedAssistantId, setCopiedAssistantId] = useState(false);
    const [tags, setTags] = useState('');
    const [conversationTags, setConversationTags] = useState('');

    // Assistant Type (opsLanguageVersion) — default "v1 = Standard"
    // Note: overridden to 'v4' when a workflow template is selected (see save flow)
    const [opsLanguageVersion, setOpsLanguageVersion] = useState('v1');

    // Allow other users to request access to this assistant
    const [availableOnRequest, setAvailableOnRequest] = useState(false);

    // Data source / message / feature / API option flags
    const [dataSourceOptions, setDataSourceOptions] = useState<{ [k: string]: boolean }>(() =>
        DATA_SOURCE_FLAGS.reduce((acc, f) => ({ ...acc, [f.key]: f.defaultValue }), {})
    );
    const [messageOptions, setMessageOptions] = useState<{ [k: string]: boolean }>(() =>
        MESSAGE_OPTION_FLAGS.reduce((acc, f) => ({ ...acc, [f.key]: f.defaultValue }), {})
    );
    const [featureOptions, setFeatureOptions] = useState<{ [k: string]: boolean }>(() => {
        const settings = getSettings(featureFlags);
        return FEATURE_OPTION_FLAGS.reduce((acc: { [k: string]: boolean }, f) => {
            if (f.key === 'IncludeArtifactsInstr') {
                if (featureFlags.artifacts && (settings as any).featureOptions?.includeArtifacts) acc[f.key] = f.defaultValue;
            } else {
                acc[f.key] = f.defaultValue;
            }
            return acc;
        }, {});
    });
    const [apiOptions, setApiOptions] = useState<{ [k: string]: boolean }>(() =>
        API_OPTION_FLAGS.reduce((acc: { [k: string]: boolean }, f) => {
            if (f.key === 'IncludeApiInstr') { if (featureFlags.assistantApis) acc[f.key] = f.defaultValue; }
            else acc[f.key] = f.defaultValue;
            return acc;
        }, {})
    );

    // Email events — gated by featureFlags.assistantEmailEvents; non-collaborative only
    const [enableEmailEvents, setEnableEmailEvents] = useState(false);
    const [emailEventTag, setEmailEventTag] = useState<string | undefined>(undefined);
    const [emailEventTemplate, setEmailEventTemplate] = useState<{ systemPrompt?: string; userPrompt?: string } | undefined>(undefined);
    const [isEmailTagAvailable, setIsEmailTagAvailable] = useState(false);
    const [isCheckingEmailTag, setIsCheckingEmailTag] = useState(false);

    // ── Download state ────────────────────────────────────────────────────
    /** id of the data source currently being downloaded (fetching presigned URL) */
    const [downloadingId, setDownloadingId] = useState<string | null>(null);

    // ── Save / loading state ──────────────────────────────────────────────
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState('');

    // ── Pre-populate form from an existing assistant or copy source ─────────
    useEffect(() => {
        if (!sourceAssistant) return;

        const def = sourceAssistant.data?.assistant?.definition as AssistantDefinition | undefined;
        if (!def) return;

        // Section B — core fields
        setName(isCopyMode
            ? (copyTargetAccess ? copyName(def.name, copyTargetAccess) : `${def.name ?? ''} (Copy)`)
            : (def.name ?? ''));
        setDescription(def.description ?? '');
        setInstructions(def.instructions ?? '');
        setDisclaimer(def.disclaimer ?? '');

        // Tags
        if (Array.isArray(def.tags) && !isCopyMode) setTags(def.tags.join(', '));
        const convTags = (def.data as any)?.conversationTags;
        if (Array.isArray(convTags) && !isCopyMode) setConversationTags(convTags.join(', '));

        // Enforce model
        const enforcedModel = (def.data as any)?.model as string | undefined;
        // The enforced reasoning level is a managed field (see enforcedEffortModel): show what is stored.
        setEffortLevel(readEnforcedEffort(def.data as Record<string, any> | undefined));
        if (enforcedModel) {
            setEnforceModel(true);
            setEnforcedModelId(enforcedModel);
        }

        // Data sources (existing S3 keys — pre-loaded; new uploads handled by upload UI).
        // Already-saved sources are complete, so seed them at 100 or their cards
        // would spin forever waiting on an upload that already happened.
        savedSourceIds.current = new Set();
        queuedScrapedDeletes.current = [];
        if (Array.isArray(def.dataSources)) {
            const existing = def.dataSources as AttachedDocument[];
            // Copy mode keeps file references but never reuses mutable source objects.
            // A file taken from a group assistant is still group-scoped until the copy is saved, so make
            // sure each one says so (downloads need the group id); saving strips it for a regular assistant.
            const copiedSources = existing.map((source) => ({
                ...source,
                ...(sourceAssistant?.groupId && !(source as any).groupId ? { groupId: sourceAssistant.groupId } : {}),
            }));
            savedSourceIds.current = new Set(copiedSources.map((ds) => ds.id));
            setDataSources(copiedSources);
            setDocumentState((prev) => {
                const next = { ...prev };
                copiedSources.forEach((ds) => { next[ds.id] = 100; });
                return next;
            });
        }

        // OneDrive / SharePoint selections.
        // Without this the save below (which only writes integrationDriveData
        // when it is truthy) drops every drive file the assistant had, and the
        // panel shows nothing as selected.
        const driveData = (def.data as any)?.integrationDriveData as DriveFilesDataSources | undefined;
        if (!isCopyMode && driveData && Object.keys(driveData).length > 0) {
            const copiedDriveData = isCopyMode
                ? JSON.parse(JSON.stringify(driveData)) as DriveFilesDataSources
                : driveData;
            setIntegrationDataSources(copiedDriveData);
            initIntegrationDataSources.current = copiedDriveData;
        }

        // Website URLs
        const wUrls = (def.data as any)?.websiteUrls;
        if (Array.isArray(wUrls)) setWebsiteUrls(wUrls);

        // Icon. Only an edit keeps the file: deleting the original assistant deletes its icon file,
        // so a copy that pointed at the same key would lose its icon with it.
        const storedIcon = (def.data as any)?.astIcon;
        if (isEditMode && readIconRef(storedIcon)) setAstIcon(storedIcon as AttachedDocument);

        // Skills
        const skills = (def.data as any)?.skills;
        if (Array.isArray(skills)) setSelectedSkills(skills);
        const skillMode = (def.data as any)?.skillSelectionMode;
        if (skillMode) setSkillSelectionMode(skillMode);

        // Restore the selection from data.operations — it is what chat runs and what every
        // save has always stored. `def.tools` is only the fallback: backends that predate the
        // fix drop it on save, so it is empty on anything they return. Integration ops run on
        // the *user's own* connection, so a copied or shared assistant keeps them; a user who
        // hasn't connected the integration sees it as "Not connected" in the panel.
        const storedIntegrationOps = integrationOpsFromStoredOperations((def.data as any)?.operations);
        if (storedIntegrationOps.length > 0) setSelectedApis(storedIntegrationOps);
        else if (Array.isArray(def.tools)) setSelectedApis(def.tools);
        // `data.operations` also holds the integration ops (mirrored from `tools` on save), so only
        // the custom HTTP APIs belong in `apiInfo`; hydrating the rest would write stale copies back.
        setApiInfo(httpApisFromStoredOperations((def.data as any)?.operations));
        const builtIn = (def.data as any)?.builtInOperations;
        if (Array.isArray(builtIn)) setBuiltInAgentTools(builtIn);

        // Workflow template.
        // Without this the save below only writes workflowTemplateId when
        // baseWorkflowTemplateId is truthy, so editing a workflow assistant saved
        // opsLanguageVersion 'v4' (which IS hydrated, just below) with no template
        // — silently dropping the workflow. AssistantModal.tsx:378 hydrates it too.
        const workflowTemplate = (def.data as any)?.baseWorkflowTemplateId as string | undefined;
        if (workflowTemplate) {
            setBaseWorkflowTemplateId(workflowTemplate);
            // The configured copy of the base template, if the assistant has one. Hydrating it is
            // what stops an edit from overwriting the copy with the base id on save.
            const loadedWorkflowId = (def.data as any)?.workflowTemplateId as string | undefined;
            setAstWorkflowTemplateId(loadedWorkflowId);
            setLoadedWorkflowTemplateId(loadedWorkflowId);
            setCurrentWorkflowTemplate(null);
        }
        const workflowName = (def.data as any)?.workflowTemplateName as string | undefined;
        if (workflowTemplate && workflowName) setWorkflowTemplateName(workflowName);

        // Advanced
        const opsVersion = (def.data as any)?.opsLanguageVersion as string | undefined;
        if (opsVersion) setOpsLanguageVersion(opsVersion);
        if (isEditMode && (def.data as any)?.availableOnRequest) setAvailableOnRequest(true);

        // Option flags — merge over defaults
        const dsOpts = (def.data as any)?.dataSourceOptions;
        if (dsOpts) setDataSourceOptions((prev) => ({ ...prev, ...dsOpts }));
        const msgOpts = (def.data as any)?.messageOptions;
        if (msgOpts) setMessageOptions((prev) => ({ ...prev, ...msgOpts }));
        const featOpts = (def.data as any)?.featureOptions;
        if (featOpts) setFeatureOptions((prev) => ({ ...prev, ...featOpts }));
        const apiOpts = (def.data as any)?.apiOptions;
        if (apiOpts) setApiOptions((prev) => ({ ...prev, ...apiOpts }));

        // Section A — access type sub-config. Source ownership is never copied.
        if (isEditMode && editingAssistant?.groupId) {
            setSelectedGroupId(editingAssistant.groupId);
        }
        const astPath = isEditMode ? (def.astPath ?? ((def.data as any)?.astPath as string | undefined)) : undefined;
        if (astPath) {
            // An internal restricted key can be reused as-is; a published name must not become a hidden key.
            if (GENERATED_PATH_PATTERN.test(astPath)) generatedRestrictedPath.current = astPath.toLowerCase();
            const kind = deriveAccessKind({
                groupId: editingAssistant?.groupId ?? undefined,
                astPath,
                accessKind: (def.data as any)?.[ACCESS_KIND_KEY],
            });
            const applyPathData = (astPathData?: { isPublic?: boolean; accessTo?: { users?: string[] } }) => {
                const accessToUsers = astPathData?.accessTo?.users;
                if (Array.isArray(accessToUsers)) {
                    setEmailList(accessToUsers);
                    alreadyAllowedEmails.current = accessToUsers;
                }
                const published = isPublishedLink(kind, astPath);
                setPublishEnabled(published);
                setLinkRestricted(published && isRestrictedLink(kind, astPathData as AstPathData | undefined));
                if (published) {
                    setSlug(astPath);
                    // Existing path is already registered — skip re-checking.
                    setSlugAvailable(true);
                    setSlugCheckMessage('Current path');
                }
            };
            const storedPathData = (def.data as any)?.astPathData;
            if (storedPathData) {
                applyPathData(storedPathData);
            } else {
                // Assistants saved before astPathData was stored on the definition: the path registry
                // is the source of truth. Without it a restricted assistant would open as "public".
                lookupAssistant(astPath)
                    .then((res) => applyPathData(res.success ? { isPublic: res.public, accessTo: res.data?.accessTo } : undefined))
                    .catch(() => applyPathData(undefined));
            }
        }

        // Email events
        const emailEvents = (def.data as any)?.emailEvents;
        if (isEditMode && emailEvents?.tag) {
            setEnableEmailEvents(true);
            setEmailEventTag(emailEvents.tag);
            setEmailEventTemplate(emailEvents.template);
            setIsEmailTagAvailable(true); // assume existing tag is still valid
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []); // run once on mount — source assistant is stable for this modal instance

    // ── Saved drive refresh schedule ──────────────────────────────────────
    // The schedule lives in a scheduled task (its cron expression), not on the assistant, so it is read
    // back from there. Until it has loaded, saving leaves that task alone rather than deleting it.
    useEffect(() => {
        const savedTaskId = isEditMode
            ? ((sourceAssistant?.data?.assistant?.definition as AssistantDefinition | undefined)?.data as any)?.scheduledTaskIds?.driveFiles as string | undefined
            : undefined;
        if (!savedTaskId) {
            loadedDriveSchedule.current = withDriveDefaults(DEFAULT_DRIVE_SCHEDULE);
            setDriveSchedule(loadedDriveSchedule.current);
            return;
        }
        let current = true;
        getScheduledTask(savedTaskId)
            .then((result) => {
                if (!current) return;
                const task = result?.success ? result.data?.task : undefined;
                if (!task) { setDriveScheduleLoadFailed(true); return; }
                loadedDriveSchedule.current = withDriveDefaults(
                    task.cronExpression && task.active
                        ? cronToDriveRescanSchedule(task.cronExpression)
                        : { enabled: false, frequency: 'none' },
                );
                setDriveSchedule(loadedDriveSchedule.current);
            })
            .catch(() => { if (current) setDriveScheduleLoadFailed(true); });
        return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // ── Lazy load APIs and agent tools ────────────────────────────────────
    const refreshAvailableApis = useCallback(async () => {
        const requestId = ++apiRequestSeq.current;
        setAvailableApis(null);
        try {
            const ops = await getOpsForUser();
            if (requestId !== apiRequestSeq.current) return;
            if (!ops.success) {
                setAvailableApis([]);
                return;
            }

            const filteredOps = await filterSupportedIntegrationOps(ops.data);
            if (requestId === apiRequestSeq.current) setAvailableApis(filteredOps ?? []);
        } catch (error) {
            console.error('Error loading assistant tools:', error);
            if (requestId === apiRequestSeq.current) setAvailableApis([]);
        }
    }, []);

    // Only the Tools & APIs panel reads these two lists, and its card is collapsed unless
    // the user opens it or something is already configured. Fetch on first need instead
    // of on every modal open.
    const [toolsCardActive, setToolsCardActive] = useState(false);
    const activateToolsCard = useCallback(() => setToolsCardActive(true), []);
    useEffect(() => {
        if (!toolsCardActive) return;
        if (featureFlags.integrations && availableApis === null) {
            void refreshAvailableApis();
        }
        if (featureFlags.agentTools && availableAgentTools === null) {
            getAgentTools().then((tools) => {
                setAvailableAgentTools(tools.success ? tools.data : {});
            });
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [toolsCardActive]);

    // ── Group access calc ──────────────────────────────────────────────────
    const adminGroups: Group[] = groups.filter((g: Group) => {
        if (!userIdentifier) return false;
        const access = g.members?.[userIdentifier];
        return access === GroupAccessType.ADMIN || access === GroupAccessType.WRITE;
    });
    // Any signed-in user may create a new team; existing groups remain role-gated.
    const hasGroupAccess = Boolean(userIdentifier);

    // ── Access radio card refs (roving tabindex keyboard nav) ─────────────
    // cardRefs[i] corresponds to visibleCards[i] — built at render time
    const cardRefs = useRef<(HTMLDivElement | null)[]>([]);

    // ── Slug validation on change ─────────────────────────────────────────
    const handleSlugChange = (raw: string) => {
        const clean = cleanSlug(raw);
        // Immediately invalidate in-flight checks so they cannot validate this new value.
        slugCheckRequestSeq.current += 1;
        setSlug(clean);
        setSlugError(validateSlug(clean));
        setIsCheckingSlug(false);
        setSlugAvailable(null);
        setSlugCheckMessage('');
    };

    // ── Slug validation (profanity + uniqueness) ───────────────────────────
    const checkSlugAvailability = useCallback(async (slugToCheck: string, requestId: number) => {
        const isCurrentRequest = () => requestId === slugCheckRequestSeq.current;
        if (!slugToCheck || validateSlug(slugToCheck)) return;

        const systemErr = checkSlugSystemTerms(slugToCheck);
        if (systemErr) {
            if (isCurrentRequest()) {
                setSlugError(systemErr);
                setSlugAvailable(false);
                setSlugCheckMessage('');
                setIsCheckingSlug(false);
            }
            return;
        }

        setIsCheckingSlug(true);
        setSlugAvailable(null);
        setSlugCheckMessage('');

        // Profanity / appropriateness check — matches AssistantPathEditor logic:
        // Try the LLM check first, then fall back to the local bad-words filter.
        const checkPathIsAppropriate = async (path: string): Promise<boolean> => {
            if (chatEndpoint) {
                try {
                    const prompt = 'Analyze if the provided url path contains any inappropriate words, phrases, or characters. The standard of appropriateness is the same as the content of a PG-13 movie. Your response should be only YES or NO in all caps.';
                    const messages = [newMessage({
                        role: 'user',
                        content: `Is the following path appropriate for a public assistant path: ${path} \n Respond with either YES or NO in all caps`,
                        type: MessageType.PROMPT,
                    })];
                    const response = await promptForData(
                        chatEndpoint,
                        messages,
                        getDefaultModel(DefaultModels.CHEAPEST),
                        prompt,
                        defaultAccount,
                        statsService,
                        20,
                    );
                    if (response) return response.includes('YES') || !response.includes('NO');
                } catch {
                    // Fall through to bad-words.
                }
            }
            try {
                const filter = new Filter();
                return !filter.isProfane(path);
            } catch {
                return true;
            }
        };

        try {
            const isAppropriate = await checkPathIsAppropriate(slugToCheck);
            if (!isCurrentRequest()) return;
            if (!isAppropriate) {
                setSlugError('Path contains inappropriate content. Please choose a different path.');
                setSlugAvailable(false);
                return;
            }

            const result = await lookupAssistant(slugToCheck);
            if (!isCurrentRequest()) return;
            if (result.success) {
                // Path is already registered — allow it only for this assistant (edit mode).
                const existingDef = editingAssistant?.data?.assistant?.definition as AssistantDefinition | undefined;
                const existingAssistantId = existingDef?.assistantId;
                if (existingAssistantId && result.assistantId === existingAssistantId) {
                    setSlugAvailable(true);
                    setSlugCheckMessage('Current path');
                } else {
                    setSlugError('Path is already in use by another assistant');
                    setSlugAvailable(false);
                }
            } else if (result.inUse) {
                // Registered to someone else (e.g. a restricted link we aren't allowed to open).
                setSlugError('Path is already in use by another assistant');
                setSlugAvailable(false);
            } else {
                setSlugAvailable(true);
                setSlugCheckMessage('Available');
            }
        } catch {
            if (isCurrentRequest()) setSlugCheckMessage('Could not verify — check your connection');
        } finally {
            if (isCurrentRequest()) setIsCheckingSlug(false);
        }
    }, [chatEndpoint, defaultAccount, editingAssistant, getDefaultModel, statsService]);

    // Debounce public path checks; cleanup cancels the timer and supersedes in-flight work.
    useEffect(() => {
        if (!pathInputActive) {
            slugCheckRequestSeq.current += 1;
            setIsCheckingSlug(false);
            return;
        }
        if (!slug || slugError || slugAvailable === true) return;

        const timer = window.setTimeout(() => {
            const requestId = ++slugCheckRequestSeq.current;
            void checkSlugAvailability(slug, requestId);
        }, SLUG_CHECK_DEBOUNCE_MS);

        return () => {
            window.clearTimeout(timer);
            slugCheckRequestSeq.current += 1;
        };
    }, [slug, slugError, slugAvailable, pathInputActive, checkSlugAvailability]);

    // ── Attachment download handler ───────────────────────────────────────
    /**
     * Called when the user clicks a ready data-source card in the editor.
     * Website sources open directly; S3 files get a presigned download URL
     * and open in a new tab.
     */
    const handleDataSourceDownload = async (ds: AttachedDocument) => {
        if (dataSourceStatus(ds) !== 'ready') return;

        // Website-type sources: open the URL directly (no async work needed)
        if ((ds.type ?? '').startsWith('website/')) {
            const url = ds.id.startsWith('http') ? ds.id : `https://${ds.id}`;
            window.open(url, '_blank', 'noopener,noreferrer');
            return;
        }

        // S3 files: show spinner on the card while fetching the presigned URL
        setDownloadingId(ds.id);
        const key = (ds as any).key || ds.id.replace(/^s3:\/\//, '');
        if (!key) {
            setDownloadingId(null);
            return;
        }
        try {
            // A copy of a group assistant still points at group-scoped files until it is saved.
            // The file's own group id (set on files taken from a group assistant); a file uploaded in this
            // editor belongs to the user — or to the group when editing a group assistant.
            const groupId = (ds as any).groupId ?? editingAssistant?.groupId ?? undefined;
            const result = await getFileDownloadUrl(key, groupId);
            if (result.success && result.downloadUrl) {
                window.open(result.downloadUrl, '_blank', 'noopener,noreferrer');
            }
        } catch (err) {
            console.error('Failed to get download URL for data source:', err);
        } finally {
            setDownloadingId(null);
        }
    };

    // ── Data source handlers ──────────────────────────────────────────────
    // These must produce NEW state objects: the card for a file has to appear
    // the instant it is selected (before the server knows about it), and its
    // progress ring has to tick — neither happens if we mutate in place.
    const onAttach = (doc: AttachedDocument) => {
        setDataSources((prev) => [...prev, doc as any]);
    };
    const onSetMetadata = (doc: AttachedDocument, metadata: any) => {
        setDataSources((prev) =>
            prev.map((x) => (x.id === doc.id ? { ...x, metadata } : x))
        );
    };
    const onSetKey = (doc: AttachedDocument, key: string) => {
        setDataSources((prev) =>
            prev.map((x) => (x.id === doc.id ? { ...x, key } : x))
        );
    };
    const onUploadProgress = (doc: AttachedDocument, progress: number) => {
        setDocumentState((prev) => ({ ...prev, [doc.id]: progress }));
        // Any forward progress clears a previously flagged stall.
        setDataSourceErrors((prev) => {
            if (!(doc.id in prev)) return prev;
            const next = { ...prev };
            delete next[doc.id];
            return next;
        });
    };
    /**
     * AttachFile hands back a cancel closure (typed as AbortController, actually
     * a function) so an in-flight upload can be aborted from the card's ×.
     */
    const onSetAbortController = (doc: AttachedDocument, abort: any) => {
        abortUploadRef.current[doc.id] =
            typeof abort === 'function' ? abort : () => abort?.abort?.();
    };

    /**
     * Files dropped onto the Data Sources section. Runs the same validation,
     * ZIP expansion and upload pipeline as the paperclip button — only the
     * gesture differs, so a dropped file and a picked file are indistinguishable
     * once attached.
     */
    const handleDroppedFiles = (files: File[]) => {
        if (!featureFlags.uploadDocuments) return;
        processDragDropFiles(files, {
            disallowedExtensions: COMMON_DISALLOWED_FILE_EXTENSIONS,
            onAttach,
            onUploadProgress,
            onSetKey,
            onSetMetadata,
            onSetAbortController,
            statsService,
            featureFlags,
            uploadDocuments: featureFlags.uploadDocuments,
            // Assistant knowledge-base files are RAG'd, same as the AttachFile picker.
            disableRag: false,
            // Group assistants own their files; a regular assistant's belong to the user.
            groupId: editingAssistant?.groupId ?? undefined,
            props: {},
        });
    };

    /**
     * Library picks are already uploaded, so they land complete (progress 100).
     * Shape matches what the save step expects: raw S3 key in `id`, no `key`.
     */
    const addLibraryFiles = (picked: PickedLibraryFile[]) => {
        const fresh = picked.filter((file) => !dataSources.some((ds) => ds.id === file.id));
        if (fresh.length === 0) return;
        fresh.forEach((file) => { newLibraryFiles.current[file.id] = { name: file.name, type: file.type }; });
        setDataSources((prev) => [
            ...prev,
            ...fresh.map((file) => ({
                id: file.id,
                name: file.name,
                raw: null,
                type: file.type,
                data: '',
                metadata: file.metadata,
            })) as AttachedDocument[],
        ]);
        setDocumentState((prev) => {
            const next = { ...prev };
            fresh.forEach((file) => { next[file.id] = 100; });
            return next;
        });
    };

    // ── Data source card helpers ──────────────────────────────────────────
    /** Uploading → 0–94, Processing → 95 (server extract), Ready → 100. */
    const dataSourceStatus = (ds: AttachedDocument): DataSourceCardStatus => {
        if (dataSourceErrors[ds.id]) return 'error';
        const progress = documentState[ds.id];
        if (progress === 100) return 'ready';
        if (typeof progress === 'number' && progress >= 95) return 'processing';
        return 'uploading';
    };

    /**
     * True while any attached source is still uploading or being processed.
     * Keyed off dataSources rather than documentState so a file selected a
     * moment ago (no progress entry yet) also blocks save. Sources flagged as
     * failed are excluded — they never reach 100 and would wedge the modal.
     */
    const hasPendingUploads = () =>
        dataSources.some(
            (ds) => (documentState[ds.id] ?? 0) < 100 && !dataSourceErrors[ds.id]
        );

    /**
     * Remove sources from the editor. Takes a list so removing a whole sitemap does its
     * `websiteUrls` bookkeeping once: a removed sitemap page is recorded as excluded (or a
     * rescan would bring it back), and a sitemap left with no pages is dropped.
     */
    const removeDataSources = (removed: AttachedDocument[]) => {
        if (removed.length === 0) return;
        const ids = new Set(removed.map((ds) => ds.id));
        removed.forEach((ds) => {
            abortUploadRef.current[ds.id]?.();
            delete abortUploadRef.current[ds.id];
        });
        const remaining = dataSources.filter((ds) => !ids.has(ds.id));
        // Only when editing: a copy's sources still point at the ORIGINAL assistant's files, which
        // must survive. (A page that was never saved has no file, so scrapedFileKey is null for it.)
        if (isEditMode) {
            removed.forEach((ds) => {
                const key = scrapedFileKey(ds);
                if (key) queuedScrapedDeletes.current.push(key);
            });
        }
        setDataSources((prev) => prev.filter((x) => !ids.has(x.id)));
        setDocumentState((prev) => {
            const next = { ...prev };
            ids.forEach((id) => { delete next[id]; });
            return next;
        });
        setDataSourceErrors((prev) => {
            const next = { ...prev };
            ids.forEach((id) => { delete next[id]; });
            return next;
        });
        if (removed.some(isWebsiteDs)) {
            setWebsiteUrls((prev: any[]) => websiteUrlsAfterRemoval(prev, removed, remaining));
        }
    };

    const removeDataSource = (ds: AttachedDocument) => removeDataSources([ds]);

    /**
     * The sitemap include/exclude manager was saved: drop the pages switched off, add the ones
     * switched on (they are scraped by the save, like any newly added website), and record the
     * rules on the sitemap's entry so a rescan honours them.
     */
    const handleSitemapEdit = (sitemapUrl: string, edit: SitemapEditResult) => {
        setDataSources((prev) => applySitemapEdit(prev, sitemapUrl, edit, editingAssistant?.groupId ?? undefined));
        setDocumentState((prev) => {
            const next = { ...prev };
            edit.urlsToRemove.forEach((url) => { delete next[url]; });
            // A page added here has no upload to wait for; without this the save is blocked on it.
            edit.urlsToAdd.forEach((url) => { next[url] = 100; });
            return next;
        });
        setWebsiteUrls((prev) => withSitemapExclusions(prev, sitemapUrl, edit.exclusions));
    };

    /** Drop the failed source and reopen the file picker so it can be re-added. */
    const retryDataSource = (ds: AttachedDocument) => {
        removeDataSource(ds);
        // The hidden <input> only exists while the upload panel is open, so open
        // it first and click once React has committed that render.
        setActiveDataSourceMethod('upload');
        const clickWhenMounted = (attempt = 0) => {
            const input = document.querySelector('#' + ATTACH_FILE_INPUT_ID) as HTMLInputElement | null;
            if (input) input.click();
            else if (attempt < 10) setTimeout(() => clickWhenMounted(attempt + 1), 30);
        };
        requestAnimationFrame(() => clickWhenMounted());
    };

    /**
     * Stall watchdog. The upload pipeline reports failures with an alert() and no
     * callback, so a broken upload otherwise leaves a card spinning forever.
     * Every progress update re-runs this effect and restarts the timers, making
     * this a "no forward progress for UPLOAD_STALL_MS" check.
     */
    useEffect(() => {
        const pending = dataSources.filter(
            (ds) => (documentState[ds.id] ?? 0) < 100 && !dataSourceErrors[ds.id]
        );
        if (pending.length === 0) return;

        const timers = pending.map((ds) =>
            setTimeout(() => {
                setDataSourceErrors((prev) => ({
                    ...prev,
                    [ds.id]: 'Upload didn’t finish',
                }));
            }, UPLOAD_STALL_MS)
        );
        return () => timers.forEach(clearTimeout);
    }, [dataSources, documentState, dataSourceErrors]);

    // ── Save-enabled logic ─────────────────────────────────────────────────
    const canSave = (): boolean => {
        if (!name.trim()) return false;
        if (accessType === 'collaborative' && !userIdentifier) return false;
        if (isGroupEdit && hasPendingGroupTypeUploads(groupSettings)) return false;
        // Group settings are seeded from the group; saving without it would wipe them (group types, question).
        if (isGroupEdit && !editGroup) return false;
        // 'I manage it' needs someone to share with, or a published link — otherwise it is just 'Just for me'.
        if (accessType === 'managed') {
            if (!featureFlags.assistantPathPublishing) return false;
            if (emailList.length === 0 && !(publishEnabled && !linkRestricted)) return false;
        }
        // A published link must be a checked, available path.
        if (publishEnabled && featureFlags.assistantPathPublishing) {
            if (!slug.trim() || !!validateSlug(slug) || isCheckingSlug || slugAvailable !== true) return false;
        }
        // Editing keeps the assistant's existing group, so there is no group to choose.
        if (accessType === 'collaborative' && !isGroupEdit) {
            if (teamMode === 'existing') {
                if (adminGroups.length === 0) return false;
                if (!adminGroups.some((group) => group.id === selectedGroupId)) return false;
            } else {
                if (!newTeamName.trim()) return false;
            }
        }
        // Prevent save while files are uploading
        if (hasPendingUploads() || iconUploading) return false;
        return true;
    };

    // ── Resolve groupId (may require creating a new team) ─────────────────
    const resolveGroupId = async (): Promise<string | null> => {
        if (accessType !== 'collaborative') return null;

        if (teamMode === 'existing') {
            if (adminGroups.length === 1) return adminGroups[0].id;
            const selectedGroup = adminGroups.find((group) => group.id === selectedGroupId);
            if (!selectedGroup) throw new Error('Choose a group you have permission to manage.');
            return selectedGroup.id;
        }

        if (!userIdentifier) throw new Error('Sign in before creating a group.');

        // One request checks the name and creates the group with its creator (Admin) and
        // members already in it.
        const outcome = await createGroupWithMembers({
            name: newTeamName,
            creator: userIdentifier,
            otherMembers: collectOtherMembers(selectedMemberEmails, userIdentifier, amplifyUsers, newMemberAccessMap),
            existingGroups: adminGroups,
        });
        if (!outcome.ok) throw new Error(outcome.message);

        const createdGroup = outcome.group;
        createdGroupRef.current = createdGroup;
        homeDispatch({
            field: 'groups',
            value: groups.some((group: Group) => group.id === createdGroup.id)
                ? groups.map((group: Group) => group.id === createdGroup.id ? createdGroup : group)
                : [...groups, createdGroup],
        });
        // The group exists from here on. If a later save step fails, the dialog now shows it as
        // the selected existing group, so saving again uses it instead of creating a second one.
        setTeamMode('existing');
        setSelectedGroupId(createdGroup.id);

        return createdGroup.id;
    };

    // ── Main save handler ─────────────────────────────────────────────────
    const handleSave = async () => {
        if (!name.trim()) {
            setNameError('Name is required');
            return;
        }
        setNameError('');
        setSaveError('');

        // Check uploads
        if (hasPendingUploads() || (isGroupEdit && hasPendingGroupTypeUploads(groupSettings))) {
            setSaveError('Please wait for all data sources to finish uploading.');
            return;
        }

        setIsSaving(true);
        setLoadingMessage(isEditMode ? 'Saving assistant…' : 'Creating assistant…');

        try {
            // 1. Resolve groupId
            // In edit mode: reuse the existing groupId (don't create a new team).
            // In create mode: may create a new team first.
            let groupId: string | null = null;
            if (isEditMode) {
                groupId = editingAssistant!.groupId ?? null;
            } else {
                try {
                    groupId = await resolveGroupId();
                } catch (err: any) {
                    setSaveError(err.message || 'Failed to create team. Please try again.');
                    setIsSaving(false);
                    setLoadingMessage('');
                    return;
                }
            }

            // 2. Process tags
            const tagList = tags.split(',').map((t) => t.trim()).filter(Boolean);
            const conversationTagList = conversationTags.split(',').map((t) => t.trim()).filter(Boolean);

            // 3. Process dataSources (S3 key formatting mirrors AssistantModal.handleUpdateAssistant)
            const processedDataSources = dataSources.map((ds: AttachedDocument) => {
                if (isWebsiteDs(ds) && !ds.key) return ds; // needs scraping
                if (groupId) {
                    if (!ds.key) (ds as any).key = ds.id;
                    if (!(ds as any).groupId) (ds as any).groupId = groupId;
                    return { ...ds, id: 's3://' + (ds as any).key };
                }
                // A copy of a group assistant carries the old group's id on each file; a regular
                // assistant isn't scoped to any group, so don't persist it.
                const { groupId: _staleGroupId, ...regularDs } = ds as any;
                if (regularDs.key || (ds.id && ds.id.indexOf('://') > 0)) return regularDs;
                return { ...regularDs, id: 's3://' + ds.id };
            });

            // 4. Build the AssistantDefinition
            // In edit mode, carry forward the existing id/assistantId so the
            // backend treats the createAssistant call as an update.
            const existingDef = isEditMode
                ? (editingAssistant!.data?.assistant?.definition as AssistantDefinition | undefined)
                : undefined;

            // The published link (or, for 'I manage it' without one, the internal key its people open it by):
            // kept, changed or taken down according to the "Publish at a link" setting. Without the
            // publishing feature the setting is hidden, so the stored link stands.
            const linkFeature = !!featureFlags.assistantPathPublishing;
            const pathPlan = planAssistantPath({
                kind: accessType,
                publish: linkFeature ? publishEnabled : publishedNow,
                linkRestricted: linkFeature ? linkRestricted : isRestrictedLink(accessType, storedAstPathData),
                slug: linkFeature ? slug : (storedAstPath ?? ''),
                emails: emailList,
                generatedPath: generatedRestrictedPath.current,
                existingPath: storedAstPath,
                existingAstPathData: storedAstPathData,
            });

            const storedOperations = buildStoredOperations(selectedApis || [], apiInfo);

            // Workflow template: store the assistant's own configured copy, not the base template
            // (see assistant/workflowTemplateSave). `workflowTemplateIdToSave` stays undefined when
            // no template is selected.
            let workflowTemplateIdToSave: string | undefined;
            if (baseWorkflowTemplateId) {
                const decision = decideWorkflowTemplateSave({
                    baseWorkflowTemplateId,
                    astWorkflowTemplateId,
                    savedWorkflowTemplateId: loadedWorkflowTemplateId,
                    currentWorkflowTemplate,
                });
                if (decision.kind === 'blocked') {
                    setSaveError(decision.message);
                    setIsSaving(false);
                    setLoadingMessage('');
                    return;
                }
                if (decision.kind === 'register') {
                    setLoadingMessage('Registering workflow template…');
                    const registered = await registerAstWorkflowTemplate(
                        decision.workflow.template as any,
                        decision.workflow.name,
                        decision.workflow.description,
                    );
                    if (!(registered?.success && registered.data?.templateId)) {
                        setSaveError('Unable to register the workflow template. Please try again.');
                        setIsSaving(false);
                        setLoadingMessage('');
                        return;
                    }
                    workflowTemplateIdToSave = registered.data.templateId;
                    setLoadingMessage(isEditMode ? 'Saving assistant…' : 'Creating assistant…');
                } else {
                    workflowTemplateIdToSave = decision.workflowTemplateId;
                }
            }

            const def: AssistantDefinition = {
                name: name.trim(),
                description: description.trim(),
                instructions: instructions.trim(),
                disclaimer: disclaimer.trim(),
                tools: selectedApis || [],
                tags: tagList,
                dataSources: processedDataSources as any,
                version: isEditMode ? (existingDef?.version ?? 1) : 1,
                fileKeys: isEditMode ? (existingDef?.fileKeys ?? []) : [],
                provider: AssistantProviderID.AMPLIFY,
                // Carry forward existing IDs in edit mode
                ...(isEditMode && existingDef?.id ? { id: existingDef.id } : {}),
                ...(isEditMode && existingDef?.assistantId ? { assistantId: existingDef.assistantId } : {}),
                data: {
                    // The editor rebuilds `data`, so keys it doesn't edit (icon, scheduled tasks,
                    // thinking level) must be carried forward or an edit deletes them.
                    ...preserveUnmanagedData(existingDef?.data as Record<string, any> | undefined, { isGroup: isGroupEdit }),
                    access: { read: true, write: true },
                    ...(copyProvenance ? { sharedAssistant: copyProvenance } : {}),
                    tags: tagList,
                    conversationTags: conversationTagList,
                    websiteUrls,
                    ...(integrationDataSources ? { integrationDriveData: integrationDataSources } : {}),
                    ...(selectedSkills.length > 0 ? { skills: selectedSkills, skillSelectionMode } : {}),
                    ...(builtInAgentTools.length > 0 ? { builtInOperations: builtInAgentTools } : {}),
                    // Chat reads tools from data.operations, never from definition.tools (see
                    // buildStoredOperations), so the selected integration ops must be mirrored here.
                    ...(storedOperations.length > 0 ? { operations: storedOperations } : {}),
                    // Workflow template — forces v4 ops language; overrides opsLanguageVersion
                    ...(baseWorkflowTemplateId ? {
                        baseWorkflowTemplateId,
                        workflowTemplateId: workflowTemplateIdToSave ?? baseWorkflowTemplateId,
                        ...(workflowTemplateName ? { workflowTemplateName } : {}),
                        opsLanguageVersion: 'v4',
                    } : { opsLanguageVersion }),
                    availableOnRequest,
                    dataSourceOptions,
                    messageOptions,
                    ...(Object.keys(featureOptions).length > 0 ? { featureOptions } : {}),
                    ...(Object.keys(apiOptions).length > 0 ? { apiOptions } : {}),
                    // Enforce model if the toggle is on
                    ...(enforceModel && enforcedModelId ? { model: enforcedModelId } : {}),
                    // Reasoning level enforced alongside the model — dropped whenever the model isn't enforced.
                    ...buildThinkingFields({
                        enforceModel: !!(enforceModel && enforcedModelId),
                        effort: effortLevel,
                        existing: existingDef?.data as Record<string, any> | undefined,
                    }),
                    // groupId for team assistants
                    ...(groupId ? { groupId } : {}),
                    ...(isGroupEdit && groupId
                        ? buildGroupData(groupSettings, groupContext, groupId, existingDef?.data as Record<string, any> | undefined)
                        : {}),
                    ...pathPlan.data,
                    // A path alone reads back as 'I manage it'; this keeps a published 'Just for me' one private.
                    ...(accessType === 'private' && pathPlan.hasPath ? { [ACCESS_KIND_KEY]: 'private' } : {}),
                } as any,
                // The restricted path is an internal lookup key; only public access exposes a user-chosen URL.
                ...(pathPlan.data.astPath ? { astPath: pathPlan.data.astPath } : {}),
            };

            // 4b. Icon. `data` is rebuilt above, so the icon is written explicitly — and absent once removed.
            const storedIcon = astIcon ? toStoredIcon(astIcon, groupId ?? undefined) : undefined;
            def.data = withAstIcon(def.data as Record<string, any>, storedIcon) as any;

            // 4b2. Email event setup is stored on the assistant (the editor reads it back from here), so it goes
            // out with the first save; registering the address itself needs the id and happens in 6a.
            const emailEventsOn = enableEmailEvents && !!featureFlags.assistantEmailEvents && accessType !== 'collaborative';
            const emailTag = (emailEventTag && emailEventTag.trim()) || safeEmailEventTag(name.trim());
            const emailTemplate = {
                userPrompt: emailEventTemplate?.userPrompt || '',
                systemPrompt: emailEventTemplate?.systemPrompt || '',
            };
            if (emailEventsOn) def.data = { ...(def.data as Record<string, any>), emailEvents: { tag: emailTag, template: emailTemplate } } as any;

            // 4c. Refresh schedules for website / drive sources. They are scheduled tasks that name the
            // assistant by id, so an edit (id known) writes them now and they ride on the save below; a
            // new assistant gets its id from that save, so its tasks are made right after (see 5b).
            const schedulesEnabled = !!featureFlags.scheduledTasks;
            const schedulesBeforeSave = schedulesEnabled && isEditMode && !!existingDef?.assistantId;
            let scheduleFailures: string[] = [];
            let linkFailed = false;
            const hasDriveFiles = totalSelectionCount(asDriveSelection(integrationDataSources)) > 0;
            const driveAllowed = accessType !== 'collaborative' && !groupId;
            // Schedule work (and its loader) happens only when a refresh is wanted or a task already exists, and
            // the loader only when the schedule was attached, removed or changed — not on every save.
            const wantedSchedules = rescanSignature({ websiteUrls, driveSchedule, hasDriveFiles, driveAllowed });
            const savedSchedules = isEditMode
                ? rescanSignature({
                    websiteUrls: (existingDef?.data as any)?.websiteUrls ?? [],
                    driveSchedule: loadedDriveSchedule.current,
                    hasDriveFiles: totalSelectionCount(asDriveSelection((existingDef?.data as any)?.integrationDriveData)) > 0,
                    driveAllowed,
                })
                : { websites: '', driveFiles: '' };
            const scheduleWork = hasRescanWork(wantedSchedules, (def.data as any)?.scheduledTaskIds as RescanTaskIds | undefined);
            const scheduleChanged = rescanSignatureChanged(savedSchedules, wantedSchedules);
            const syncSchedules =(assistantIdForTasks: string) =>
                syncRescanTasks(
                    {
                        existing: (def.data as any)?.scheduledTaskIds as RescanTaskIds | undefined,
                        dataSources,
                        websiteUrls,
                        driveSchedule,
                        hasDriveFiles,
                        driveAllowed,
                        assistantInfo: { name: def.name, assistantId: assistantIdForTasks },
                    },
                    { manageTask: manageScheduledTasks, websiteCron: determineWebsiteScanCron, driveCron: determineDriveScanCron },
                );
            if (schedulesBeforeSave && scheduleWork) {
                if (scheduleChanged) setLoadingMessage('Updating refresh schedules…');
                const synced = await syncSchedules(existingDef!.assistantId!);
                scheduleFailures = synced.failed;
                def.data = withScheduledTaskIds(def.data as Record<string, any>, synced.ids) as any;
            }

            // 5. Call the create service.
            // Group assistants are owned by the group, not the user: they are written through the
            // groups API (as the admin interface does), never plain createAssistant — which would
            // produce a user-owned assistant that only looks like a group one until the next reload.
            let id: string | null | undefined;
            let assistantId: string;
            let provider: any;
            let data_sources: any;
            let serverAstData: any;
            if (groupId) {
                const updateAstData = {
                    group_id: groupId,
                    update_type: isEditMode ? GroupUpdateType.UPDATE : GroupUpdateType.ADD,
                    assistants: [def],
                };
                statsService.updateGroupAssistantsEvent?.(updateAstData);
                const groupResult = await updateGroupAssistants(updateAstData);
                const saved = groupResult?.success ? groupResult.assistantData?.[0] : undefined;
                id = saved?.id ?? null;
                assistantId = saved?.assistantId ?? '';
                provider = saved?.provider ?? AssistantProviderID.AMPLIFY;
                data_sources = def.dataSources;
            } else {
                const created = await createAssistant(def);
                id = created.id;
                assistantId = created.assistantId as string;
                provider = created.provider;
                data_sources = (created as any).data_sources;
                serverAstData = (created as any).ast_data;
            }

            // Library files may never have been embedded: have the server check them now that they are saved on the
            // assistant (it starts only the ones with no embeddings, whatever their id namespace). Only the ones still
            // attached; the saved ids are matched by name and type. Never blocks the save.
            if (id && !groupId) {
                const attachedNow = new Set(dataSources.map((ds) => ds.id));
                const pending = Object.entries(newLibraryFiles.current).filter(([fileId]) => attachedNow.has(fileId)).map(([, file]) => file);
                const ids = ((data_sources ?? []) as AttachedDocument[])
                    .filter((ds) => pending.some((file) => file.name === ds.name && file.type === ds.type))
                    .map((ds) => ds.id);
                if (ids.length > 0) {
                    startMissingEmbeddings(Array.from(new Set(ids))).catch((e) => console.error('Could not start library file embeddings:', e));
                }
            }
            if (id) newLibraryFiles.current = {};

            if (!id) {
                setSaveError('Unable to save the assistant at this time. Please try again.');
                setIsSaving(false);
                setLoadingMessage('');
                return;
            }

            statsService.trackEvent('Assistant Saved', {
                'Is Edit': !!editingAssistant,
                'Access Type': accessType,
                'Is Team Assistant': !!groupId,
            });

            def.id = id;
            def.provider = provider;
            def.assistantId = assistantId;
            if (data_sources) def.dataSources = data_sources;

            // Icon files the user replaced or removed are only safe to delete now that the save went through.
            const staleIconKeys = iconKeysToDelete(queuedIconDeletes.current, storedIcon?.key);
            queuedIconDeletes.current = [];
            if (staleIconKeys.length > 0) {
                void Promise.allSettled(staleIconKeys.map((key) => deleteFile(key)));
            }

            // Scraped pages the user removed are orphans now that the save went through. Skip any file the
            // saved assistant still uses; a failed delete only leaves an orphan, so it never blocks the save.
            const staleScrapedKeys = scrapedFilesToDelete(queuedScrapedDeletes.current, (def.dataSources ?? []) as AttachedDocument[]);
            queuedScrapedDeletes.current = [];
            if (staleScrapedKeys.length > 0) {
                void Promise.allSettled(staleScrapedKeys.map((key) => deleteFile(key)));
            }

            // 5b. A new assistant's refresh tasks, now that it has an id. Their ids belong on the
            // assistant, so it is saved once more — only when there is something to record.
            if (schedulesEnabled && !schedulesBeforeSave && assistantId && scheduleWork) {
                if (scheduleChanged) setLoadingMessage('Setting up refresh schedules…');
                const synced = await syncSchedules(assistantId);
                scheduleFailures = synced.failed;
                if (!sameTaskIds(synced.ids, (def.data as any)?.scheduledTaskIds)) {
                    // Keep what the server just recorded (scan times, drive pointers) instead of overwriting it.
                    const refreshed: Record<string, any> = { ...(def.data as Record<string, any>) };
                    if (serverAstData?.websiteUrls) refreshed.websiteUrls = serverAstData.websiteUrls;
                    if (serverAstData?.integrationDriveData) refreshed.integrationDriveData = serverAstData.integrationDriveData;
                    def.data = withScheduledTaskIds(refreshed, synced.ids) as any;
                    try {
                        if (groupId) {
                            const again = await updateGroupAssistants({ group_id: groupId, update_type: GroupUpdateType.UPDATE, assistants: [def] });
                            if (!again?.success) throw new Error('group update failed');
                        } else {
                            const again = await createAssistant(def);
                            if (!again.id) throw new Error('assistant update failed');
                        }
                    } catch (scheduleSaveErr) {
                        // The tasks would be orphans nobody can find to edit, so take them back.
                        console.error('Error recording refresh schedules on the assistant:', scheduleSaveErr);
                        await Promise.allSettled(Object.values(synced.ids).map((taskId) => deleteScheduledTask(taskId as string)));
                        def.data = withScheduledTaskIds(def.data as Record<string, any>, {}) as any;
                        scheduleFailures = [...scheduleFailures, 'websites'];
                    }
                }
            }

            // 6a. Register email event template if enabled (requires assistantId)
            // Only when it is new, or its tag or template changed since it was loaded.
            if (emailEventsOn) {
                try {
                    const savedEmail = (existingDef?.data as any)?.emailEvents as { tag?: string; template?: { userPrompt?: string; systemPrompt?: string } } | undefined;
                    const emailChanged = !isEditMode || !savedEmail?.tag || savedEmail.tag !== emailTag
                        || !compareEmailEventTemplates(
                            { userPrompt: savedEmail.template?.userPrompt || '', systemPrompt: savedEmail.template?.systemPrompt || '' },
                            emailTemplate,
                        );
                    if (emailChanged) {
                        setLoadingMessage('Setting up email event…');
                        await addEventTemplate(emailTag, formatEmailEventTemplate(emailTemplate), assistantId);
                    }
                    (def.data as any).emailEvents = { tag: emailTag, template: emailTemplate };
                } catch (emailErr) {
                    console.error('Error registering email event:', emailErr);
                    // Non-blocking — assistant is saved, email events registration failed
                }
            }

            // 6b. Register the new link (or audience). The save above kept the old path (if any), so a failure
            // leaves the assistant exactly as it was published; the assistant itself is saved — and, when new,
            // now exists — so carry on and say so rather than abort and let a retry create a second copy.
            // The plan treats a stored path as standing, but the registry is what actually serves it — and it can
            // have released it (a failed delete, an old save without a path). Check, and register it again if so.
            let linkToRegister = pathPlan.register;
            const storedLink = pathPlan.data.astPath;
            if (!linkToRegister && isEditMode && storedLink && !GENERATED_PATH_PATTERN.test(storedLink)) {
                const access = pathPlan.data.astPathData ?? (accessType === 'collaborative' ? GROUP_PUBLIC_ACCESS : undefined);
                if (access) {
                    try {
                        const held = await lookupAssistant(storedLink);
                        // `inUse`: held by something this user cannot see — registering would only fail.
                        if (!held.success && !held.inUse) linkToRegister = { path: storedLink, astPathData: access };
                    } catch (lookupErr) {
                        console.error('Could not verify the assistant link:', lookupErr);
                    }
                }
            }
            if (linkToRegister) {
                const { path: newPath, astPathData: newPathData } = linkToRegister;
                if (newPathData.isPublic) setLoadingMessage(`Publishing assistant to /assistants/${newPath}…`);
                try {
                    const pathResult = await addAssistantPath(
                        assistantId,
                        newPath,
                        groupId ?? undefined,
                        newPathData.isPublic,
                        newPathData.accessTo,
                    );
                    if (!pathResult?.success) throw new Error(pathResult?.message ?? 'add path failed');
                    def.astPath = newPath;
                    (def.data as any).astPath = newPath;
                    (def.data as any).astPathData = newPathData;
                } catch (pathErr) {
                    console.error('Error saving assistant path:', pathErr);
                    linkFailed = true;
                }
            }

            // 7. Build the Prompt and update HomeContext state
            const aPrompt = createAssistantPrompt(def);
            // Carry forward the original prompt ID in edit mode so the
            // state update replaces the right entry (handleUpdateAssistantPrompt
            // matches by p.id, not by assistantId).
            if (isEditMode && editingAssistant!.id) {
                aPrompt.id = editingAssistant!.id;
            }
            if (groupId) {
                aPrompt.groupId = groupId;
                // Group assistants live in their group's folder (utils/app/groups#contructGroupData).
                aPrompt.folderId = groupId;
            }

            await handleUpdateAssistantPrompt(aPrompt, prompts, homeDispatch, selectedAssistant);

            // 7b. "Specific people" must reach each person's Shared-with-me, not just the path allow-list.
            if (accessType === 'managed') {
                const known = new Set(alreadyAllowedEmails.current.map((e) => e.toLowerCase()));
                const newRecipients = emailList.filter((e) => !known.has(e.toLowerCase()));
                if (newRecipients.length > 0) {
                    setLoadingMessage('Sharing assistant…');
                    let shared: AssistantShareResult = { ok: false, notSignedIn: [] };
                    try {
                        shared = await shareAssistantWithEmails({
                            prompt: aPrompt,
                            emails: newRecipients,
                            sharedBy: userIdentifier ?? 'Unknown',
                            amplifyUsers: amplifyUsers as Record<string, string>,
                        });
                    } catch (shareErr) {
                        console.error('Error sharing assistant:', shareErr);
                    }
                    if (shared.notSignedIn.length > 0) {
                        // Covers "nobody had signed in" (ok=false) and a partial share (ok=true).
                        toast.error(
                            `${shared.ok ? 'Not shared with' : 'The assistant was saved, but it couldn’t be shared with'} ${joinEmails(shared.notSignedIn)} — they haven’t signed in to Amplify yet.`,
                            { duration: 8000 },
                        );
                    } else if (!shared.ok) {
                        toast.error('The assistant was saved, but sharing failed. Use Share on the assistant to try again.');
                    }
                }
            }

            if (groupId) {
                const groupExists = groups.some((g: Group) => g.id === groupId);
                const baseGroups = groupExists
                    ? groups
                    : createdGroupRef.current?.id === groupId
                        ? [...groups, createdGroupRef.current]
                        : groups;
                const updatedGroups = baseGroups.map((g: Group) => {
                    if (g.id !== groupId) return g;
                    if (isEditMode) {
                        // Replace the existing assistant entry
                        const already = g.assistants?.some((a: Prompt) => a.id === aPrompt.id);
                        return {
                            ...g,
                            assistants: already
                                ? g.assistants!.map((a: Prompt) => a.id === aPrompt.id ? aPrompt : a)
                                : [...(g.assistants || []), aPrompt],
                        };
                    }
                    // Create mode — append
                    return { ...g, assistants: [...(g.assistants || []), aPrompt] };
                });
                homeDispatch({ field: 'groups', value: updatedGroups });
            }

            setLoadingMessage('');
            if (linkFailed) {
                toast.error('The assistant was saved, but its link couldn’t be updated and may be unavailable. Open it and save again to retry.', { duration: 8000 });
            }
            if (scheduleFailures.length > 0) {
                toast.error('The assistant was saved, but its refresh schedule couldn’t be set up. Open it and save again to retry.', { duration: 8000 });
            }
            onClose();
        } catch (err) {
            console.error(isEditMode ? 'Error updating assistant:' : 'Error creating assistant:', err);
            setSaveError(`An error occurred while ${isEditMode ? 'updating' : 'creating'} the assistant. Please try again.`);
            setIsSaving(false);
            setLoadingMessage('');
        }
    };

    /** "Publish at a link" for the given access type — the same switch everywhere, worded for who can open it. */
    const linkSectionFor = (kind: AccessModel) => featureFlags.assistantPathPublishing ? (
        <AssistantPublishLinkSection
            enabled={publishEnabled}
            onEnabledChange={setPublishEnabled}
            description={
                kind === 'collaborative'
                    ? 'Give this assistant its own page at a short address. Members of this group can open it from the link.'
                    : kind === 'managed'
                        ? 'Give this assistant its own page at a short address. People who open it can use it but can’t edit it.'
                        : 'Give this assistant its own page at a short address. Only you can edit it.'
            }
            audience={kind === 'collaborative' ? undefined : {
                restricted: linkRestricted,
                onChange: setLinkRestricted,
                anyone: {
                    title: 'Anyone with the link',
                    description: 'Anyone you give the link to can open and use this assistant.',
                },
                restrictedOption: kind === 'managed'
                    ? {
                        title: 'Only people I’ve shared it with',
                        description: 'You and the people listed above. Everyone else is turned away.',
                    }
                    : {
                        title: 'Only me',
                        description: 'A short, stable address for your own use. Nobody else can open it.',
                    },
            }}
            isPublishedNow={publishedNow}
            field={{
                value: slug,
                onChange: handleSlugChange,
                error: slugError,
                checking: isCheckingSlug,
                available: slugAvailable,
                availableMessage: slugCheckMessage,
            }}
        />
    ) : undefined;

    /** Folders + files picked from every drive service, for the method button. */
    const driveSelectionCount = totalSelectionCount(asDriveSelection(integrationDataSources));

    // ── AI builder (flag aiFormBuilder) ────────────────────────────────────
    // Open on create/copy, closed on edit (D4). Lists the AI may pick from load on first open.
    const builderAllowed = stableFeatureFlags.aiFormBuilder === true;
    const builderMode: 'create' | 'edit' | 'copy' = isEditMode ? 'edit' : isCopyMode ? 'copy' : 'create';
    const [builderOpen, setBuilderOpen] = useState(!isEditMode);
    const builderModels = filterModels(availableModels, getSettings(featureFlags).hiddenModelIds);
    const accessSummary =
        accessType === 'collaborative' ? 'Team (group) assistant'
            : accessType === 'managed' ? 'Shared by link'
                : 'Private';
    const { adapter: builderAdapter, copilot: builder } = useAssistantCopilot({
        mode: builderMode,
        active: builderAllowed && builderOpen,
        models: builderModels,
        chatEndpoint,
        flags: {
            skills: !!featureFlags.skills && !!chatEndpoint,
            integrations: !!featureFlags.integrations,
            websiteUrls: !!featureFlags.websiteUrls,
            // Email events only for non-team assistants, like the panel itself.
            emailEvents: !!featureFlags.assistantEmailEvents && accessType !== 'collaborative',
        },
        state: {
            name, setName: (v) => { setName(v); if (v.trim()) setNameError(''); },
            description, setDescription,
            instructions, setInstructions,
            disclaimer, setDisclaimer,
            tags, setTags: (v) => { setTags(v); setIsAdvancedOpen(true); },
            conversationTags, setConversationTags: (v) => { setConversationTags(v); setIsAdvancedOpen(true); },
            dataSources,
            addLibraryFiles: (files) => addLibraryFiles(files as PickedLibraryFile[]),
            removeDataSources,
            selectedSkills, setSelectedSkills,
            enforceModel, setEnforceModel,
            enforcedModelId, setEnforcedModelId,
            effortLevel, setEffortLevel: (v) => setEffortLevel(v as EffortLevel),
            selectedApis, setSelectedApis,
            availableApis,
            requestTools: activateToolsCard,
            websiteUrls,
            addWebsite: (url, isSitemap) => {
                const webType = isSitemap ? 'website/sitemap' : 'website/url';
                const metadata = { scanFrequency: null, sourceUrl: url, isSitemap };
                setDataSources((prev) => (prev.some((ds) => ds.id === url) ? prev : [...prev, { id: url, name: url, type: webType, metadata } as any]));
                setDocumentState((prev) => ({ ...prev, [url]: 100 }));
                setWebsiteUrls((prev) => (prev.some((w: any) => w?.url === url) ? prev : [...prev, { url, type: webType, lastScanned: null, ...metadata }]));
            },
            enableEmailEvents,
            setupEmailEvents: (template) => {
                setEnableEmailEvents(true);
                if (template.systemPrompt || template.userPrompt) setEmailEventTemplate(template);
                // Same check the panel runs on blur, so the address is validated before Save.
                setIsCheckingEmailTag(true);
                setIsAdvancedOpen(true);
            },
            accessSummary,
        },
    });
    const builderGuard = useCopilotCloseGuard(builder, builderAllowed);
    const builderChanged = (field: string) => (builderAllowed && builder.recentlyChanged.has(field) ? 'form-copilot-changed' : undefined);

    // ── Render ─────────────────────────────────────────────────────────────
    return (
        <CreationModalShell
            title={isEditMode
                ? 'Edit Assistant'
                : isCopyMode
                    ? (copyTargetAccess ? copyModalTitle(copyTargetAccess) : 'Make a Copy')
                    : 'New Assistant'}
            titleAdornment={!isEditMode && !isCopyMode ? (
                <InfoTooltip
                    ariaLabel="About assistants"
                    maxWidth={360}
                    text="Assistants are reusable AI configurations with instructions, tools, and data sources for specific tasks. Create one here, then select it from the + menu in a chat to have the AI follow its setup."
                />
            ) : undefined}
            // While the conversion dialog is up, Escape must only dismiss it (the shell's own
            // document listener is registered first and would otherwise close this editor too).
            onClose={() => { if (!pendingConversion && !confirmManageGroup) onClose(); }}
            onSave={() => { if (canSave()) builder.markSaved(); handleSave(); }}
            saveLabel={isEditMode ? 'Save Changes' : isCopyMode ? 'Create Copy' : 'Create'}
            isSaving={isSaving}
            saveDisabled={!canSave()}
            large
            escapeGuard={builderAllowed ? builderGuard.escapeGuard : undefined}
            onBeforeClose={builderAllowed && !pendingConversion && !confirmManageGroup ? builderGuard.onBeforeClose : undefined}
            headerActions={builderAllowed && !builderOpen ? (
                <button
                    type="button"
                    onClick={() => setBuilderOpen(true)}
                    className="focus:outline-none focus-visible:ring-2 focus-visible:ring-[--accent]"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 32, padding: '0 12px', borderRadius: 8, border: '1px solid var(--border-subtle)', background: 'transparent', color: 'var(--text-primary)', fontSize: 13, fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit' }}
                >
                    <IconSparkles size={15} style={{ color: 'var(--accent)' }} aria-hidden="true" /> Build with AI
                </button>
            ) : undefined}
            sidePanel={builderAllowed && builderOpen ? (
                <FormCopilotPanel adapter={builderAdapter} copilot={builder} onClose={() => setBuilderOpen(false)} />
            ) : undefined}
        >
            {/* ── Section A: Access type ──────────────────────────────────── */}
            {(() => {
                // ── Build visible cards list (depends on feature flags) ─────────
                type CardDef = { value: AccessModel; icon: React.ReactNode; title: string; description: string; disabled?: boolean };
                // Group <-> regular can't be saved in place; without a host that can open a copy,
                // don't offer a choice that would silently not take effect.
                const noConvert = (value: AccessModel) => switchNeedsCopy(value) && !onRequestCopy;
                const NO_CONVERT_NOTE = 'Can’t be converted — make a copy instead';
                const visibleCards: CardDef[] = [
                    {
                        value: 'private',
                        icon: <IconLock size={18} />,
                        title: 'Just for me',
                        description: noConvert('private') ? NO_CONVERT_NOTE : 'Only you can see and use this assistant',
                        disabled: noConvert('private'),
                    },
                    {
                        value: 'managed',
                        icon: <IconShare size={18} />,
                        title: 'I manage it, others can use it',
                        description: noConvert('managed')
                            ? NO_CONVERT_NOTE
                            : featureFlags.assistantPathPublishing
                                ? 'You control the original. Others can use it or make their own copy, but cannot edit it.'
                                : 'Requires path publishing to be enabled by admin.',
                        disabled: !featureFlags.assistantPathPublishing || noConvert('managed'),
                    },
                    ...(hasGroupAccess ? [{
                        value: 'collaborative' as const,
                        icon: <IconUsers size={18} />,
                        title: 'Group assistant',
                        description: noConvert('collaborative')
                            ? NO_CONVERT_NOTE
                            : 'Multiple people can edit and manage this assistant',
                        disabled: noConvert('collaborative'),
                    }] : []),
                ];

                const numCards = visibleCards.length;
                const activeIdx = visibleCards.findIndex((c) => c.value === accessType);
                const showPanel = accessType !== 'private' || !!linkSectionFor('private');

                // Arrow centers under the active card (using card-center percentage)
                // Formula: (activeIdx + 0.5) / numCards * 100%
                const arrowCenterPct = numCards > 0
                    ? `${((activeIdx + 0.5) / numCards) * 100}%`
                    : '50%';

                // ── Arrow keys cycle through non-disabled cards ──────────────────
                const handleRadioKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
                    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
                    e.preventDefault();
                    const dir = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : -1;
                    let idx = activeIdx;
                    let attempts = 0;
                    do {
                        idx = (idx + dir + numCards) % numCards;
                        attempts++;
                    } while (visibleCards[idx].disabled && attempts < numCards);
                    if (!visibleCards[idx].disabled && idx !== activeIdx) {
                        requestAccessChange(visibleCards[idx].value);
                        cardRefs.current[idx]?.focus();
                    }
                };

                return (
                    <div style={{ marginBottom: 4 }}>
                        <p style={sectionHeadingStyle} id="access-group-label">
                            Who can access this assistant?
                        </p>

                        {/* ── Horizontal radio card grid ──────────────────────── */}
                        <div
                            role="radiogroup"
                            aria-labelledby="access-group-label"
                            onKeyDown={handleRadioKeyDown}
                            style={{
                                // auto-fit: wraps to 1 col below ~500px (3×160px+gaps)
                                display: 'grid',
                                gridTemplateColumns: 'repeat(auto-fit, minmax(min(155px, 100%), 1fr))',
                                gap: 8,
                                alignItems: 'stretch',
                            }}
                        >
                            {visibleCards.map((card, idx) => (
                                <AccessRadioCard
                                    key={card.value}
                                    ref={(el) => { cardRefs.current[idx] = el; }}
                                    id={`access-card-${card.value}`}
                                    value={card.value}
                                    selected={accessType === card.value}
                                    disabled={card.disabled}
                                    icon={card.icon}
                                    title={card.title}
                                    description={card.description}
                                    onSelect={() => !card.disabled && requestAccessChange(card.value)}
                                    panelId="access-config-panel"
                                />
                            ))}
                        </div>

                        {/* ── Arrow connector pointing up at active card ──────── */}
                        {/* Rendered outside the animated container so overflow:hidden doesn't clip it */}
                        {showPanel && (
                            <div aria-hidden="true" style={{ position: 'relative', height: 14 }}>
                                <div
                                    style={{
                                        position: 'absolute',
                                        top: 4,
                                        left: arrowCenterPct,
                                        transform: 'translateX(-50%) rotate(45deg)',
                                        width: 12,
                                        height: 12,
                                        background: 'var(--bg-raised)',
                                        // top+left borders → visible upper-left two faces of the diamond
                                        borderTop: '1px solid var(--accent)',
                                        borderLeft: '1px solid var(--accent)',
                                        zIndex: 2,
                                        transition: 'left 180ms ease-in-out',
                                    }}
                                />
                            </div>
                        )}
                        {/* Spacer when private (no arrow) so divider spacing is consistent */}
                        {!showPanel && <div style={{ height: 14 }} />}

                        {/* ── Config panel — CSS Grid height animation ────────── */}
                        {/*
                         * grid-template-rows: 0fr → 1fr collapses/expands smoothly.
                         * The inner div keeps overflow:hidden to contain the animation.
                         * Values are preserved across option switches (state lives in parent).
                         */}
                        <div
                            style={{
                                display: 'grid',
                                gridTemplateRows: showPanel ? '1fr' : '0fr',
                                transition: 'grid-template-rows 180ms ease-in-out',
                            }}
                        >
                            <div
                                style={{
                                    overflow: 'hidden',
                                    opacity: showPanel ? 1 : 0,
                                    transition: 'opacity 150ms ease',
                                }}
                            >
                                <div
                                    id="access-config-panel"
                                    role="region"
                                    aria-label={`${visibleCards.find((c) => c.value === accessType)?.title ?? ''} configuration`}
                                    style={{
                                        border: '1px solid var(--accent)',
                                        borderRadius: 10,
                                        background: 'var(--bg-raised)',
                                        padding: 16,
                                    }}
                                >
                                    {/* ── Just for me: only the optional link ─────────────── */}
                                    {accessType === 'private' && linkSectionFor('private')}

                                    {/* ── I manage it: who it is shared with, then the optional link ─────── */}
                                    {accessType === 'managed' && (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                                            <div>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
                                                    <label htmlFor="assistant-access-emails" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                                                        Share with specific people
                                                    </label>
                                                    <InfoTooltip
                                                        text="People you add can use this assistant, view its instructions, and make a copy they can edit. They can’t edit the original. Choose a Group assistant if others need to edit or manage it."
                                                        ariaLabel="Who has access permissions"
                                                        maxWidth={320}
                                                    />
                                                </div>
                                                <EmailChipsInput
                                                    selected={emailList}
                                                    onChange={setEmailList}
                                                    allEmails={Object.values(amplifyUsers as Record<string, string>)}
                                                    currentUserEmail={session?.user?.email ?? undefined}
                                                    fontSize={12}
                                                    inputId="assistant-access-emails"
                                                    ariaLabel="Share with specific people — email addresses"
                                                />
                                                <SignInRequiredNote action="access" fontSize={11} />
                                                {emailList.length === 0 && !(publishEnabled && !linkRestricted) && (
                                                    <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: '6px 0 0' }}>
                                                        Add at least one person, or publish at a link below that anyone can open.
                                                    </p>
                                                )}
                                            </div>
                                            <div style={{ paddingTop: 16, borderTop: '1px solid var(--border-subtle)' }}>
                                                {linkSectionFor('managed')}
                                            </div>
                                        </div>
                                    )}

                                    {/* ── Editing a group assistant: its group is fixed ─────── */}
                                    {accessType === 'collaborative' && isGroupEdit && (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                            <IconUsers size={16} aria-hidden="true" style={{ color: 'var(--text-muted)' }} />
                                            <div style={{ flex: 1, minWidth: 0 }}>
                                                <p style={{ margin: 0, fontSize: 13, color: 'var(--text-primary)' }}>
                                                    Group: <strong>{editGroup?.name ?? 'Unknown group'}</strong>
                                                </p>
                                                <p role={editGroup ? undefined : 'alert'} style={{ margin: '2px 0 0', fontSize: 12, color: editGroup ? 'var(--text-muted)' : 'var(--text-error)' }}>
                                                    {editGroup
                                                        ? 'Members of this group can edit and manage this assistant. Manage members from the group’s settings.'
                                                        : 'We couldn’t load this group, so its settings can’t be saved safely. Close this and reopen the assistant.'}
                                                </p>
                                            </div>
                                            {editGroup && onManageGroup && (
                                                <button
                                                    type="button"
                                                    onClick={() => setConfirmManageGroup(true)}
                                                    className="flex items-center gap-1.5 flex-shrink-0 h-8 px-3 rounded-lg text-[12.5px] font-medium transition-colors hover:bg-[--bg-active] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent]"
                                                    style={{ border: '1px solid var(--border-subtle)', background: 'var(--bg-raised)', color: 'var(--text-primary)', cursor: 'pointer' }}
                                                >
                                                    <IconSettings size={14} aria-hidden="true" />
                                                    Group settings
                                                </button>
                                            )}
                                        </div>
                                    )}

                                    {/* ── Team (Collaborative) config ─────────── */}
                                    {accessType === 'collaborative' && !isGroupEdit && (
                                        <div>
                                            {/* Mode toggle */}
                                            <div
                                                style={{
                                                    display: 'inline-flex',
                                                    gap: 3,
                                                    marginBottom: 14,
                                                    background: 'var(--bg-app)',
                                                    borderRadius: 8,
                                                    padding: 3,
                                                }}
                                            >
                                                {(['existing', 'new'] as TeamMode[]).map((mode) => (
                                                    <button
                                                        key={mode}
                                                        onClick={() => setTeamMode(mode)}
                                                        style={{
                                                            padding: '5px 14px',
                                                            borderRadius: 6,
                                                            border: 'none',
                                                            fontSize: 12,
                                                            fontWeight: teamMode === mode ? 500 : 400,
                                                            cursor: 'pointer',
                                                            background: teamMode === mode ? 'var(--bg-active)' : 'transparent',
                                                            color: teamMode === mode ? 'var(--text-primary)' : 'var(--text-muted)',
                                                            fontFamily: 'inherit',
                                                            transition: 'all 120ms ease',
                                                        }}
                                                    >
                                                        {mode === 'existing' ? 'Use existing group' : 'Create new group'}
                                                    </button>
                                                ))}
                                            </div>

                                            {/* Existing team */}
                                            {teamMode === 'existing' && (() => {
                                                const previewGroup = adminGroups.length === 1
                                                    ? adminGroups[0]
                                                    : adminGroups.find((g: Group) => g.id === selectedGroupId) ?? null;
                                                const memberEntries = previewGroup
                                                    ? Object.entries(previewGroup.members ?? {})
                                                    : [];
                                                return (
                                                    <>
                                                        {adminGroups.length === 1 && (
                                                            <div style={{
                                                                display: 'flex', alignItems: 'center', gap: 8,
                                                                padding: '8px 10px', borderRadius: 8,
                                                                background: 'var(--bg-active)', fontSize: 13,
                                                                color: 'var(--text-primary)',
                                                            }}>
                                                                <span style={{
                                                                    width: 8, height: 8, borderRadius: '50%',
                                                                    background: 'var(--accent)', flexShrink: 0,
                                                                    display: 'inline-block',
                                                                }} />
                                                                Creating in: <strong>{adminGroups[0].name}</strong>
                                                            </div>
                                                        )}
                                                        {adminGroups.length > 1 && (
                                                            <select
                                                                value={selectedGroupId || ''}
                                                                onChange={(e) => setSelectedGroupId(e.target.value || null)}
                                                                style={fieldStyle}
                                                            >
                                                                <option value="">Choose a group…</option>
                                                                {adminGroups.map((g: Group) => (
                                                                    <option key={g.id} value={g.id}>{g.name}</option>
                                                                ))}
                                                            </select>
                                                        )}

                                                        {/* Member list for the selected/auto-selected group */}
                                                        {previewGroup && memberEntries.length > 0 && (
                                                            <div style={{ marginTop: 10 }}>
                                                                <p style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>
                                                                    {memberEntries.length} member{memberEntries.length !== 1 ? 's' : ''} in this group
                                                                </p>
                                                                <div style={{
                                                                    display: 'flex', flexDirection: 'column', gap: 3,
                                                                    maxHeight: 180, overflowY: 'auto',
                                                                    borderRadius: 8, border: '1px solid var(--border-subtle)',
                                                                    padding: '4px 0',
                                                                }}>
                                                                    {memberEntries
                                                                        .sort(([a], [b]) => a.localeCompare(b))
                                                                        .map(([username, access]) => {
                                                                            const email = (amplifyUsers as Record<string, string>)[username] ?? username;
                                                                            const accessLabel = access === 'admin' ? 'Admin' : access === 'write' ? 'Write' : 'Read';
                                                                            const accessColor = access === 'admin' ? '#ef4444' : access === 'write' ? 'var(--accent)' : 'var(--text-muted)';
                                                                            return (
                                                                                <div key={username} style={{
                                                                                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                                                                                    padding: '5px 10px', gap: 8,
                                                                                }}>
                                                                                    <span style={{ fontSize: 12, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                                                        {email}
                                                                                    </span>
                                                                                    <span style={{
                                                                                        fontSize: 10, fontWeight: 600, textTransform: 'uppercase',
                                                                                        letterSpacing: '0.04em', color: accessColor, flexShrink: 0,
                                                                                    }}>
                                                                                        {accessLabel}
                                                                                    </span>
                                                                                </div>
                                                                            );
                                                                        })
                                                                    }
                                                                </div>
                                                            </div>
                                                        )}
                                                    </>
                                                );
                                            })()}

                                            {/* New group */}
                                            {teamMode === 'new' && (
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                                                    <div>
                                                        <label style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
                                                            Group name <span style={{ color: '#e05252' }}>*</span>
                                                        </label>
                                                        <input
                                                            type="text"
                                                            value={newTeamName}
                                                            onChange={(e) => setNewTeamName(e.target.value)}
                                                            placeholder="e.g. Research Group"
                                                            maxLength={80}
                                                            style={fieldStyle}
                                                        />
                                                    </div>

                                                    {/* Copy members from an existing group */}
                                                    {adminGroups.length > 0 && (
                                                        <div>
                                                            <label style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
                                                                Copy members from existing group (optional)
                                                            </label>
                                                            <select
                                                                value=""
                                                                onChange={(e) => {
                                                                    const src = adminGroups.find((g: Group) => g.id === e.target.value);
                                                                    if (!src) return;
                                                                    const srcEmails = Object.keys(src.members ?? {}).map(
                                                                        (u) => (amplifyUsers as Record<string, string>)[u] ?? u
                                                                    ).filter(Boolean);
                                                                    // Merge without duplicates, skip the current user
                                                                    const current = session?.user?.email ?? '';
                                                                    setSelectedMemberEmails((prev) => {
                                                                        const merged = Array.from(new Set([...prev, ...srcEmails]));
                                                                        return merged.filter((e) => e.toLowerCase() !== current.toLowerCase());
                                                                    });
                                                                }}
                                                                style={fieldStyle}
                                                            >
                                                                <option value="">Select a group to import members…</option>
                                                                {adminGroups.map((g: Group) => (
                                                                    <option key={g.id} value={g.id}>{g.name} ({Object.keys(g.members ?? {}).length} members)</option>
                                                                ))}
                                                            </select>
                                                        </div>
                                                    )}

                                                    <div>
                                                        <label style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
                                                            Add members (optional)
                                                        </label>
                                                        <EmailChipsInput
                                                            selected={selectedMemberEmails}
                                                            onChange={setSelectedMemberEmails}
                                                            allEmails={Object.values(amplifyUsers as Record<string, string>)}
                                                            currentUserEmail={session?.user?.email ?? undefined}
                                                            fontSize={12}
                                                            inputId="new-group-members"
                                                            ariaLabel="Group members — email addresses"
                                                        />
                                                        <SignInRequiredNote action="add" fontSize={11} />
                                                        {/* Per-email access level pickers */}
                                                        {selectedMemberEmails.length > 0 && (
                                                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
                                                                {selectedMemberEmails.map((email) => (
                                                                    <div key={email} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                                                        <span style={{ fontSize: 12, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                                            {email}
                                                                        </span>
                                                                        <select
                                                                            value={newMemberAccessMap[email] ?? GroupAccessType.WRITE}
                                                                            onChange={(e) => setNewMemberAccessMap((prev) => ({ ...prev, [email]: e.target.value as GroupAccessType }))}
                                                                            style={{ ...fieldStyle, width: 'auto', height: 28, padding: '0 8px', fontSize: 12, flexShrink: 0 }}
                                                                        >
                                                                            <option value={GroupAccessType.READ}>Read</option>
                                                                            <option value={GroupAccessType.WRITE}>Write</option>
                                                                            <option value={GroupAccessType.ADMIN}>Admin</option>
                                                                        </select>
                                                                    </div>
                                                                ))}
                                                            </div>
                                                        )}
                                                        <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: '6px 0 0' }}>
                                                            You will be the admin.
                                                        </p>
                                                    </div>
                                                </div>
                                            )}

                                            {/* Optional: give the new team assistant its own page */}
                                            {linkSectionFor('collaborative') && (
                                                <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border-subtle)' }}>
                                                    {linkSectionFor('collaborative')}
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                );
            })()}

            <SectionDivider label="Assistant Details" />

            {/* ── Section B: Form fields ─────────────────────────────────── */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>

                {/* Name */}
                <div style={fieldGroupStyle}>
                    <label htmlFor="ast-creation-name" style={labelStyle}>
                        Name <span style={{ color: '#e05252' }}>*</span>
                    </label>
                    <input
                        id="ast-creation-name"
                        className={builderChanged('name')}
                        type="text"
                        value={name}
                        onChange={(e) => { setName(e.target.value); if (e.target.value.trim()) setNameError(''); }}
                        placeholder="Give your assistant a name"
                        maxLength={200}
                        style={{
                            ...inputStyle,
                            borderColor: nameError ? '#e05252' : 'var(--border-subtle)',
                        }}
                        onFocus={(e) => { e.target.style.borderColor = nameError ? '#e05252' : 'var(--accent)'; }}
                        onBlur={(e) => { e.target.style.borderColor = nameError ? '#e05252' : 'var(--border-subtle)'; }}
                    />
                    {nameError && (
                        <p style={{ fontSize: 12, color: '#e05252', margin: '4px 0 0' }}>{nameError}</p>
                    )}
                </div>

                {/* Description */}
                <div style={fieldGroupStyle}>
                    <label htmlFor="ast-creation-description" style={labelStyle}>
                        Description
                    </label>
                    <textarea
                        id="ast-creation-description"
                        className={builderChanged('description')}
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="What does this assistant do?"
                        rows={2}
                        style={{ ...inputStyle, resize: 'vertical', minHeight: 60 }}
                        onFocus={(e) => { e.target.style.borderColor = 'var(--accent)'; }}
                        onBlur={(e) => { e.target.style.borderColor = 'var(--border-subtle)'; }}
                    />
                </div>

                {/* Instructions / System Prompt */}
                <div style={fieldGroupStyle}>
                    {/* Same gate as the button, so with the flag off the label is exactly as without the optimizer */}
                    {stableFeatureFlags.promptOptimizer ? (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                            <label htmlFor="ast-creation-instructions" style={{ ...labelStyle, marginBottom: 0 }}>
                                Instructions / System Prompt
                            </label>
                            <PromptOptimizerButton
                                mode="assistantInstructions"
                                value={instructions}
                                onChange={setInstructions}
                            />
                        </div>
                    ) : (
                        <label htmlFor="ast-creation-instructions" style={labelStyle}>
                            Instructions / System Prompt
                        </label>
                    )}
                    <textarea
                        id="ast-creation-instructions"
                        className={builderChanged('instructions')}
                        value={instructions}
                        onChange={(e) => setInstructions(e.target.value)}
                        placeholder="Describe how the assistant should behave, what it knows, and how to respond…"
                        rows={6}
                        style={{ ...inputStyle, resize: 'vertical', minHeight: 120 }}
                        onFocus={(e) => { e.target.style.borderColor = 'var(--accent)'; }}
                        onBlur={(e) => { e.target.style.borderColor = 'var(--border-subtle)'; }}
                    />
                </div>

                {/* Disclaimer to Append to Responses */}
                <div style={fieldGroupStyle}>
                    <label htmlFor="ast-creation-disclaimer" style={labelStyle}>
                        Disclaimer to Append to Responses
                    </label>
                    <textarea
                        id="ast-creation-disclaimer"
                        className={builderChanged('disclaimer')}
                        value={disclaimer}
                        onChange={(e) => setDisclaimer(e.target.value)}
                        placeholder="Assistant disclaimer message."
                        rows={2}
                        style={{ ...inputStyle, resize: 'none' }}
                        onFocus={(e) => { e.target.style.borderColor = 'var(--accent)'; }}
                        onBlur={(e) => { e.target.style.borderColor = 'var(--border-subtle)'; }}
                    />
                </div>

                {/* Enforce Model toggle + picker */}
                <div style={fieldGroupStyle}>
                    <div
                        onClick={() => setEnforceModel((v) => !v)}
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 16,
                            marginBottom: 10,
                            cursor: 'pointer',
                            userSelect: 'none',
                        }}
                    >
                        <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>
                            Enforce a specific model
                        </span>
                        <ToggleSwitch
                            checked={enforceModel}
                            onChange={setEnforceModel}
                            aria-label="Enforce a specific model"
                        />
                    </div>

                    {enforceModel && (
                        <div style={{ paddingLeft: 23 }}>
                            <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>
                                Users will always use this model when chatting with this assistant.
                            </p>
                            <ModelPicker
                                selectedModelId={enforcedModelId}
                                selectedEffort={effortLevel}
                                onModelChange={(id) => setEnforcedModelId(id)}
                                onEffortChange={(e) => setEffortLevel(e)}
                                isNewChat={true}
                            />
                        </div>
                    )}
                </div>

                {/* ── Data Sources (unified) ─────────────────────────────────
                    The whole section is a drop target, so a file can be dragged
                    in without first opening the "From your computer" panel. */}
                <FileDropZone
                    onFiles={handleDroppedFiles}
                    disabled={!featureFlags.uploadDocuments}
                    label="Drop files to attach to this assistant"
                    hint="They upload straight into the data sources below"
                    variant="inset"
                    style={fieldGroupStyle}
                >
                    <label style={labelStyle}>Data Sources</label>

                    {/* Info banner */}
                    <div style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '6px 10px',
                        borderRadius: 8,
                        background: 'color-mix(in srgb, var(--accent) 8%, var(--bg-raised))',
                        marginBottom: 12,
                        fontSize: 12,
                        color: 'var(--text-secondary)',
                    }}>
                        <IconAlertTriangle size={14} style={{ flexShrink: 0, color: 'var(--accent)' }} />
                        After saving, allow a few minutes for data sources to take effect.
                    </div>

                    {/* ── Attached file cards ──────────────────────────────────
                        Sits above the add-source controls and keeps each card in
                        a stable grid slot from selection through ready, so state
                        changes never reflow the list. */}
                    {(dataSources.length > 0 || driveSelectionCount > 0) && (
                        <AttachedDataSources
                            sources={dataSources}
                            statusOf={dataSourceStatus}
                            progressOf={(ds) => documentState[ds.id]}
                            errorOf={(ds) => dataSourceErrors[ds.id]}
                            savedIds={savedSourceIds.current}
                            groupId={editingAssistant?.groupId ?? undefined}
                            downloadingId={downloadingId}
                            onRemove={removeDataSource}
                            onRemoveMany={removeDataSources}
                            onRetry={retryDataSource}
                            onOpen={handleDataSourceDownload}
                            exclusionsFor={(sitemapUrl) =>
                                mergeSitemapExclusions(
                                    websiteUrls,
                                    sitemapUrl,
                                    dataSources.filter((ds) => ds.metadata?.fromSitemap === sitemapUrl),
                                )
                            }
                            onSitemapEdit={handleSitemapEdit}
                            drive={{
                                // Passed through as-is (not `?? {}`) so an unchanged selection keeps its identity.
                                selection: integrationDataSources ? asDriveSelection(integrationDataSources) : undefined,
                                loaded: initIntegrationDataSources.current ? asDriveSelection(initIntegrationDataSources.current) : undefined,
                                onManage: featureFlags.integrations && accessType !== 'collaborative'
                                    ? () => setActiveDataSourceMethod('drive')
                                    : undefined,
                            }}
                        />
                    )}

                    {/* ── Method selector row ──────────────────────────────── */}
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>

                        {/* Button helper — shared style for the method buttons */}
                        {(
                            [
                                { key: 'upload', label: 'From your computer', icon: <IconUpload size={15} /> },
                                { key: 'library', label: 'From library', icon: <IconFiles size={15} /> },
                                ...(featureFlags.websiteUrls
                                    ? [{ key: 'website', label: 'Website URL', icon: <IconWorldWww size={15} /> }]
                                    : []),
                                // The count keeps the number of drive picks visible
                                // while the panel is collapsed; the "Attached" list
                                // above carries the full recap of what they became.
                                ...(featureFlags.integrations && accessType !== 'collaborative'
                                    ? [{
                                        key: 'drive',
                                        label: driveSelectionCount > 0
                                            ? `OneDrive / SharePoint (${driveSelectionCount})`
                                            : 'OneDrive / SharePoint',
                                        icon: <IconCloudUpload size={15} />,
                                    }]
                                    : []),
                            ] as { key: 'upload' | 'library' | 'website' | 'drive'; label: string; icon: React.ReactNode }[]
                        ).map(({ key, label, icon }) => {
                            const active = activeDataSourceMethod === key;
                            return (
                                <button
                                    key={key}
                                    aria-pressed={active}
                                    onClick={() => setActiveDataSourceMethod(active ? null : key)}
                                    style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 6,
                                        padding: '7px 13px',
                                        borderRadius: 8,
                                        border: `1px solid ${active ? 'var(--accent)' : 'var(--border-subtle)'}`,
                                        background: active
                                            ? 'color-mix(in srgb, var(--accent) 10%, var(--bg-raised))'
                                            : 'var(--bg-raised)',
                                        color: active ? 'var(--accent)' : 'var(--text-secondary)',
                                        fontSize: 13,
                                        fontWeight: active ? 500 : 400,
                                        fontFamily: 'inherit',
                                        cursor: 'pointer',
                                        transition: 'border-color 120ms ease, background 120ms ease, color 120ms ease',
                                        outline: 'none',
                                    }}
                                    onMouseEnter={(e) => {
                                        if (!active) {
                                            (e.currentTarget as HTMLElement).style.borderColor = 'var(--text-muted)';
                                            (e.currentTarget as HTMLElement).style.color = 'var(--text-primary)';
                                        }
                                    }}
                                    onMouseLeave={(e) => {
                                        if (!active) {
                                            (e.currentTarget as HTMLElement).style.borderColor = 'var(--border-subtle)';
                                            (e.currentTarget as HTMLElement).style.color = 'var(--text-secondary)';
                                        }
                                    }}
                                >
                                    {icon}
                                    {label}
                                </button>
                            );
                        })}
                    </div>

                    {/* ── Active method panel ──────────────────────────────── */}

                    {/* Upload from computer — click "Choose files" or drop files here */}
                    {activeDataSourceMethod === 'upload' && (
                        <div
                            style={{
                                border: '1px dashed var(--border-subtle)',
                                borderRadius: 10,
                                padding: '16px 14px',
                                marginBottom: 12,
                                background: 'var(--bg-app)',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                gap: 4,
                            }}
                        >
                            {/* AttachFile renders its own old-UI paperclip button; we only
                                want its hidden <input>, so clip the whole thing and drive
                                the input from the "Choose files" button below. Clipped
                                rather than display:none so the programmatic .click() that
                                opens the OS file dialog keeps working. */}
                            <span
                                style={{
                                    position: 'absolute',
                                    width: 1,
                                    height: 1,
                                    overflow: 'hidden',
                                    clip: 'rect(0 0 0 0)',
                                    whiteSpace: 'nowrap',
                                }}
                            >
                                <AttachFile
                                    id={ATTACH_FILE_INPUT_ID}
                                    groupId={editingAssistant?.groupId ?? undefined}
                                    disallowedFileExtensions={COMMON_DISALLOWED_FILE_EXTENSIONS}
                                    onAttach={onAttach}
                                    onSetMetadata={onSetMetadata}
                                    onSetKey={onSetKey}
                                    onUploadProgress={onUploadProgress}
                                    onSetAbortController={onSetAbortController}
                                    disableRag={false}
                                />
                            </span>
                            <IconUpload size={20} style={{ color: 'var(--text-muted)' }} />
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.preventDefault();
                                    (document.querySelector('#' + ATTACH_FILE_INPUT_ID) as HTMLInputElement | null)?.click();
                                }}
                                style={{
                                    border: 'none',
                                    background: 'transparent',
                                    color: 'var(--accent)',
                                    fontSize: 13,
                                    fontWeight: 500,
                                    fontFamily: 'inherit',
                                    cursor: 'pointer',
                                    padding: 0,
                                }}
                            >
                                Choose files
                            </button>
                            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                                or drag and drop them anywhere in this section
                            </span>
                        </div>
                    )}

                    {/* Browse already-uploaded files (new-UI library picker) */}
                    {activeDataSourceMethod === 'library' && (
                        <DataSourceLibraryPicker
                            attachedIds={dataSources.map((ds) => ds.id)}
                            onSelect={(picked) => {
                                addLibraryFiles(picked);
                                setActiveDataSourceMethod(null);
                            }}
                            onClose={() => setActiveDataSourceMethod(null)}
                        />
                    )}

                    {/* Website URL — new-UI panel, same onAddURL contract */}
                    {activeDataSourceMethod === 'website' && featureFlags.websiteUrls && (
                        <NewWebsiteSourceInput
                            onAddURL={(url, isSitemap, maxPages, exclusions) => {
                                const webType = isSitemap ? 'website/sitemap' : 'website/url';
                                const websiteSource = {
                                    id: url,
                                    name: url,
                                    type: webType,
                                    metadata: {
                                        scanFrequency: null,
                                        sourceUrl: url,
                                        isSitemap: isSitemap,
                                        ...(maxPages !== undefined && { maxPages }),
                                        ...(exclusions && { exclusions }),
                                    },
                                };
                                setDataSources((prev) => [...prev, websiteSource as any]);
                                setDocumentState((prev) => ({ ...prev, [url]: 100 }));
                                setWebsiteUrls((prev) => [
                                    ...prev,
                                    { url, type: webType, lastScanned: null, ...websiteSource.metadata },
                                ]);
                            }}
                        />
                    )}

                    {/* OneDrive / SharePoint — native new-UI panel (connector rows
                        + file browser) over the same integration services the old
                        AssistantDriveDataSources stack used. */}
                    {activeDataSourceMethod === 'drive' && featureFlags.integrations && accessType !== 'collaborative' && (
                        <DriveSourcesPanel
                            selection={integrationDataSources ?? {}}
                            onChange={setIntegrationDataSources}
                            initSelection={initIntegrationDataSources.current}
                            disallowedFileExtensions={COMMON_DISALLOWED_FILE_EXTENSIONS}
                        />
                    )}

                    {/* Refresh schedules for website and OneDrive / SharePoint sources */}
                    {featureFlags.scheduledTasks && (() => {
                        const scheduleRows = websiteScheduleRows(websiteUrls);
                        const showDrive = !!featureFlags.integrations && accessType !== 'collaborative' && driveSelectionCount > 0;
                        if (scheduleRows.length === 0 && !showDrive) return null;
                        return (
                            <RefreshSchedulePanel
                                websiteRows={scheduleRows}
                                onWebsiteFrequencyChange={(sourceUrl, days) => {
                                    setWebsiteUrls((prev) => setWebsiteScanFrequency(prev, [], sourceUrl, days).websiteUrls);
                                    setDataSources((prev) => setWebsiteScanFrequency(websiteUrls, prev, sourceUrl, days).dataSources);
                                }}
                                showDrive={showDrive}
                                driveSchedule={driveSchedule}
                                driveLoadFailed={driveScheduleLoadFailed}
                                onDriveScheduleChange={setDriveSchedule}
                            />
                        );
                    })()}

                </FileDropZone>

                {/* Icon — shown on the assistant's page and in the assistants list */}
                <div style={fieldGroupStyle} role="group" aria-labelledby="ast-creation-icon-label">
                    <span id="ast-creation-icon-label" style={{ ...labelStyle, display: 'block' }}>
                        Icon
                    </span>
                    <AssistantIconField
                        value={astIcon}
                        onChange={setAstIcon}
                        onQueueDelete={(key) => { queuedIconDeletes.current.push(key); }}
                        onUploadingChange={setIconUploading}
                        groupId={editingAssistant?.groupId ?? undefined}
                    />
                </div>

                {/* ── Group settings (group assistants only) ── */}
                {isGroupEdit && editGroup && (
                    <>
                        <SectionDivider label="Group" />
                        <div style={{ marginBottom: 20 }}>
                            <CapabilityCard
                                icon={<IconUsers size={18} />}
                                title="Group settings"
                                badge={editGroup.name}
                                defaultOpen
                            >
                                <GroupAssistantSettingsPanel
                                    settings={groupSettings}
                                    setSettings={setGroupSettings}
                                    group={{
                                        id: editGroup.id,
                                        name: editGroup.name,
                                        groupTypes: groupContext.groupTypes,
                                        supportConvAnalysis: groupContext.supportConvAnalysis,
                                    }}
                                    urlSection={linkSectionFor('collaborative')}
                                />
                            </CapabilityCard>
                        </div>
                    </>
                )}

                {/* ── Capabilities: Skills · Tools & APIs · Workflow Template ── */}
                {((featureFlags.skills && !!chatEndpoint) || featureFlags.integrations || featureFlags.assistantWorkflows) && (
                    <>
                        <SectionDivider label="Capabilities" />

                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 20 }}>

                            {/* Skills */}
                            {featureFlags.skills && chatEndpoint && (
                                <CapabilityCard
                                    icon={<IconBrain size={18} />}
                                    title="Skills"
                                    badge={selectedSkills.length > 0 ? `${selectedSkills.length} selected` : undefined}
                                >
                                    <SkillsCapabilityPanel
                                        chatEndpoint={chatEndpoint}
                                        selectedSkills={selectedSkills}
                                        onSkillsChange={setSelectedSkills}
                                        skillSelectionMode={skillSelectionMode}
                                        onModeChange={setSkillSelectionMode}
                                    />
                                </CapabilityCard>
                            )}

                            {/* Tools & APIs */}
                            {featureFlags.integrations && (
                                <CapabilityCard
                                    icon={<IconPlugConnected size={18} />}
                                    title="Tools & APIs"
                                    onFirstActive={activateToolsCard}
                                    badge={describeToolSelection(selectedApis, availableApis, builtInAgentTools.length)}
                                >
                                    {/*
                                     * `apiInfo` is intentionally NOT passed: the old panel declared
                                     * apiInfo/setApiInfo and never used them (custom APIs are
                                     * hard-disabled). The state itself must stay — it is hydrated
                                     * above and re-emitted as data.operations on save, so dropping it
                                     * would silently delete that field on every edit.
                                     */}
                                    <ToolsCapabilityPanel
                                        availableApis={availableApis}
                                        selectedApis={selectedApis}
                                        setSelectedApis={setSelectedApis}
                                        availableAgentTools={availableAgentTools}
                                        builtInAgentTools={builtInAgentTools}
                                        setBuiltInAgentTools={setBuiltInAgentTools}
                                        showAgentTools={!!featureFlags.agentTools}
                                        allowConfiguration
                                        onConnectionsChanged={refreshAvailableApis}
                                    />
                                </CapabilityCard>
                            )}

                            {/* Workflow Template */}
                            {featureFlags.assistantWorkflows && (
                                <CapabilityCard
                                    icon={<IconTemplate size={18} />}
                                    title="Workflow Template"
                                    badge={baseWorkflowTemplateId ? 'Template selected' : undefined}
                                >
                                    {/*
                                     * Selecting a template sets baseWorkflowTemplateId, which is
                                     * written into def.data on save and forces opsLanguageVersion v4.
                                     */}
                                    <WorkflowTemplatePicker
                                        selectedTemplateId={baseWorkflowTemplateId}
                                        onTemplateChange={(id) => {
                                            setBaseWorkflowTemplateId(id || undefined);
                                            // The old name belongs to the old template; the picker reports the new one.
                                            setWorkflowTemplateName(undefined);
                                            // A configured copy belongs to the old base template.
                                            setAstWorkflowTemplateId(undefined);
                                            setCurrentWorkflowTemplate(null);
                                        }}
                                        onTemplateNameResolved={setWorkflowTemplateName}
                                    />

                                    {/*
                                     * Where the user configures the template: customizable steps and
                                     * parameters on first setup, a read-only view plus "Edit Template" for a
                                     * saved one. It reports the configured template through
                                     * onWorkflowTemplateUpdate, and handleSave registers it as the assistant's
                                     * own copy. Without this the base template was saved unconfigured.
                                     * Classic component (guide §1); the wrapper supplies the inherited text colour.
                                     */}
                                    {baseWorkflowTemplateId && (
                                        <div style={{ marginTop: 12, color: 'var(--text-primary)' }}>
                                            <AssistantWorkflowDisplay
                                                baseWorkflowTemplateId={baseWorkflowTemplateId}
                                                astWorkflowTemplateId={astWorkflowTemplateId}
                                                onWorkflowTemplateUpdate={(workflowTemplate) => {
                                                    setCurrentWorkflowTemplate(workflowTemplate);
                                                }}
                                            />
                                        </div>
                                    )}
                                </CapabilityCard>
                            )}

                        </div>
                    </>
                )}

                {/* ── Save error ───────────────────────────────────────────── */}
                {saveError && (
                    <p
                        style={{
                            fontSize: 13,
                            color: '#e05252',
                            background: 'rgba(224,82,82,0.08)',
                            borderRadius: 8,
                            padding: '8px 12px',
                            margin: '0 0 16px',
                        }}
                    >
                        {saveError}
                    </p>
                )}

                {/* ── Advanced Settings inline accordion ───────────────────── */}
                <div
                    style={{
                        marginTop: 8,
                        borderTop: '1px solid var(--border-subtle)',
                        paddingTop: 16,
                    }}
                >
                    <button
                        onClick={() => setIsAdvancedOpen((v) => !v)}
                        aria-expanded={isAdvancedOpen}
                        aria-controls="advanced-settings-body"
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            background: 'none',
                            border: 'none',
                            cursor: 'pointer',
                            color: 'var(--text-secondary)',
                            fontSize: 13,
                            fontWeight: 500,
                            fontFamily: 'inherit',
                            padding: '4px 0',
                            width: '100%',
                            textAlign: 'left',
                        }}
                        onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.color = 'var(--text-primary)'; }}
                        onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.color = 'var(--text-secondary)'; }}
                    >
                        {isAdvancedOpen
                            ? <IconChevronDown size={15} stroke={2} />
                            : <IconChevronRight size={15} stroke={2} />}
                        Advanced Settings
                    </button>

                    {/* Accordion body — CSS Grid height animation, no max-height guessing */}
                    <div
                        id="advanced-settings-body"
                        style={{
                            display: 'grid',
                            gridTemplateRows: isAdvancedOpen ? '1fr' : '0fr',
                            transition: 'grid-template-rows 280ms ease-in-out',
                        }}
                    >
                        <div style={{ overflow: 'hidden' }}>
                            <div style={{ paddingTop: 20, display: 'flex', flexDirection: 'column', gap: 0 }}>

                                {/* ── Assistant ID (edit mode only) ─────────── */}
                                {isEditMode && editingAssistant?.data?.assistant?.definition?.assistantId && (
                                    <div style={fieldGroupStyle}>
                                        <label style={labelStyle}>Assistant ID</label>
                                        <div style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 8,
                                            background: 'var(--bg-app)',
                                            border: '1px solid var(--border-subtle)',
                                            borderRadius: 6,
                                            padding: '7px 10px',
                                        }}>
                                            <span style={{
                                                flex: 1,
                                                fontSize: 13,
                                                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                                                color: 'var(--text-secondary)',
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                                whiteSpace: 'nowrap',
                                                userSelect: 'all',
                                            }}>
                                                {editingAssistant.data.assistant.definition.assistantId}
                                            </span>
                                            <button
                                                type="button"
                                                aria-label="Copy assistant ID"
                                                onClick={() => {
                                                    navigator.clipboard.writeText(
                                                        editingAssistant!.data!.assistant!.definition!.assistantId as string
                                                    ).then(() => {
                                                        setCopiedAssistantId(true);
                                                        setTimeout(() => setCopiedAssistantId(false), 2000);
                                                    });
                                                }}
                                                style={{
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    flexShrink: 0,
                                                    width: 28,
                                                    height: 28,
                                                    background: 'none',
                                                    border: '1px solid var(--border-subtle)',
                                                    borderRadius: 5,
                                                    cursor: 'pointer',
                                                    color: copiedAssistantId ? 'var(--accent)' : 'var(--text-muted)',
                                                    transition: 'color 150ms, border-color 150ms',
                                                    padding: 0,
                                                }}
                                                onMouseEnter={(e) => {
                                                    if (!copiedAssistantId) {
                                                        (e.currentTarget as HTMLElement).style.color = 'var(--text-primary)';
                                                        (e.currentTarget as HTMLElement).style.borderColor = 'var(--text-muted)';
                                                    }
                                                }}
                                                onMouseLeave={(e) => {
                                                    if (!copiedAssistantId) {
                                                        (e.currentTarget as HTMLElement).style.color = 'var(--text-muted)';
                                                        (e.currentTarget as HTMLElement).style.borderColor = 'var(--border-subtle)';
                                                    }
                                                }}
                                            >
                                                {copiedAssistantId
                                                    ? <IconCheck size={14} stroke={2.5} />
                                                    : <IconCopy size={14} stroke={1.75} />}
                                            </button>
                                        </div>
                                        <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '4px 0 0' }}>
                                            Unique identifier for this assistant. Use it to reference the assistant via the API.
                                        </p>
                                    </div>
                                )}

                                {/* ── Tags ──────────────────────────────────── */}
                                <div style={fieldGroupStyle}>
                                    <label htmlFor="ast-creation-tags" style={labelStyle}>Tags</label>
                                    <input
                                        id="ast-creation-tags"
                                        className={builderChanged('tags')}
                                        type="text"
                                        value={tags}
                                        onChange={(e) => setTags(e.target.value)}
                                        placeholder="research, writing, code (comma-separated)"
                                        style={inputStyle}
                                        onFocus={(e) => { e.target.style.borderColor = 'var(--accent)'; }}
                                        onBlur={(e) => { e.target.style.borderColor = 'var(--border-subtle)'; }}
                                    />
                                    <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '4px 0 0' }}>
                                        Comma-separated tags that help categorize and find this assistant.
                                    </p>
                                </div>

                                {/* ── Conversation Tags ─────────────────────── */}
                                <div style={fieldGroupStyle}>
                                    <label htmlFor="ast-creation-conv-tags" style={labelStyle}>Conversation Tags</label>
                                    <input
                                        id="ast-creation-conv-tags"
                                        className={builderChanged('conversationTags')}
                                        type="text"
                                        value={conversationTags}
                                        onChange={(e) => setConversationTags(e.target.value)}
                                        placeholder="project-x, support (comma-separated)"
                                        style={inputStyle}
                                        onFocus={(e) => { e.target.style.borderColor = 'var(--accent)'; }}
                                        onBlur={(e) => { e.target.style.borderColor = 'var(--border-subtle)'; }}
                                    />
                                    <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '4px 0 0' }}>
                                        Tags automatically applied to every conversation created with this assistant.
                                    </p>
                                </div>

                                {/* ── Assistant Type ────────────────────────── */}
                                {featureFlags.integrations && (
                                    <div style={fieldGroupStyle}>
                                        <label htmlFor="ast-ops-language" style={labelStyle}>Assistant Type</label>
                                        <select
                                            id="ast-ops-language"
                                            value={baseWorkflowTemplateId ? 'v4' : opsLanguageVersion}
                                            onChange={(e) => setOpsLanguageVersion(e.target.value)}
                                            disabled={!!baseWorkflowTemplateId}
                                            title={baseWorkflowTemplateId ? 'This assistant is using a workflow template. You cannot change the assistant type.' : ''}
                                            style={{
                                                ...inputStyle,
                                                opacity: baseWorkflowTemplateId ? 0.45 : 1,
                                                cursor: baseWorkflowTemplateId ? 'not-allowed' : 'pointer',
                                            }}
                                        >
                                            {Object.entries(opLanguageOptionsMap(featureFlags)).map(([val, label]) => (
                                                <option key={val} value={val}>{label as string}</option>
                                            ))}
                                        </select>
                                        {baseWorkflowTemplateId && (
                                            <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '4px 0 0' }}>
                                                Locked to Agent (v4) because a workflow template is selected.
                                            </p>
                                        )}
                                    </div>
                                )}

                                {/* ── Allow Request Access ──────────────────── */}
                                <div
                                    style={{ ...fieldGroupStyle, cursor: 'pointer', userSelect: 'none' }}
                                    onClick={() => setAvailableOnRequest((v) => !v)}
                                >
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
                                        <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>
                                            Allow other users to request chat permissions for this assistant
                                        </span>
                                        <ToggleSwitch
                                            checked={availableOnRequest}
                                            onChange={setAvailableOnRequest}
                                            aria-label="Allow other users to request chat permissions for this assistant"
                                        />
                                    </div>
                                </div>

                                {/* ── Data Source Options ───────────────────── */}
                                <div style={fieldGroupStyle}>
                                    <p style={{ ...labelStyle, marginBottom: 10 }}>Data Source Options</p>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                        {VISIBLE_DATA_SOURCE_FLAGS.map((flag) => (
                                            <div
                                                key={flag.key}
                                                onClick={() => setDataSourceOptions((prev) => ({ ...prev, [flag.key]: !prev[flag.key] }))}
                                                style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, padding: '8px 0', cursor: 'pointer', userSelect: 'none' }}
                                            >
                                                <div style={{ flex: 1 }}>
                                                    <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>{flag.label}</span>
                                                    {flag.description && (
                                                        <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '3px 0 0' }}>{flag.description}</p>
                                                    )}
                                                </div>
                                                <ToggleSwitch
                                                    checked={!!dataSourceOptions[flag.key]}
                                                    onChange={(val) => setDataSourceOptions((prev) => ({ ...prev, [flag.key]: val }))}
                                                    aria-label={flag.label}
                                                />
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                {/* ── Message Options ───────────────────────── */}
                                <div style={fieldGroupStyle}>
                                    <p style={{ ...labelStyle, marginBottom: 10 }}>Message Options</p>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                        {MESSAGE_OPTION_FLAGS.map((flag) => (
                                            <div
                                                key={flag.key}
                                                onClick={() => setMessageOptions((prev) => ({ ...prev, [flag.key]: !prev[flag.key] }))}
                                                style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, padding: '8px 0', cursor: 'pointer', userSelect: 'none' }}
                                            >
                                                <div style={{ flex: 1 }}>
                                                    <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>{flag.label}</span>
                                                    {flag.description && (
                                                        <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '3px 0 0' }}>{flag.description}</p>
                                                    )}
                                                </div>
                                                <ToggleSwitch
                                                    checked={!!messageOptions[flag.key]}
                                                    onChange={(val) => setMessageOptions((prev) => ({ ...prev, [flag.key]: val }))}
                                                    aria-label={flag.label}
                                                />
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                {/* ── Feature Options (conditional) ────────── */}
                                {Object.keys(featureOptions).length > 0 && (
                                    <div style={fieldGroupStyle}>
                                        <p style={{ ...labelStyle, marginBottom: 10 }}>Feature Options</p>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                            {FEATURE_OPTION_FLAGS.filter((f) => f.key in featureOptions).map((flag) => (
                                                <div
                                                    key={flag.key}
                                                    onClick={() => setFeatureOptions((prev) => ({ ...prev, [flag.key]: !prev[flag.key] }))}
                                                    style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, padding: '8px 0', cursor: 'pointer', userSelect: 'none' }}
                                                >
                                                    <div style={{ flex: 1 }}>
                                                        <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>{flag.label}</span>
                                                        {flag.description && (
                                                            <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '3px 0 0' }}>{flag.description}</p>
                                                        )}
                                                    </div>
                                                    <ToggleSwitch
                                                        checked={!!featureOptions[flag.key]}
                                                        onChange={(val) => setFeatureOptions((prev) => ({ ...prev, [flag.key]: val }))}
                                                        aria-label={flag.label}
                                                    />
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {/* ── API Options (conditional) ─────────────── */}
                                {featureFlags.assistantApis && Object.keys(apiOptions).length > 0 && (
                                    <div style={fieldGroupStyle}>
                                        <p style={{ ...labelStyle, marginBottom: 10 }}>API Options</p>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                            {API_OPTION_FLAGS.filter((f) => f.key in apiOptions).map((flag) => (
                                                <div
                                                    key={flag.key}
                                                    onClick={() => setApiOptions((prev) => ({ ...prev, [flag.key]: !prev[flag.key] }))}
                                                    style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, padding: '8px 0', cursor: 'pointer', userSelect: 'none' }}
                                                >
                                                    <div style={{ flex: 1 }}>
                                                        <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>{flag.label}</span>
                                                        {flag.description && (
                                                            <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '3px 0 0' }}>{flag.description}</p>
                                                        )}
                                                    </div>
                                                    <ToggleSwitch
                                                        checked={!!apiOptions[flag.key]}
                                                        onChange={(val) => setApiOptions((prev) => ({ ...prev, [flag.key]: val }))}
                                                        aria-label={flag.label}
                                                    />
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {/* ── Email Events (gated, non-collaborative) ─ */}
                                {featureFlags.assistantEmailEvents && accessType !== 'collaborative' && (
                                    <div style={fieldGroupStyle}>
                                        <AssistantEmailEventsPanel
                                            assistantId={undefined}
                                            initialEmailEventTag={undefined}
                                            enableEmailEvents={enableEmailEvents}
                                            setEnableEmailEvents={setEnableEmailEvents}
                                            disableEdit={false}
                                            assistantName={name || 'New Assistant'}
                                            emailEventTag={emailEventTag}
                                            setEmailEventTag={setEmailEventTag}
                                            emailEventTemplate={emailEventTemplate}
                                            setEmailEventTemplate={setEmailEventTemplate}
                                            isTagAvailable={isEmailTagAvailable}
                                            setIsTagAvailable={setIsEmailTagAvailable}
                                            isCheckingTag={isCheckingEmailTag}
                                            setIsCheckingTag={setIsCheckingEmailTag}
                                        />
                                    </div>
                                )}

                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Opening the group's settings replaces this editor, so unsaved edits would be lost. */}
            {isGroupEdit && editGroup && onManageGroup && (
                <ConfirmDialog
                    isOpen={confirmManageGroup}
                    variant="warning"
                    title="Open group settings?"
                    message={`This closes the editor and discards any changes you haven’t saved. You can reopen ${editingAssistant?.name ?? 'the assistant'} afterwards.`}
                    confirmLabel="Open group settings"
                    cancelLabel="Keep editing"
                    onCancel={() => setConfirmManageGroup(false)}
                    onConfirm={() => {
                        setConfirmManageGroup(false);
                        onManageGroup(editGroup);
                    }}
                />
            )}

            {/* Group <-> regular can't be saved in place — offer a prefilled copy instead. The card
                selection is unchanged until the user confirms; cancelling leaves the editor as it was. */}
            {isEditMode && pendingConversion && onRequestCopy && (() => {
                const copy = conversionDialogCopy(sourceIsGroup, pendingConversion);
                return (
                    <ConfirmDialog
                        isOpen
                        variant="neutral"
                        title={copy.title}
                        message={copy.message}
                        confirmLabel={copy.confirmLabel}
                        onCancel={() => setPendingConversion(null)}
                        onConfirm={() => {
                            const target = pendingConversion;
                            setPendingConversion(null);
                            onRequestCopy(editingAssistant!, target);
                        }}
                    />
                );
            })()}

            {/* AI builder: "Discard changes from the AI builder?" (portals to body). */}
            {builderAllowed && builderGuard.dialog}
        </CreationModalShell>
    );
};

export default NewUIAssistantCreationModal;
