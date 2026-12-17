/**
 * NewLibraryView — New UI full-pane view of the user's uploaded documents (Library).
 *
 * Replaces LibraryView.tsx's old DataSourcesTable (MantineReactTable) with the
 * same clean, token-driven list-row design used in NewAssistantsView.
 *
 * Data-fetching logic is adapted from DataSourcesTable.tsx (same service calls,
 * no changes to any service/util files).
 *
 * Design tokens: --bg-app, --bg-sidebar, --bg-raised, --bg-hover, --bg-active,
 *                --border-subtle, --text-primary, --text-secondary, --text-muted, --accent
 */

import React, {
    useContext, useEffect, useMemo, useRef, useState, useCallback
} from 'react';
import toast from 'react-hot-toast';
import {
    IconX,
    IconSearch,
    IconCloudUpload,
    IconDownload,
    IconTrash,
    IconRefresh,
    IconReload,
    IconLoader2,
    IconFile,
    IconFileTypePdf,
    IconFileTypeCsv,
    IconFileTypeDoc,
    IconFileTypeDocx,
    IconFileTypePng,
    IconFileTypeJpg,
    IconFileTypeXls,
    IconFileText,
    IconFileCode,
    IconFileSpreadsheet,
    IconMovie,
    IconAlertCircle,
    IconCheckbox,
    IconSquare,
    IconEye,
    IconPaperclip,
    IconLibrary,
    IconArrowUpRight,
    IconPencil,
    IconShare,
} from '@tabler/icons-react';
import type { Conversation } from '@/types/chat';
import HomeContext from '@/components/Home/home.context';
import { useDebouncedSearchTracking } from '@/components/NewUI/shared/UiAnalytics';
import {
    FileRecord, FileQuery, PageKey, queryUserFiles, setTags, renameFile
} from '@/services/fileService';
import {
    downloadDataSourceFile, deleteDatasourceFile, extractKey,
    getDocumentStatusConfig, getFileAction, startFileStatusPolling,
    startFileReprocessingWithPolling, disableSupportReprocess
} from '@/utils/app/files';
import { getMimeTypeFromExtension, mimeTypeToCommonName } from '@/utils/app/fileTypeTranslations';
import { embeddingDocumentStatus } from '@/services/adminService';
import { capitalize } from '@/utils/app/data';
import { handleFile } from '@/components/Chat/AttachFile';
import type { AttachedDocument } from '@/types/attacheddocument';
import AttachmentPreview from '@/components/NewUI/shared/AttachmentPreview';
import ArtifactPreviewModal from '@/components/NewUI/shared/ArtifactPreviewModal';
import ArtifactShareModal from '@/components/NewUI/shared/ArtifactShareModal';
import { canShareArtifact, sharedByLabel } from '@/components/NewUI/shared/artifactSharing';
import ConfirmDialog from '@/components/NewUI/shared/ConfirmDialog';
import NewUILoadingStatus from '@/components/NewUI/shared/NewUILoadingStatus';
import { SortableHeader } from '@/components/NewUI/shared/SortableHeader';
import { InfoTooltip } from '@/components/NewUI/shared/InfoTooltip';
import { UIAttachment, getAttachmentMime } from '@/components/NewUI/shared/attachmentTypes';
import {
    loadLibraryPreview,
    releaseAllLibraryPreviews,
} from '@/components/NewUI/shared/libraryPreview';
import {
    LIBRARY_SORT_INDEX, buildLibraryQuery, isAssistantRecord, libraryTypeLabel, sanitizePageKey,
} from '@/components/NewUI/shared/libraryQuery';
import { buildPromptWithInstruction } from '@/components/NewUI/shared/customInstructions';
import { DEFAULT_SYSTEM_PROMPT } from '@/utils/app/const';
import {
    artifactReadOwner,
    buildArtifactLibraryItems,
    formatArtifactCreated,
    hydrateArtifactLibraryItem,
    isOwnArtifact,
    renameArtifactInConversation,
    type ArtifactLibraryItem,
} from '@/components/NewUI/shared/artifactLibraryModel';
import {
    MAX_ARTIFACT_NAME_LENGTH,
    applyRenameToSavedArtifacts,
    findConversationArtifactGroup,
    normalizeArtifactName,
    renameArtifactsRemote,
    resolveArtifactRenameKeys,
} from '@/components/NewUI/shared/artifactRename';
import { getAllArtifacts, getArtifact, removeSharedArtifact } from '@/services/artifactsService';
import { DocLibraryRow, NewDocButtons, useLibraryDocs } from '@/components/NewUI/docs/DocsLibrarySection';
import { mergeDocsIntoArtifacts } from '@/components/NewUI/docs/docsLibraryModel';
import { isDocsEditorEnabled } from '@/components/NewUI/docs/docsFlag';

// ── Helpers ───────────────────────────────────────────────────────────────────
// sanitizePageKey / buildLibraryQuery live in shared/libraryQuery.ts so the
// assistant editor's library picker lists the same records the same way.

function formatDate(isoString: string): string {
    try {
        return new Date(isoString).toLocaleDateString('en-US', {
            month: 'short', day: 'numeric', year: 'numeric',
        });
    } catch {
        return '—';
    }
}

function formatTime(isoString: string): string {
    try {
        return new Date(isoString).toLocaleTimeString('en-US', {
            hour: 'numeric', minute: '2-digit', hour12: true,
        });
    } catch {
        return '';
    }
}

/** Return the byte count stored on a library record by the file service. */
function getFileBytes(file: FileRecord): number {
    const record = file as FileRecord & { size?: unknown; contentLength?: unknown; bytes?: unknown };
    const candidates = [
        record.size,
        record.contentLength,
        record.bytes,
        file.data?.size,
        file.data?.file_size,
        file.data?.fileSize,
        file.data?.bytes,
        file.data?.sizeBytes,
        file.data?.contentLength,
        file.data?.metadata?.size,
        file.data?.metadata?.file_size,
        file.data?.metadata?.fileSize,
        file.data?.metadata?.bytes,
        file.data?.metadata?.sizeBytes,
        file.data?.metadata?.contentLength,
    ];

    const value = candidates.find((candidate) => {
        const numeric = typeof candidate === 'string' ? Number(candidate) : candidate;
        return typeof numeric === 'number' && Number.isFinite(numeric) && numeric >= 0;
    });
    return typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : 0;
}

/** Return the appropriate Tabler file-type icon for a mime type. */
function FileTypeIcon({ mime, name = '', size = 18 }: { mime: string; name?: string; size?: number }) {
    const color = 'var(--text-muted)';
    const s = size;
    if (mime.startsWith('video/') || /\.(avi|m4v|mkv|mov|mp4|mpeg|mpg|webm|wmv)$/i.test(name)) {
        return <IconMovie size={s} style={{ color }} />;
    }
    if (!mime) return <IconFile size={s} style={{ color }} />;
    if (mime.includes('pdf')) return <IconFileTypePdf size={s} style={{ color }} />;
    if (mime.includes('csv')) return <IconFileTypeCsv size={s} style={{ color }} />;
    if (mime.includes('docx') || mime.includes('wordprocessingml'))
        return <IconFileTypeDocx size={s} style={{ color }} />;
    if (mime.includes('doc')) return <IconFileTypeDoc size={s} style={{ color }} />;
    if (mime.includes('png')) return <IconFileTypePng size={s} style={{ color }} />;
    if (mime.includes('jpg') || mime.includes('jpeg')) return <IconFileTypeJpg size={s} style={{ color }} />;
    if (mime.includes('xls') || mime.includes('spreadsheetml'))
        return <IconFileTypeXls size={s} style={{ color }} />;
    if (mime.includes('text/plain')) return <IconFileText size={s} style={{ color }} />;
    if (mime.includes('json') || mime.includes('xml') || mime.includes('html'))
        return <IconFileCode size={s} style={{ color }} />;
    if (mime.includes('sheet') || mime.includes('excel'))
        return <IconFileSpreadsheet size={s} style={{ color }} />;
    return <IconFile size={s} style={{ color }} />;
}

/** Status badge styled with new-UI tokens */
function StatusBadge({ status }: { status: string | undefined }) {
    if (!status) return null;
    const config = getDocumentStatusConfig(status);
    if (!config) return null;

    const statusMap: Record<string, { bg: string; fg: string; dot?: boolean }> = {
        completed:   { bg: 'var(--bg-raised)',  fg: 'var(--text-secondary)' },
        processing:  { bg: 'var(--warning-bg)',  fg: 'var(--warning-fg)', dot: true },
        starting:    { bg: 'rgba(80,120,200,0.15)', fg: '#6090D8', dot: true },
        failed:      { bg: 'rgba(200,60,60,0.15)',  fg: '#E05252', dot: true },
        terminated:  { bg: 'rgba(100,100,100,0.15)',fg: 'var(--text-muted)', dot: true },
        not_found:   { bg: 'transparent',          fg: 'var(--text-muted)' },
    };

    const style = statusMap[status] ?? { bg: 'var(--bg-raised)', fg: 'var(--text-muted)' };

    return (
        <span
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap"
            style={{ backgroundColor: style.bg, color: style.fg }}
        >
            {style.dot && (
                <span
                    className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                        status === 'processing' || status === 'starting' ? 'motion-safe:animate-pulse motion-reduce:animate-none' : ''
                    }`}
                    style={{ backgroundColor: style.fg }}
                />
            )}
            {config.text === '-----' ? '—' : capitalize(config.text)}
        </span>
    );
}

// ── Tag chip ──────────────────────────────────────────────────────────────────

function TagChip({ label }: { label: string }) {
    return (
        <span
            className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] whitespace-nowrap"
            style={{ backgroundColor: 'var(--bg-active)', color: 'var(--text-muted)' }}
        >
            {label}
        </span>
    );
}

// ── Empty state ───────────────────────────────────────────────────────────────

const EmptyState: React.FC<{ message: string; subMessage?: string; onUpload?: () => void }> = ({
    message, subMessage, onUpload,
}) => (
    <div className="flex flex-col items-center justify-center py-20 px-8 text-center">
        <IconCloudUpload size={36} className="mb-4 opacity-20" style={{ color: 'var(--text-muted)' }} />
        <p className="text-[14px] font-medium mb-1" style={{ color: 'var(--text-secondary)' }}>
            {message}
        </p>
        {subMessage && (
            <p className="text-[13px]" style={{ color: 'var(--text-muted)' }}>{subMessage}</p>
        )}
        {onUpload && (
            <button
                onClick={onUpload}
                className="mt-5 flex items-center gap-1.5 h-[34px] px-4 rounded-[8px] text-[13px] font-medium text-white transition-opacity hover:opacity-90"
                style={{ backgroundColor: 'var(--accent)' }}
            >
                <IconCloudUpload size={14} />
                Upload a file
            </button>
        )}
    </div>
);

// ── File row ─────────────────────────────────────────────────────────────────

interface FileRowProps {
    file: FileRecord & { commonType?: string };
    embeddingStatus: Record<string, string> & { metadata?: Record<string, any> } | null;
    fetchedKeys: Set<string>;
    pollingFiles: Set<string>;
    isDeleteMode: boolean;
    isSelected: boolean;
    onToggleSelect: () => void;
    onDownload: () => void;
    onDelete: () => void;
    onReprocess: () => void;
    onStatusRefresh: () => void;
    onAttachToConversation: () => void;
    onRename: (name: string) => Promise<boolean>;
    imagePreviewUrl?: string;
    onPreview: (originRect: DOMRect) => void;
}

const FileRow: React.FC<FileRowProps> = ({
    file,
    embeddingStatus,
    fetchedKeys,
    pollingFiles,
    isDeleteMode,
    isSelected,
    onToggleSelect,
    onDownload,
    onDelete,
    onReprocess,
    onStatusRefresh,
    onAttachToConversation,
    onRename,
    imagePreviewUrl,
    onPreview,
}) => {
    const [hovered, setHovered] = useState(false);
    const [isRenaming, setIsRenaming] = useState(false);
    const [renameValue, setRenameValue] = useState(file.name);
    const [isSavingRename, setIsSavingRename] = useState(false);
    const extensionMatch = file.name.match(/(\.[^./\\]+)$/);
    const fileExtension = extensionMatch?.[1] ?? '';
    const editableName = fileExtension ? file.name.slice(0, -fileExtension.length) : file.name;
    const renameInputRef = useRef<HTMLInputElement>(null);
    const key = extractKey(file);
    const status = embeddingStatus?.[key];
    const isPolling = pollingFiles.has(file.id);
    const hasFetched = fetchedKeys.has(key);
    // "Chat Only" (not_found) files were never meant to be embedded, so there is nothing to refresh or regenerate.
    const action = hasFetched && status && status !== 'not_found' ? getFileAction(file.createdAt, status, embeddingStatus?.metadata?.[key]) : null;
    const canReprocess = !disableSupportReprocess(file.type);

    useEffect(() => {
        if (!isRenaming) return;
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
    }, [isRenaming]);

    const commitRename = async () => {
        const nextStem = renameValue.trim();
        const nextName = nextStem ? `${nextStem}${fileExtension}` : '';
        if (!nextName || nextName === file.name) {
            setRenameValue(editableName);
            setIsRenaming(false);
            return;
        }
        setIsSavingRename(true);
        try {
            if (await onRename(nextName)) setIsRenaming(false);
        } finally {
            setIsSavingRename(false);
        }
    };

    return (
        <div
            className="group flex items-center gap-3 px-4 py-2.5 rounded-[8px] transition-colors duration-100 cursor-default"
            style={{ backgroundColor: hovered ? 'var(--bg-hover)' : 'transparent' }}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
        >
            {/* Select checkbox (delete mode) */}
            {isDeleteMode && (
                <button
                    className="flex-shrink-0 flex items-center justify-center w-5 h-5"
                    onClick={(e) => { e.stopPropagation(); onToggleSelect(); }}
                    title={isSelected ? 'Deselect' : 'Select'}
                >
                    {isSelected
                        ? <IconCheckbox size={18} style={{ color: 'var(--accent)' }} />
                        : <IconSquare size={18} style={{ color: 'var(--text-muted)' }} />
                    }
                </button>
            )}

            {/* File type tile / image preview */}
            <div
                className="group/file-tile relative flex-shrink-0 flex items-center justify-center w-9 h-9 rounded-[8px] overflow-hidden"
                style={{ backgroundColor: 'var(--bg-raised)' }}
            >
                {imagePreviewUrl ? (
                    <img src={imagePreviewUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                    <FileTypeIcon mime={file.type} name={file.name} size={16} />
                )}
                <button
                    type="button"
                    aria-label={'Preview ' + file.name}
                    title="Preview"
                    onClick={(e) => {
                        e.stopPropagation();
                        onPreview(e.currentTarget.parentElement?.getBoundingClientRect() ?? new DOMRect());
                    }}
                    className="absolute inset-0 flex items-center justify-center opacity-0 pointer-events-none group-hover/file-tile:opacity-100 group-hover/file-tile:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto transition-opacity duration-100"
                    style={{ backgroundColor: 'rgba(0, 0, 0, 0.48)', color: 'white' }}
                >
                    <IconEye size={17} strokeWidth={2} />
                </button>
            </div>

            {/* Name + tags */}
            <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1 min-w-0">
                    {isRenaming ? (
                        <>
                            <input
                                ref={renameInputRef}
                                value={renameValue}
                                onChange={(event) => setRenameValue(event.target.value)}
                                disabled={isSavingRename}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                        event.preventDefault();
                                        void commitRename();
                                    }
                                    if (event.key === 'Escape') {
                                        setRenameValue(editableName);
                                        setIsRenaming(false);
                                    }
                                }}
                                aria-label={'Rename ' + file.name}
                                placeholder={fileExtension ? editableName : undefined}
                                className="min-w-0 flex-1 rounded-[4px] border px-1 text-[13px] font-medium focus:outline-none focus-visible:ring-2"
                                style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--bg-app)', color: 'var(--text-primary)' }}
                            />
                            <div className="flex items-center gap-1 flex-shrink-0">
                                <button type="button" disabled={isSavingRename} aria-label="Save filename" title="Save" onMouseDown={(event) => event.preventDefault()} onClick={() => void commitRename()} className="flex items-center justify-center h-6 px-2 rounded-[5px] text-[11px] font-medium disabled:opacity-50" style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}>
                                    {isSavingRename ? <IconLoader2 size={12} className="motion-safe:animate-spin motion-reduce:animate-none" /> : 'Save'}
                                </button>
                                <button type="button" disabled={isSavingRename} aria-label="Cancel rename" title="Cancel" onMouseDown={(event) => event.preventDefault()} onClick={() => { setRenameValue(editableName); setIsRenaming(false); }} className="flex items-center justify-center h-6 px-2 rounded-[5px] text-[11px] font-medium disabled:opacity-50" style={{ color: 'var(--text-secondary)', backgroundColor: 'var(--bg-hover)' }}>
                                    Cancel
                                </button>
                            </div>
                        </>
                    ) : (
                        <p className="text-[13px] font-medium truncate" style={{ color: 'var(--text-primary)' }} title={file.name}>
                            {file.name}
                        </p>
                    )}
                    {!isRenaming && !isDeleteMode && (
                        <button
                            type="button"
                            aria-label={'Rename ' + file.name}
                            title="Rename"
                            onClick={(event) => {
                                event.stopPropagation();
                                setRenameValue(editableName);
                                setIsRenaming(true);
                            }}
                            className="flex-shrink-0 flex items-center justify-center h-5 w-5 rounded-[4px] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto"
                            style={{ color: 'var(--text-muted)' }}
                        >
                            <IconPencil size={13} />
                        </button>
                    )}
                </div>
                {file.tags && file.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-0.5">
                        {file.tags.slice(0, 4).map((tag) => (
                            <TagChip key={tag} label={tag} />
                        ))}
                        {file.tags.length > 4 && (
                            <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                +{file.tags.length - 4}
                            </span>
                        )}
                    </div>
                )}
            </div>

            {/* Type label */}
            <span
                className="hidden sm:block text-[12px] w-[80px] text-right flex-shrink-0"
                style={{ color: 'var(--text-muted)' }}
            >
                {file.commonType || (file.type ? file.type.slice(0, 12) : '—')}
            </span>

            {/* Date */}
            <span
                className="hidden md:block text-[12px] w-[90px] text-right flex-shrink-0"
                style={{ color: 'var(--text-muted)' }}
                title={formatDate(file.createdAt) + ' ' + formatTime(file.createdAt)}
            >
                {formatDate(file.createdAt)}
            </span>

            {/* Status */}
            <div className="flex items-center gap-1 w-[100px] justify-end flex-shrink-0">
                {!hasFetched ? (
                    <IconLoader2 size={14} className="motion-safe:animate-spin motion-reduce:animate-none" style={{ color: 'var(--text-muted)' }} />
                ) : (
                    <StatusBadge status={status} />
                )}
                {/* Polling spinner */}
                {isPolling && (
                    <IconLoader2 size={13} className="motion-safe:animate-spin motion-reduce:animate-none ml-1" style={{ color: 'var(--text-muted)' }} />
                )}
                {/* Action buttons (refresh / reprocess) */}
                {!isPolling && hasFetched && canReprocess && action === 'refresh' && (
                   <button
                        type="button"
                        aria-label={'Refresh status for ' + file.name}
                       onClick={(e) => { e.stopPropagation(); onStatusRefresh(); }}
                        className="flex items-center justify-center h-5 w-5 rounded-[4px] transition-colors"
                        style={{ color: 'var(--text-muted)' }}
                        onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.color = '#6090D8'; }}
                        onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.color = 'var(--text-muted)'; }}
                        title="Check status update"
                    >
                        <IconRefresh size={13} />
                    </button>
                )}
                {!isPolling && hasFetched && canReprocess && action === 'reprocess' && (
                   <button
                        type="button"
                        aria-label={'Regenerate embeddings for ' + file.name}
                       onClick={(e) => {
                            e.stopPropagation();
                            if (confirm('Regenerate text extraction and embeddings for this file?')) {
                                onReprocess();
                            }
                        }}
                        className="flex items-center justify-center h-5 w-5 rounded-[4px] transition-colors"
                        style={{ color: 'var(--text-muted)' }}
                        onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.color = '#E8A030'; }}
                        onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.color = 'var(--text-muted)'; }}
                        title="Regenerate embeddings"
                    >
                        <IconReload size={13} />
                    </button>
                )}
            </div>

            {/* Hover actions */}
            <div
                className={`flex items-center gap-1 transition-opacity duration-100 focus-within:opacity-100 focus-within:pointer-events-auto ${
                    hovered && !isDeleteMode ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`}
                onClick={(e) => e.stopPropagation()}
            >
               <button
                    type="button"
                    aria-label={'Download ' + file.name}
                   className="flex items-center justify-center h-[28px] w-[28px] rounded-[6px] transition-colors"
                    style={{ color: 'var(--text-muted)' }}
                    onMouseEnter={(e) => {
                        (e.currentTarget as HTMLElement).style.backgroundColor = 'var(--bg-active)';
                        (e.currentTarget as HTMLElement).style.color = 'var(--text-primary)';
                    }}
                    onMouseLeave={(e) => {
                        (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
                        (e.currentTarget as HTMLElement).style.color = 'var(--text-muted)';
                    }}
                    onClick={onDownload}
                    title="Download"
                >
                    <IconDownload size={14} />
                </button>
               <button
                    type="button"
                   className="flex items-center justify-center h-[28px] w-[28px] rounded-[6px] transition-colors"
                    style={{ color: 'var(--text-muted)' }}
                    onMouseEnter={(e) => {
                        (e.currentTarget as HTMLElement).style.backgroundColor = 'var(--bg-active)';
                        (e.currentTarget as HTMLElement).style.color = 'var(--text-primary)';
                    }}
                    onMouseLeave={(e) => {
                        (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
                        (e.currentTarget as HTMLElement).style.color = 'var(--text-muted)';
                    }}
                    onClick={onAttachToConversation}
                    title="Attach to new conversation"
                    aria-label={'Attach ' + file.name + ' to a new conversation'}
                >
                    <IconPaperclip size={14} />
                </button>
               <button
                    type="button"
                    aria-label={'Delete ' + file.name}
                   className="flex items-center justify-center h-[28px] w-[28px] rounded-[6px] transition-colors"
                    style={{ color: 'var(--text-muted)' }}
                    onMouseEnter={(e) => {
                        (e.currentTarget as HTMLElement).style.backgroundColor = 'var(--bg-active)';
                        (e.currentTarget as HTMLElement).style.color = '#E05252';
                    }}
                    onMouseLeave={(e) => {
                        (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
                        (e.currentTarget as HTMLElement).style.color = 'var(--text-muted)';
                    }}
                    onClick={onDelete}
                    title="Delete"
                >
                    <IconTrash size={14} />
                </button>
            </div>
        </div>
    );
};

// Column headers are rendered by the shared SortableHeader component.

type LibrarySortKey = 'name' | 'type' | 'createdAt' | 'status';

const SORT_ACTION_WIDTH = 92;

// ── Artifact row (Artifacts tab) ────────────────────────────────────────────

const ArtifactLibraryRow: React.FC<{
    item: ArtifactLibraryItem;
    sourceLabel: string;
    busy: boolean;
    onView: () => void;
    onChat: () => void;
    onRename: (name: string) => Promise<boolean>;
    /** Owned, shareable rows only. */
    onShare?: () => void;
    /** Rows someone shared with you: who, and a way to drop it from your list. */
    sharedLabel?: string;
    onRemoveShared?: () => void;
}> = ({ item, sourceLabel, busy, onView, onChat, onRename, onShare, sharedLabel, onRemoveShared }) => {
    const isShared = Boolean(sharedLabel);
    const [isRenaming, setIsRenaming] = useState(false);
    const [draft, setDraft] = useState(item.name);
    const [isSaving, setIsSaving] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    // Enter/Save and the resulting blur must not both commit.
    const savingRef = useRef(false);

    useEffect(() => {
        if (!isRenaming) return;
        inputRef.current?.focus();
        inputRef.current?.select();
    }, [isRenaming]);

    const cancel = () => {
        if (savingRef.current) return;
        setDraft(item.name);
        setIsRenaming(false);
    };

    const commit = async () => {
        if (savingRef.current) return;
        const next = normalizeArtifactName(draft);
        if (!next || next === item.name) {
            cancel();
            return;
        }
        savingRef.current = true;
        setIsSaving(true);
        try {
            if (await onRename(next)) setIsRenaming(false);
        } finally {
            savingRef.current = false;
            setIsSaving(false);
        }
    };

    const buttonStyle = { color: 'var(--text-secondary)', borderColor: 'var(--border-subtle)' };
    const createdLabel = formatArtifactCreated(item.created);

    return (
        <div className="group flex items-center gap-3 rounded-[9px] border px-4 py-3" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-raised)' }}>
            <div className="h-9 w-9 flex-shrink-0 flex items-center justify-center rounded-[8px]" style={{ color: 'var(--accent)', backgroundColor: 'var(--bg-active)' }}><IconLibrary size={17} /></div>
            <div className="min-w-0 flex-1">
                {isRenaming ? (
                    <div className="flex items-center gap-1 min-w-0">
                        <input
                            ref={inputRef}
                            value={draft}
                            maxLength={MAX_ARTIFACT_NAME_LENGTH}
                            disabled={isSaving}
                            onChange={(event) => setDraft(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                    event.preventDefault();
                                    void commit();
                                }
                                if (event.key === 'Escape') cancel();
                            }}
                            aria-label={'Rename ' + item.name}
                            className="min-w-0 flex-1 rounded-[4px] border px-1 text-[13px] font-medium focus:outline-none focus-visible:ring-2"
                            style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--bg-app)', color: 'var(--text-primary)' }}
                        />
                        <button type="button" disabled={isSaving} aria-label="Save artifact name" title="Save" onMouseDown={(event) => event.preventDefault()} onClick={() => void commit()} className="flex items-center justify-center h-6 px-2 rounded-[5px] text-[12px] font-medium disabled:opacity-60" style={{ color: 'var(--accent-fg)', backgroundColor: 'var(--accent)' }}>
                            {isSaving ? <IconLoader2 size={12} className="motion-safe:animate-spin motion-reduce:animate-none" /> : 'Save'}
                        </button>
                        <button type="button" disabled={isSaving} aria-label="Cancel rename" title="Cancel" onMouseDown={(event) => event.preventDefault()} onClick={cancel} className="flex items-center justify-center h-6 px-2 rounded-[5px] border text-[12px] disabled:opacity-60" style={buttonStyle}>
                            Cancel
                        </button>
                    </div>
                ) : (
                    <div className="flex items-center gap-1 min-w-0">
                        <p className="truncate text-[13px] font-medium" style={{ color: 'var(--text-primary)' }} title={item.name}>{item.name}</p>
                        {!isShared && <button
                            type="button"
                            aria-label={'Rename ' + item.name}
                            title="Rename (applies to all versions)"
                            onClick={() => { setDraft(item.name); setIsRenaming(true); }}
                            className="flex-shrink-0 flex items-center justify-center h-5 w-5 rounded-[4px] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto"
                            style={{ color: 'var(--text-muted)' }}
                        >
                            <IconPencil size={13} />
                        </button>}
                    </div>
                )}
                <p className="truncate text-[12px] mt-0.5" style={{ color: 'var(--text-muted)' }} title={isShared && item.artifact.shareMessage ? item.artifact.shareMessage : undefined}>{item.nuiType} · v{item.artifact.version}{item.versions.length > 1 ? ` · ${item.versions.length} versions` : ''}{isShared ? ` · ${sharedLabel}` : sourceLabel ? ` · ${sourceLabel}` : ''}</p>
            </div>
            {createdLabel && (
                <time dateTime={createdLabel.iso} title={createdLabel.title} data-new-ui-artifact-created="true" className="flex-shrink-0 w-[92px] text-right leading-tight">
                    <span className="block text-[12px]" style={{ color: 'var(--text-secondary)' }}>{createdLabel.date}</span>
                    {createdLabel.time && <span className="block text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>{createdLabel.time}</span>}
                </time>
            )}
            {onShare && <button type="button" disabled={busy} onClick={onShare} aria-label={'Share ' + item.name} title="Share" className="inline-flex items-center justify-center h-8 w-8 rounded-[7px] border disabled:opacity-60" style={buttonStyle}><IconShare size={14} /></button>}
            <button type="button" disabled={busy} onClick={onView} className="inline-flex items-center gap-1 h-8 px-2.5 rounded-[7px] text-[12px] border disabled:opacity-60" style={buttonStyle}>{busy ? <IconLoader2 size={14} className="motion-safe:animate-spin motion-reduce:animate-none" /> : <IconEye size={14} />} View</button>
            {isShared
                ? onRemoveShared && <button type="button" disabled={busy} onClick={onRemoveShared} aria-label={'Remove ' + item.name + ' from your Library'} className="inline-flex items-center gap-1 h-8 px-2.5 rounded-[7px] text-[12px] border disabled:opacity-60" style={buttonStyle}><IconX size={14} /> Remove</button>
                : <button type="button" disabled={busy} onClick={onChat} className="inline-flex items-center gap-1 h-8 px-2.5 rounded-[7px] text-[12px] disabled:opacity-40" style={{ color: 'var(--accent-fg)', backgroundColor: 'var(--accent)' }}><IconArrowUpRight size={14} /> Chat</button>}
        </div>
    );
};

// ── Main component ────────────────────────────────────────────────────────────

export const NewLibraryView: React.FC = () => {
    const {
        state: { featureFlags, artifacts: savedArtifacts, conversations, selectedConversation, selectedArtifacts },
        dispatch,
        setLoadingMessage,
        getCompleteConversation,
        handleUpdateConversation,
        handleUpdateSelectedConversation,
        handleNewConversation,
        handleSelectConversation,
    } = useContext(HomeContext);

    // ── Data state ─────────────────────────────────────────────────────────────
    const [data, setData] = useState<(FileRecord & { commonType?: string })[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [isRefetching, setIsRefetching] = useState(false);
    const [isError, setIsError] = useState(false);
    const [refreshKey, setRefreshKey] = useState(0);
    const [libraryMode, setLibraryMode] = useState<'files' | 'artifacts'>('files');
    const [artifactsLoading, setArtifactsLoading] = useState(false);
    const [viewLoadingKey, setViewLoadingKey] = useState<string | null>(null);
    const [previewArtifact, setPreviewArtifact] = useState<ArtifactLibraryItem | null>(null);
    const [shareArtifactItem, setShareArtifactItem] = useState<ArtifactLibraryItem | null>(null);
    const [artifactScope, setArtifactScope] = useState<'mine' | 'shared'>('mine');
    const [removeSharedTarget, setRemoveSharedTarget] = useState<ArtifactLibraryItem | null>(null);
    const artifactOpenFrameRef = useRef<number | null>(null);
    const requestArtifactPanelOpen = useCallback((artifactIndex: number) => {
        if (artifactOpenFrameRef.current !== null) window.cancelAnimationFrame(artifactOpenFrameRef.current);
        let frames = 0;
        const tryOpen = () => {
            // Chat renders the legacy artifact panel only after its open state changes.
            // Wait for the New UI shell, then ArtifactPanelLayer handles panel injection.
            if (document.querySelector('.new-ui-chat-shell')) {
                window.dispatchEvent(new CustomEvent('openArtifactsTrigger', {
                    detail: { isOpen: true, artifactIndex },
                }));
                artifactOpenFrameRef.current = null;
                return;
            }
            if (frames++ < 90) artifactOpenFrameRef.current = window.requestAnimationFrame(tryOpen);
            else artifactOpenFrameRef.current = null;
        };
        artifactOpenFrameRef.current = window.requestAnimationFrame(tryOpen);
    }, []);
    useEffect(() => () => {
        if (artifactOpenFrameRef.current !== null) window.cancelAnimationFrame(artifactOpenFrameRef.current);
    }, []);
    const artifactConversations = useMemo(() => {
        const all = selectedConversation ? [selectedConversation, ...conversations] : conversations;
        return Array.from(new Map(all.map((conversation) => [conversation.id, conversation])).values());
    }, [selectedConversation, conversations]);
    const allArtifactItems = useMemo(() => buildArtifactLibraryItems(savedArtifacts, artifactConversations), [savedArtifacts, artifactConversations]);
    const sharedArtifactCount = useMemo(() => allArtifactItems.filter((item) => !isOwnArtifact(item.artifact)).length, [allArtifactItems]);
    const artifactItems = useMemo(
        () => allArtifactItems.filter((item) => (artifactScope === 'shared') !== isOwnArtifact(item.artifact)),
        [allArtifactItems, artifactScope],
    );

    // Pagination
    const [pageIndex, setPageIndex] = useState(0);
    const [pageKeys, setPageKeys] = useState<PageKey[]>([]);
    const pageKeysRef = useRef<PageKey[]>([]);
    const [hasMore, setHasMore] = useState(false);
    const PAGE_SIZE = 50;

    // Embedding status
    const [embeddingStatus, setEmbeddingStatus] = useState<Record<string, string> & { metadata?: Record<string, any> } | null>(null);
    const [isLoadingStatus, setIsLoadingStatus] = useState(false);
    const fetchedStatusKeys = useRef<Set<string>>(new Set());
    const [pollingFiles, setPollingFiles] = useState<Set<string>>(new Set());

    // Delete mode
    const [isDeleteMode, setIsDeleteMode] = useState(false);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [deleteTarget, setDeleteTarget] = useState<FileRecord | null>(null);
    const [isDeleting, setIsDeleting] = useState(false);
    // Remembers the count in-flight so the loading message stays correct even
    // after selectedIds is cleared mid-deletion.
    const [deletingCount, setDeletingCount] = useState(0);

    // Search
    const [search, setSearch] = useState('');
    // Word / Excel / PowerPoint docs live in the docs service but show up here as your own artifacts.
    const docsEnabled = isDocsEditorEnabled(featureFlags);
    const libraryDocs = useLibraryDocs(docsEnabled);
    const artifactEntries = useMemo(
        () => mergeDocsIntoArtifacts(
            artifactItems,
            docsEnabled && artifactScope === 'mine' ? libraryDocs.docs ?? [] : [],
            (item) => (item.created ? { ms: item.created.ms, exact: item.created.hasTime } : undefined),
        ),
        [artifactItems, docsEnabled, artifactScope, libraryDocs.docs],
    );
    const [committedSearch, setCommittedSearch] = useState('');
    useDebouncedSearchTracking(committedSearch, 'Library Searched', undefined, 0);
    const searchRef = useRef<HTMLInputElement>(null);
    const [sort, setSort] = useState<{ key: LibrarySortKey; direction: 'asc' | 'desc' }>({
        key: 'createdAt',
        direction: 'desc',
    });

    // Upload
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [uploading, setUploading] = useState(false);
    const [imagePreviewUrls, setImagePreviewUrls] = useState<Record<string, string>>({});
    const [previewBytes, setPreviewBytes] = useState<Record<string, number>>({});
    const [previewAttachment, setPreviewAttachment] = useState<UIAttachment | null>(null);
    const [previewOriginRect, setPreviewOriginRect] = useState<DOMRect | undefined>(undefined);

    // ── Fetch ──────────────────────────────────────────────────────────────────

    const fetchPage = useCallback(async (newSearch: string, newPageIndex: number, keys: PageKey[]) => {
        if (!data.length) setIsLoading(true);
        else setIsRefetching(true);

        try {
            const pageKeyIndex = newPageIndex - 1;
            const SORT_INDEX = LIBRARY_SORT_INDEX;
            const query: FileQuery = buildLibraryQuery({
                pageSize: PAGE_SIZE,
                search: newSearch,
                pageKey: pageKeyIndex >= 0 ? keys[pageKeyIndex] : null,
            });

            const result = await queryUserFiles(query, null);

            if (!result.success || !result.data) {
                setIsError(true);
                return;
            }

            const items: (FileRecord & { commonType?: string })[] = (result.data.items || [])
                .filter((f: FileRecord) => !isAssistantRecord(f))
                .map((f: FileRecord) => ({ ...f, commonType: libraryTypeLabel(f) }));

            setData(items);

            // Store the cursor already normalised so every later page request
            // sends a start key DynamoDB will accept.
            const nextKey = sanitizePageKey(result.data.pageKey, SORT_INDEX);
            setHasMore(!!nextKey);

            if ((pageKeyIndex >= keys.length - 1 || keys.length === 0) && nextKey) {
                setPageKeys((prev) => {
                    const updated = [...prev];
                    updated[newPageIndex] = nextKey;
                    pageKeysRef.current = updated;
                    return updated;
                });
            }

            setIsError(false);
        } catch (e) {
            console.error(e);
            setIsError(true);
        } finally {
            setIsLoading(false);
            setIsRefetching(false);
        }
    }, [data.length]);

    const refreshArtifacts = useCallback(async () => {
        setArtifactsLoading(true);
        try {
            const response = await getAllArtifacts();
            if (response.success) {
                dispatch({ field: 'artifacts', value: response.data || [] });
            } else {
                toast.error('Unable to load artifacts');
            }
        } catch {
            toast.error('Unable to load artifacts');
        } finally {
            setArtifactsLoading(false);
        }
    }, [dispatch]);

    useEffect(() => {
        if (libraryMode === 'artifacts') refreshArtifacts();
    }, [libraryMode, refreshArtifacts]);

    // Initial + refresh fetch
    useEffect(() => {
        setPageIndex(0);
        pageKeysRef.current = [];
        setPageKeys([]);
        fetchPage(committedSearch, 0, []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [committedSearch, refreshKey]);

    // Subsequent page fetches
    useEffect(() => {
        if (pageIndex === 0) return; // handled above
        fetchPage(committedSearch, pageIndex, pageKeys);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pageIndex]);

    // ── Embedding status ───────────────────────────────────────────────────────

    useEffect(() => {
        if (data.length === 0 || isLoadingStatus) return;

        const keys = data.map((f) => ({ key: extractKey(f), type: f.type })).filter((k) => k.key);
        const pendingKeys = keys.filter(({ key }) => !fetchedStatusKeys.current.has(key));
        if (!pendingKeys.length) return;
        setIsLoadingStatus(true);

        const CHUNK = 25;
        const chunks: typeof keys[] = [];
        for (let i = 0; i < pendingKeys.length; i += CHUNK) chunks.push(pendingKeys.slice(i, i + CHUNK));

        const promises = chunks.map((chunk) =>
            embeddingDocumentStatus(chunk)
                .then((resp) => {
                    if (resp?.success && resp?.data) {
                        setEmbeddingStatus((prev) => ({
                            ...prev,
                            ...resp.data,
                            ...(resp.metadata && { metadata: { ...prev?.metadata, ...resp.metadata } }),
                        }));
                    }
                    chunk.forEach((item) => fetchedStatusKeys.current.add(item.key));
                })
                .catch(() => { chunk.forEach((item) => fetchedStatusKeys.current.add(item.key)); })
        );

        Promise.allSettled(promises).finally(() => setIsLoadingStatus(false));
    }, [data, isLoadingStatus]);

    const sortedData = useMemo(() => {
        const direction = sort.direction === 'asc' ? 1 : -1;
        return [...data].sort((a, b) => {
            let comparison = 0;
            if (sort.key === 'name') {
                comparison = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
            } else if (sort.key === 'type') {
                const aType = a.commonType || a.type || '';
                const bType = b.commonType || b.type || '';
                comparison = aType.localeCompare(bType, undefined, { numeric: true, sensitivity: 'base' });
            } else if (sort.key === 'createdAt') {
                comparison = (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0);
            } else {
                const aStatus = embeddingStatus?.[extractKey(a)] || '';
                const bStatus = embeddingStatus?.[extractKey(b)] || '';
                comparison = aStatus.localeCompare(bStatus, undefined, { sensitivity: 'base' });
            }
            return comparison === 0 ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) : comparison * direction;
        });
    }, [data, embeddingStatus, sort]);

    const toggleSort = (key: LibrarySortKey) => {
        setSort((current) => current.key === key
            ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
            : { key, direction: key === 'createdAt' ? 'desc' : 'asc' });
    };

    const sortableHeader = (label: string, key: LibrarySortKey) => (
        <SortableHeader
            label={label}
            sortKey={key}
            activeKey={sort.key}
            direction={sort.direction}
            onSort={toggleSort}
        />
    );

    // Image previews are loaded only after the user explicitly clicks Preview.
    // Eagerly downloading every image in a 50-record page created one signed-URL
    // request plus one content request per image, and StrictMode could replay it.
    useEffect(() => () => {
        releaseAllLibraryPreviews();
    }, []);

    const handlePreview = async (file: FileRecord & { commonType?: string }, originRect: DOMRect) => {
        setPreviewOriginRect(originRect);
        const mime = getAttachmentMime(file.name, file.type);
        const isImage = mime.startsWith('image/');
        const isPdf = mime === 'application/pdf' || /\.pdf$/i.test(file.name);
        const isText = mime.startsWith('text/') || /\.(csv|tsv|json|xml|html?|md)$/i.test(file.name);
        const bytes = getFileBytes(file);
        const existingUrl = imagePreviewUrls[file.id];
        const knownBytes = previewBytes[file.id];
        const previewState = isImage || isText || isPdf
            ? (existingUrl ? 'available' : 'pending')
            : 'unsupported';

        setPreviewAttachment({
            id: file.id,
            kind: isImage ? 'image' : 'file',
            status: 'ready',
            name: file.name,
            ext: isImage ? null : (file.name.split('.').pop()?.toUpperCase() ?? null),
            bytes: knownBytes ?? bytes,
            mime: mime || 'application/octet-stream',
            previewUrl: existingUrl,
            thumbUrl: existingUrl,
            previewState,
        });

        if (existingUrl || (!isImage && !isText && !isPdf)) return;
        try {
            const result = await loadLibraryPreview({
                key: extractKey(file),
                kind: isPdf ? 'pdf' : isImage ? 'image' : 'text',
                mime,
            });
            const loadedBytes = result.bytes;
            setPreviewBytes((current) => ({ ...current, [file.id]: loadedBytes }));
                if (result.kind === 'image') {
                setImagePreviewUrls((current) => ({ ...current, [file.id]: result.objectUrl }));
            }
            setPreviewAttachment((current) => {
                if (!current) return current;
                if (result.kind === 'image' || result.kind === 'pdf') {
                    return {
                        ...current,
                        previewUrl: result.objectUrl,
                        thumbUrl: result.objectUrl,
                        bytes: loadedBytes,
                        previewState: 'available',
                    };
                }
                if (result.kind !== 'text') return current;
                return {
                    ...current,
                    bytes: loadedBytes,
                    bodyPreview: result.bodyPreview,
                    fullText: result.fullText,
                    lineCount: result.lineCount,
                    previewState: 'available',
                };
            });
        } catch {
            setPreviewAttachment((current) => current ? { ...current, previewState: 'failed' } : current);
        }
    };

    // ── Actions ────────────────────────────────────────────────────────────────

    const handleRefreshArtifacts = refreshArtifacts;

    const hydrateArtifactItem = useCallback(async (item: ArtifactLibraryItem) => {
        const lookupKey = item.artifact.key || item.artifact.artifactId;
        if (item.hasContent || !lookupKey) return item;
        const result = await getArtifact(lookupKey, artifactReadOwner(item.artifact));
        if (!result.success || !result.data) return item;
        return hydrateArtifactLibraryItem(item, result.data, artifactConversations);
    }, [artifactConversations]);

    const handleViewArtifact = useCallback(async (item: ArtifactLibraryItem) => {
        setViewLoadingKey(item.stableKey);
        try {
            const resolvedItem = await hydrateArtifactItem(item);
            if (!resolvedItem.hasContent) {
                toast.error('Unable to load artifact content');
                return;
            }
            setPreviewArtifact(resolvedItem);
        } catch {
            toast.error('Unable to open artifact preview');
        } finally {
            setViewLoadingKey(null);
        }
    }, [hydrateArtifactItem]);

    const confirmRemoveShared = useCallback(async () => {
        const item = removeSharedTarget;
        setRemoveSharedTarget(null);
        if (!item) return;
        const owner = item.artifact.sharedBy;
        const lineage = item.artifact.lineageId;
        if (!item.artifact.live || !owner || !lineage) {
            toast.error('Unable to remove this artifact');
            return;
        }
        const result = await removeSharedArtifact(owner, lineage);
        if (!result?.success) {
            toast.error(result?.message || 'Unable to remove this artifact');
            return;
        }
        const removed = new Set(item.versions.map((version) => version.artifact.key));
        dispatch({
            field: 'artifacts',
            value: (Array.isArray(savedArtifacts) ? savedArtifacts : []).filter(
                (entry: any) => !(entry?.sharedBy === owner && entry?.live && removed.has(entry?.key)),
            ),
        });
        toast.success('Removed from your Library');
    }, [dispatch, removeSharedTarget, savedArtifacts]);

    const handleChatArtifact = useCallback(async (item: ArtifactLibraryItem) => {
        setViewLoadingKey(item.stableKey);
        setPreviewArtifact(null);
        try {
            const resolvedItem = await hydrateArtifactItem(item);
            const sourceId = resolvedItem.source.conversationId;
            if (!sourceId) {
                toast.error('Source conversation unavailable for this artifact');
                return;
            }
            const source = resolvedItem.source.conversation ?? ({
                id: sourceId,
                name: 'Artifact conversation',
                messages: [],
                model: {} as any,
                folderId: null,
                isLocal: false,
            } as any);
            const versions = source.artifacts?.[resolvedItem.artifact.artifactId];
            const selectedVersions = versions?.length ? versions : resolvedItem.hasContent ? [resolvedItem.artifact] : [];
            if (!selectedVersions.length) {
                toast.error('Unable to load artifact content');
                return;
            }
            const requestedIndex = resolvedItem.source.versionIndex;
            const artifactIndex = requestedIndex !== undefined
                ? Math.min(requestedIndex, selectedVersions.length - 1)
                : selectedVersions.length - 1;
            await handleSelectConversation(source);
            dispatch({ field: 'page', value: 'chat' });
            dispatch({ field: 'selectedArtifacts', value: selectedVersions });
            requestArtifactPanelOpen(artifactIndex);
        } catch {
            toast.error('Unable to open artifact in chat');
        } finally {
            setViewLoadingKey(null);
        }
    }, [dispatch, handleSelectConversation, hydrateArtifactItem, requestArtifactPanelOpen]);

    /**
     * Renames every version of the artifact `item` belongs to. Saved records don't know
     * which chat they came from until hydrated, and the chat is what links the versions
     * together — so hydrate, find the artifact's version list in its source chat, then
     * rename all of those on the server in one call and mirror the name into the chat.
     */
    const handleRenameArtifact = useCallback(async (item: ArtifactLibraryItem, name: string): Promise<boolean> => {
        const ownKey = item.artifact.key;
        if (!ownKey) {
            toast.error('Unable to rename this artifact');
            return false;
        }
        const ref = { name: item.artifact.name, createdAt: item.artifact.createdAt, version: item.artifact.version };
        let conversation: Conversation | null = null;
        let group: ReturnType<typeof findConversationArtifactGroup> = null;
        try {
            const hydrated = await hydrateArtifactItem(item);
            if (hydrated.source.conversation) {
                conversation = (await getCompleteConversation(hydrated.source.conversation)) ?? null;
                group = findConversationArtifactGroup(conversation, ref);
            }
        } catch {
            // Without the source chat only this one record can be renamed.
        }

        // A stack grouped only by a shared title may hold unrelated artifacts, so its other
        // versions are renamed only when the source chat (above) confirms they belong.
        const stackKeys = item.groupedBy === 'lineage'
            ? item.versions
                .map((version) => version.artifact.key)
                .filter((key): key is string => Boolean(key))
            : [];
        const keys = Array.from(new Set([ownKey, ...stackKeys, ...resolveArtifactRenameKeys(savedArtifacts, group?.versions ?? [])]));
        const result = await renameArtifactsRemote(keys, name);
        if (!result.success) {
            toast.error(result.message || 'Unable to rename artifact');
            return false;
        }
        dispatch({ field: 'artifacts', value: applyRenameToSavedArtifacts(savedArtifacts, result.renamed, name) });

        if (conversation && group) {
            try {
                const renamed = renameArtifactInConversation(conversation, group.artifactId, undefined, name);
                if (selectedConversation?.id === conversation.id) {
                    handleUpdateSelectedConversation(renamed);
                    if (selectedArtifacts?.[0]?.artifactId === group.artifactId) {
                        dispatch({ field: 'selectedArtifacts', value: renamed.artifacts?.[group.artifactId] ?? selectedArtifacts });
                    }
                } else {
                    await handleUpdateConversation(conversation, { key: 'artifacts', value: renamed.artifacts });
                }
            } catch {
                // The rename itself succeeded; the chat's copy catches up the next time it is renamed.
                toast.error('Renamed, but the source chat could not be updated');
            }
        }
        toast.success(keys.length > 1 ? 'Artifact renamed (all versions)' : 'Artifact renamed');
        return true;
    }, [dispatch, getCompleteConversation, handleUpdateConversation, handleUpdateSelectedConversation, hydrateArtifactItem, savedArtifacts, selectedArtifacts, selectedConversation]);

    const handleDownload = (file: FileRecord & { commonType?: string }) => {
        downloadDataSourceFile({ id: file.id, name: file.name, type: file.type });
    };

    const handleRename = async (file: FileRecord & { commonType?: string }, name: string): Promise<boolean> => {
        try {
            const result = await renameFile(file.id, name);
            if (!result.success) throw new Error(result.message || 'Rename failed');
            setData((current) => current.map((entry) => entry.id === file.id ? { ...entry, name } : entry));
            toast.success('File renamed');
            return true;
        } catch {
            toast.error('Unable to rename file');
            return false;
        }
    };

    const handleAttachToConversation = (file: FileRecord & { commonType?: string }) => {
    const type = file.type || getMimeTypeFromExtension(file.name.split('.').pop()?.toLowerCase() || '') || 'application/octet-stream';
        const document: AttachedDocument = {
            id: file.id,
            name: file.name,
            raw: { size: getFileBytes(file) },
            type,
            data: null,
            key: extractKey(file),
            metadata: (file.data?.metadata || {}) as AttachedDocument['metadata'],
        };
        // Keep the handoff available while the new conversation is being
        // created and its composer mounts. The document is already uploaded,
        // so this is metadata only; the composer reuses its normal send path.
        if (typeof window !== 'undefined') {
            sessionStorage.setItem('amplify_pending_library_doc', JSON.stringify(document));
        }
        handleNewConversation({ prompt: buildPromptWithInstruction(DEFAULT_SYSTEM_PROMPT) });
    };

    const handleDelete = async (file: FileRecord) => {
        setDeleteTarget(file);
    };

    const confirmDelete = async () => {
        if (!deleteTarget) return;
        const file = deleteTarget;
        setDeleteTarget(null);
        setIsDeleting(true);
        try {
            // showToast=false: this view reports the outcome itself below, so the
            // helper's own toast/alert would show a duplicate message.
            const result = await deleteDatasourceFile({ id: file.id, name: file.name }, false);
            if (result.success) {
                // Remove the row in place. Cursors stay valid because a page
                // key only records a position in the index, so there is no need
                // to refetch the page and re-resolve previews/statuses.
                setData((current) => current.filter((item) => item.id !== file.id));
                toast.success('File deleted');
            } else {
                toast.error('Failed to delete file');
            }
        } finally {
            setIsDeleting(false);
        }
    };

    const handleBatchDelete = async () => {
        if (!selectedIds.size) return;
        const count = selectedIds.size;
        setDeletingCount(count);
        // Close the confirm dialog *before* awaiting so the loading overlay
        // (z-index 9999) isn't hidden behind the dialog (z-index 10000).
        setShowDeleteConfirm(false);
        setIsDeleting(true);
        try {
            const deletions = await Promise.all(
                Array.from(selectedIds).map((id) => {
                    const f = data.find((x) => x.id === id);
                    return deleteDatasourceFile({ id, name: f?.name }, false).then((result) => ({ id, result }));
                })
            );
            const failed = deletions.filter(({ result }) => !result.success);
            const successfulIds = new Set(deletions.filter(({ result }) => result.success).map(({ id }) => id));
            const ok = successfulIds.size;
            if (!failed.length) toast.success(`Deleted ${ok} file${ok !== 1 ? 's' : ''}`);
            else toast.error(`Deleted ${ok}, failed ${failed.length}`);
            setData((current) => current.filter((file) => !successfulIds.has(file.id)));
            setSelectedIds(new Set());
            setIsDeleteMode(false);
        } catch (e) {
            toast.error('Unexpected error during batch deletion');
        } finally {
            setIsDeleting(false);
        }
    };

    const handleReprocess = async (file: FileRecord) => {
        await startFileReprocessingWithPolling({
            key: extractKey(file),
            fileType: file.type,
            setPollingFiles,
            setEmbeddingStatus,
            setLoadingMessage,
        });
    };

    const handleStatusRefresh = (file: FileRecord) => {
        startFileStatusPolling({
            key: extractKey(file),
            fileType: file.type,
            setPollingFiles,
            setEmbeddingStatus,
        });
    };

    // ── Upload ─────────────────────────────────────────────────────────────────

    const handleUploadChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = e.target.files;
        if (!files || !files.length) return;
        setUploading(true);
        setLoadingMessage('Uploading file…');
        try {
            for (const file of Array.from(files)) {
                await handleFile(
                    file,
                    () => { /* onAttach — we'll refresh list */ },
                    () => {},
                    () => {},
                    () => {},
                    () => {},
                    featureFlags.uploadDocuments ?? false,
                    undefined,
                    false,
                    {},
                    []
                );
            }
            // Refresh after upload
            setRefreshKey((k) => k + 1);
        } finally {
            setUploading(false);
            setLoadingMessage('');
            if (fileInputRef.current) fileInputRef.current.value = '';
        }
    };

    // ── Search ─────────────────────────────────────────────────────────────────

    const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') setCommittedSearch(search);
        if (e.key === 'Escape') { setSearch(''); setCommittedSearch(''); }
    };

    // ── Select all ────────────────────────────────────────────────────────────

    const toggleSelectAll = () => {
        if (selectedIds.size === data.length) setSelectedIds(new Set());
        else setSelectedIds(new Set(data.map((f) => f.id)));
    };

    // ── Pagination ─────────────────────────────────────────────────────────────

    const loadNextPage = () => setPageIndex((i) => i + 1);
    const loadPrevPage = () => setPageIndex((i) => Math.max(0, i - 1));

    // ── Render ─────────────────────────────────────────────────────────────────

    return (
        <div
            className="flex flex-col h-full w-full overflow-hidden"
            style={{ backgroundColor: 'var(--bg-app)', fontFamily: 'Inter, sans-serif' }}
        >
            {/* ── Top bar ───────────────────────────────────────────────────── */}
            <div
                className="flex-shrink-0 flex items-center justify-between px-6 border-b"
                style={{
                    backgroundColor: 'var(--bg-sidebar)',
                    borderColor: 'var(--border-subtle)',
                    height: 56,
                }}
            >
                {/* Left: close + title */}
                <div className="flex items-center gap-3">
                    <button
                        onClick={() => dispatch({ field: 'page', value: 'chat' })}
                        className="flex items-center justify-center h-8 w-8 rounded-[8px] transition-colors flex-shrink-0"
                        style={{ color: 'var(--text-muted)' }}
                        onMouseEnter={(e) => {
                            (e.currentTarget as HTMLElement).style.backgroundColor = 'var(--bg-hover)';
                            (e.currentTarget as HTMLElement).style.color = 'var(--text-primary)';
                        }}
                        onMouseLeave={(e) => {
                            (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
                            (e.currentTarget as HTMLElement).style.color = 'var(--text-muted)';
                        }}
                        title="Close"
                    >
                        <IconX size={16} />
                    </button>
                    <h1
                        className="text-[17px] font-semibold tracking-tight"
                        style={{ color: 'var(--text-primary)', fontFamily: '"Newsreader", "Georgia", serif' }}
                    >
                        Library
                    </h1>
                    <InfoTooltip
                        ariaLabel="About the library"
                        maxWidth={360}
                        text="Your library contains files you have uploaded for use in conversations, artifacts generated in your chats, and Word, Excel and PowerPoint files you edit in Amplify. Switch between Files and Artifacts to browse each collection."
                    />
                </div>

                {/* Right: search + actions */}
                <div className="flex items-center gap-2">
                    <div className="flex items-center rounded-[8px] border p-0.5" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-raised)' }} role="tablist" aria-label="Library content">
                        <button type="button" role="tab" aria-selected={libraryMode === 'files'} onClick={() => setLibraryMode('files')} className="h-[28px] px-2.5 rounded-[6px] text-[12px]" style={{ backgroundColor: libraryMode === 'files' ? 'var(--bg-active)' : 'transparent', color: 'var(--text-secondary)' }}>Files</button>
                        <button type="button" role="tab" aria-selected={libraryMode === 'artifacts'} onClick={() => setLibraryMode('artifacts')} className="h-[28px] px-2.5 rounded-[6px] text-[12px]" style={{ backgroundColor: libraryMode === 'artifacts' ? 'var(--bg-active)' : 'transparent', color: 'var(--text-secondary)' }}>Artifacts</button>
                    </div>
                    {/* Search */}
                    <div className="relative">
                        <IconSearch
                            size={14}
                            className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                            style={{ color: 'var(--text-muted)' }}
                        />
                        <input
                            ref={searchRef}
                            type="text"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            onKeyDown={handleSearchKeyDown}
                            placeholder="Search files… (Enter)"
                            className="h-[32px] pl-8 pr-3 rounded-[8px] text-[12px] border focus:outline-none w-[200px] transition-colors"
                            style={{
                                backgroundColor: 'var(--bg-raised)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-primary)',
                            }}
                        />
                    </div>

                    {/* Refresh */}
                    <button
                        onClick={() => setRefreshKey((k) => k + 1)}
                        className="flex items-center justify-center h-[32px] w-[32px] rounded-[8px] transition-colors"
                        style={{ color: 'var(--text-muted)' }}
                        onMouseEnter={(e) => {
                            (e.currentTarget as HTMLElement).style.backgroundColor = 'var(--bg-hover)';
                            (e.currentTarget as HTMLElement).style.color = 'var(--text-primary)';
                        }}
                        onMouseLeave={(e) => {
                            (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
                            (e.currentTarget as HTMLElement).style.color = 'var(--text-muted)';
                        }}
                        title="Refresh"
                    >
                        <IconRefresh size={15} />
                    </button>

                    {/* Delete mode toggle */}
                    <button
                        onClick={() => {
                            if (isDeleteMode) { setIsDeleteMode(false); setSelectedIds(new Set()); setShowDeleteConfirm(false); }
                            else setIsDeleteMode(true);
                        }}
                        className="flex items-center justify-center h-[32px] w-[32px] rounded-[8px] transition-colors"
                        style={{
                            color: isDeleteMode ? '#E05252' : 'var(--text-muted)',
                            backgroundColor: isDeleteMode ? 'rgba(224,82,82,0.1)' : 'transparent',
                        }}
                        onMouseEnter={(e) => {
                            if (!isDeleteMode) {
                                (e.currentTarget as HTMLElement).style.backgroundColor = 'var(--bg-hover)';
                                (e.currentTarget as HTMLElement).style.color = 'var(--text-primary)';
                            }
                        }}
                        onMouseLeave={(e) => {
                            if (!isDeleteMode) {
                                (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent';
                                (e.currentTarget as HTMLElement).style.color = 'var(--text-muted)';
                            }
                        }}
                        title={isDeleteMode ? 'Cancel selection' : 'Select files to delete'}
                    >
                        <IconTrash size={15} />
                    </button>

                    {/* Upload */}
                    {featureFlags.uploadDocuments && (
                        <button
                            onClick={() => fileInputRef.current?.click()}
                            className="flex items-center gap-1.5 h-[32px] px-3 rounded-[8px] text-[12px] font-medium text-white transition-opacity hover:opacity-90"
                            style={{ backgroundColor: 'var(--accent)' }}
                            disabled={uploading}
                        >
                            {uploading
                                ? <IconLoader2 size={13} className="motion-safe:animate-spin motion-reduce:animate-none" />
                                : <IconCloudUpload size={13} />
                            }
                            Upload
                        </button>
                    )}
                    <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        className="hidden"
                        onChange={handleUploadChange}
                    />
                </div>
            </div>

            {libraryMode === 'artifacts' ? (
                <div className="flex-1 overflow-y-auto p-4 md:p-6" data-new-ui-artifact-library="true">
                    <div className="flex items-center justify-between gap-3 mb-3">
                        <div className="min-w-0">
                            <h2 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>{artifactScope === 'shared' ? 'Shared with me' : 'Generated artifacts'}</h2>
                            <p className="text-[12px] mt-1" style={{ color: 'var(--text-muted)' }}>{artifactScope === 'shared' ? 'Artifacts others shared with you. They update when the owner edits them.' : docsEnabled ? 'Artifacts from your conversations and Word, Excel and PowerPoint files you edit here, newest first.' : 'Artifacts created in your conversations, newest first.'}</p>
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0">
                            <div role="tablist" aria-label="Artifact scope" className="flex items-center gap-0.5 rounded-[8px] border p-0.5" style={{ borderColor: 'var(--border-subtle)' }}>
                                <button type="button" role="tab" aria-selected={artifactScope === 'mine'} onClick={() => setArtifactScope('mine')} className="h-[26px] px-2.5 rounded-[6px] text-[12px]" style={{ backgroundColor: artifactScope === 'mine' ? 'var(--bg-active)' : 'transparent', color: 'var(--text-secondary)' }}>Mine</button>
                                <button type="button" role="tab" aria-selected={artifactScope === 'shared'} onClick={() => setArtifactScope('shared')} className="h-[26px] px-2.5 rounded-[6px] text-[12px]" style={{ backgroundColor: artifactScope === 'shared' ? 'var(--bg-active)' : 'transparent', color: 'var(--text-secondary)' }}>Shared with me{sharedArtifactCount ? ` (${sharedArtifactCount})` : ''}</button>
                            </div>
                            {docsEnabled && artifactScope === 'mine' && (
                                <NewDocButtons busy={libraryDocs.busy} onUpload={(file) => void libraryDocs.upload(file)} onNew={(kind) => void libraryDocs.createBlank(kind)} />
                            )}
                            <button type="button" aria-label="Refresh artifacts" title="Refresh artifacts" onClick={() => { handleRefreshArtifacts(); void libraryDocs.refresh(); }} className="h-8 w-8 rounded-[7px] flex items-center justify-center" style={{ color: 'var(--text-muted)' }}><IconRefresh size={15} /></button>
                        </div>
                    </div>
                    {artifactsLoading ? (
                        <div className="flex items-center justify-center py-20 text-[13px]" style={{ color: 'var(--text-muted)' }}><IconLoader2 size={16} className="motion-safe:animate-spin motion-reduce:animate-none mr-2" /> Loading artifacts…</div>
                    ) : artifactEntries.length === 0 ? (
                        artifactScope === 'shared'
                            ? <div className="flex flex-col items-center justify-center py-20 text-center"><IconShare size={30} style={{ color: 'var(--text-muted)', opacity: .45 }} /><p className="mt-3 text-[13px]" style={{ color: 'var(--text-secondary)' }}>Nothing shared with you yet</p><p className="text-[12px] mt-1" style={{ color: 'var(--text-muted)' }}>When someone shares an artifact with you, it will appear here.</p></div>
                            : <div className="flex flex-col items-center justify-center py-20 text-center"><IconLibrary size={30} style={{ color: 'var(--text-muted)', opacity: .45 }} /><p className="mt-3 text-[13px]" style={{ color: 'var(--text-secondary)' }}>No generated artifacts yet</p><p className="text-[12px] mt-1" style={{ color: 'var(--text-muted)' }}>{docsEnabled ? 'Create an artifact in a chat, or upload or start a Word, Excel or PowerPoint file.' : 'Create an artifact in a chat and it will appear here.'}</p></div>
                    ) : (
                        <div className="flex flex-col gap-2">
                            {docsEnabled && libraryDocs.error && artifactScope === 'mine' && (
                                <div className="text-[12px] p-3 rounded-[8px] border" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                                    Couldn&apos;t load your Word, Excel and PowerPoint files: {libraryDocs.error}{' '}
                                    <button type="button" className="underline" onClick={() => void libraryDocs.refresh()}>Try again</button>
                                </div>
                            )}
                            {artifactEntries.map((entry) => {
                                if (entry.kind === 'doc') return (
                                <DocLibraryRow
                                    key={'doc:' + entry.doc.docId}
                                    doc={entry.doc}
                                    onRename={(name) => libraryDocs.rename(entry.doc, name)}
                                    onDelete={() => void libraryDocs.remove(entry.doc)}
                                />
                                );
                                const item = entry.item;
                                return (
                                <ArtifactLibraryRow
                                    key={item.stableKey}
                                    item={item}
                                    sourceLabel={item.source.conversation?.name || (item.source.conversationId ? 'Source conversation' : '')}
                                    busy={viewLoadingKey === item.stableKey}
                                    onView={() => void handleViewArtifact(item)}
                                    onChat={() => void handleChatArtifact(item)}
                                    onRename={(name) => handleRenameArtifact(item, name)}
                                    onShare={canShareArtifact(item) ? () => setShareArtifactItem(item) : undefined}
                                    sharedLabel={isOwnArtifact(item.artifact) ? undefined : sharedByLabel(item)}
                                    onRemoveShared={item.artifact.live ? () => setRemoveSharedTarget(item) : undefined}
                                />
                                );
                            })}
                        </div>
                    )}
                </div>
            ) : null}

            {/* ── Batch-delete confirmation bar ─────────────────────────────── */}
            {libraryMode === 'files' && isDeleteMode && (
                <div
                    className="flex-shrink-0 flex items-center gap-3 px-6 py-2 border-b text-[13px]"
                    style={{
                        backgroundColor: 'var(--bg-raised)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-secondary)',
                    }}
                >
                    <button
                        onClick={toggleSelectAll}
                        className="flex items-center gap-1.5 px-2 py-1 rounded-[6px] transition-colors"
                        style={{ color: 'var(--text-secondary)' }}
                        onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.backgroundColor = 'var(--bg-hover)'; }}
                        onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.backgroundColor = 'transparent'; }}
                    >
                        {selectedIds.size === data.length && data.length > 0 ? 'Deselect all' : 'Select all'}
                    </button>
                    <span style={{ color: 'var(--text-muted)' }}>{selectedIds.size} selected</span>
                    <button
                        onClick={() => setShowDeleteConfirm(true)}
                        disabled={selectedIds.size === 0}
                        className="flex items-center gap-1 px-3 py-1 rounded-[6px] text-white text-[12px] font-medium transition-opacity disabled:opacity-40"
                        style={{ backgroundColor: '#ef4444' }}
                        onMouseEnter={(event) => { event.currentTarget.style.backgroundColor = '#dc2626'; }}
                        onMouseLeave={(event) => { event.currentTarget.style.backgroundColor = '#ef4444'; }}
                    >
                        <IconTrash size={12} /> Delete {selectedIds.size > 0 ? selectedIds.size : ''} file(s)
                    </button>
                </div>
            )}

            {libraryMode === 'files' && <>
            {/* ── Column headers ────────────────────────────────────────────── */}
            <div
                className="flex-shrink-0 flex items-center gap-3 px-4 py-2 border-b"
                style={{ borderColor: 'var(--border-subtle)' }}
            >
                {isDeleteMode && <div className="w-5 flex-shrink-0" />}
                <div className="w-9 flex-shrink-0" />
                <div className="flex-1">
                    {sortableHeader('Name', 'name')}
                </div>
                <div className="hidden sm:block w-[80px] text-right flex-shrink-0">
                    {sortableHeader('Type', 'type')}
                </div>
                <div className="hidden md:block w-[90px] text-right flex-shrink-0">
                    {sortableHeader('Date', 'createdAt')}
                </div>
                <div className="w-[100px] text-right flex-shrink-0">
                    {sortableHeader('Status', 'status')}
                </div>
                {/* Actions spacer */}
                <div className="flex-shrink-0" style={{ width: SORT_ACTION_WIDTH }} />
            </div>

            {/* ── File list ─────────────────────────────────────────────────── */}
            <div className="flex-1 overflow-y-auto py-1">
                {isLoading ? (
                    /* Skeleton rows */
                    <div className="flex flex-col gap-1 pt-2 px-2">
                        {Array.from({ length: 8 }).map((_, i) => (
                            <div
                                key={i}
                                className="flex items-center gap-3 px-4 py-2.5 rounded-[8px] motion-safe:animate-pulse motion-reduce:animate-none"
                            >
                                <div
                                    className="w-9 h-9 rounded-[8px] flex-shrink-0"
                                    style={{ backgroundColor: 'var(--bg-raised)' }}
                                />
                                <div className="flex-1 flex flex-col gap-1.5">
                                    <div
                                        className="h-3 rounded w-1/3"
                                        style={{ backgroundColor: 'var(--bg-raised)' }}
                                    />
                                    <div
                                        className="h-2.5 rounded w-1/5"
                                        style={{ backgroundColor: 'var(--bg-raised)', opacity: 0.6 }}
                                    />
                                </div>
                                <div
                                    className="h-5 w-16 rounded-full hidden sm:block"
                                    style={{ backgroundColor: 'var(--bg-raised)' }}
                                />
                                <div
                                    className="h-5 w-16 rounded-full hidden md:block"
                                    style={{ backgroundColor: 'var(--bg-raised)' }}
                                />
                                <div
                                    className="h-5 w-20 rounded-full"
                                    style={{ backgroundColor: 'var(--bg-raised)' }}
                                />
                            </div>
                        ))}
                    </div>
                ) : isError ? (
                    <div className="flex flex-col items-center justify-center py-20 gap-3">
                        <IconAlertCircle size={32} className="opacity-40" style={{ color: '#E05252' }} />
                        <p className="text-[14px]" style={{ color: 'var(--text-secondary)' }}>
                            Failed to load files
                        </p>
                        <button
                            onClick={() => setRefreshKey((k) => k + 1)}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] text-[13px] transition-colors"
                            style={{ backgroundColor: 'var(--bg-raised)', color: 'var(--text-secondary)' }}
                        >
                            <IconRefresh size={13} /> Try again
                        </button>
                    </div>
                ) : data.length === 0 ? (
                    <EmptyState
                        message={committedSearch ? 'No files match your search' : 'No files uploaded yet'}
                        subMessage={!committedSearch ? 'Upload a file to get started' : undefined}
                        onUpload={!committedSearch && featureFlags.uploadDocuments ? () => fileInputRef.current?.click() : undefined}
                    />
                ) : (
                    <>
                        {sortedData.map((file) => (
                            <FileRow
                                key={file.id}
                                file={file}
                                embeddingStatus={embeddingStatus}
                                fetchedKeys={fetchedStatusKeys.current}
                                pollingFiles={pollingFiles}
                                isDeleteMode={isDeleteMode}
                                isSelected={selectedIds.has(file.id)}
                                onToggleSelect={() => {
                                    const n = new Set(selectedIds);
                                    n.has(file.id) ? n.delete(file.id) : n.add(file.id);
                                    setSelectedIds(n);
                                }}
                                onDownload={() => handleDownload(file)}
                                onDelete={() => handleDelete(file)}
                                onReprocess={() => handleReprocess(file)}
                                onStatusRefresh={() => handleStatusRefresh(file)}
                                onAttachToConversation={() => handleAttachToConversation(file)}
                                onRename={(name) => handleRename(file, name)}
                                imagePreviewUrl={imagePreviewUrls[file.id]}
                                onPreview={(originRect) => handlePreview(file, originRect)}
                            />
                        ))}

                        {/* Load-more / pagination */}
                        <div className="flex items-center justify-center gap-3 py-4 mt-2">
                            {pageIndex > 0 && (
                                <button
                                    onClick={loadPrevPage}
                                    className="flex items-center gap-1 px-3 py-1.5 rounded-[8px] text-[12px] transition-colors"
                                    style={{ backgroundColor: 'var(--bg-raised)', color: 'var(--text-secondary)' }}
                                    onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.backgroundColor = 'var(--bg-hover)'; }}
                                    onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.backgroundColor = 'var(--bg-raised)'; }}
                                >
                                    ← Previous
                                </button>
                            )}
                            {isRefetching && (
                                <IconLoader2 size={16} className="motion-safe:animate-spin motion-reduce:animate-none" style={{ color: 'var(--text-muted)' }} />
                            )}
                            {hasMore && !isRefetching && (
                                <button
                                    onClick={loadNextPage}
                                    className="flex items-center gap-1 px-3 py-1.5 rounded-[8px] text-[12px] transition-colors"
                                    style={{ backgroundColor: 'var(--bg-raised)', color: 'var(--text-secondary)' }}
                                    onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.backgroundColor = 'var(--bg-hover)'; }}
                                    onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.backgroundColor = 'var(--bg-raised)'; }}
                                >
                                    Next →
                                </button>
                            )}
                            {!hasMore && !isRefetching && data.length > 0 && (
                                <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                                    {data.length} file{data.length !== 1 ? 's' : ''}
                                    {pageIndex > 0 ? ` on page ${pageIndex + 1}` : ''}
                                </span>
                            )}
                        </div>
                    </>
                )}
            </div>
            </>}
            {previewAttachment && (
                <AttachmentPreview
                    attachments={[previewAttachment]}
                    initialIndex={0}
                    originRect={previewOriginRect}
                    onClose={() => { setPreviewAttachment(null); setPreviewOriginRect(undefined); }}
                />
            )}
            {previewArtifact && (
                <ArtifactPreviewModal
                    item={previewArtifact}
                    onClose={() => setPreviewArtifact(null)}
                    onOpenChat={isOwnArtifact(previewArtifact.artifact) ? (shown) => void handleChatArtifact(shown) : undefined}
                    loadVersion={hydrateArtifactItem}
                    onShare={canShareArtifact(previewArtifact) ? () => setShareArtifactItem(previewArtifact) : undefined}
                    sharedLabel={isOwnArtifact(previewArtifact.artifact) ? undefined : sharedByLabel(previewArtifact)}
                />
            )}
            {shareArtifactItem && (
                <ArtifactShareModal
                    item={shareArtifactItem}
                    onClose={() => setShareArtifactItem(null)}
                    onShared={() => void refreshArtifacts()}
                />
            )}
            <ConfirmDialog
                isOpen={!!removeSharedTarget}
                title="Remove shared artifact?"
                confirmLabel="Remove"
                message={<>Remove <strong>{removeSharedTarget?.name}</strong> from your Library? You’ll lose access until the owner shares it with you again.</>}
                onConfirm={() => void confirmRemoveShared()}
                onCancel={() => setRemoveSharedTarget(null)}
            />
            <ConfirmDialog
                isOpen={!!deleteTarget}
                title="Delete file?"
                message={<>Are you sure you want to delete <strong>{deleteTarget?.name}</strong>? This cannot be undone.</>}
                onConfirm={confirmDelete}
                onCancel={() => setDeleteTarget(null)}
            />
            <ConfirmDialog
                isOpen={showDeleteConfirm}
                title="Delete files?"
                message={`Are you sure you want to delete ${selectedIds.size} file(s)? This cannot be undone.`}
                onConfirm={handleBatchDelete}
                onCancel={() => setShowDeleteConfirm(false)}
            />
            <NewUILoadingStatus
                open={isDeleting}
                message={deletingCount > 1 ? `Deleting ${deletingCount} file${deletingCount !== 1 ? 's' : ''}…` : 'Deleting file…'}
            />
        </div>
    );
};

export default NewLibraryView;
