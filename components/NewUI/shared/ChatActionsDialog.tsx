import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconArrowLeft, IconListDetails, IconPlus, IconSettings, IconX } from '@tabler/icons-react';
import { listActionSets, saveActionSet, type ActionItem, type ActionSet } from '@/services/actionSetsService';
import { getOpsForUser } from '@/services/opsService';
import type { OpDef } from '@/types/op';
import { filterSupportedIntegrationOps } from '@/utils/app/ops';
import { ParameterBindingEditor } from '../views/assistant/ParameterBindingEditor';
import { bindingsToDraft, buildBindings, hasConfigurableParameters } from '../views/assistant/toolSelectionModel';
import type { SelectedAction } from './AttachMenu';
import { getActionBindingConflicts, getActionBindingIssues, opToConfiguredTool } from './conversationConnectorActions';

const inputClass = 'w-full rounded-lg border border-[--border-subtle] bg-[--bg-app] px-3 py-2 text-[13px] text-[--text-primary]';
const rowClass = 'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] hover:bg-[--bg-hover] disabled:opacity-50';
const buttonClass = 'rounded-lg px-3 py-2 text-[13px] hover:bg-[--bg-hover]';
const setKey = (id: string) => `action-set:${id}`;
const opKey = (name: string) => `action-op:${name}`;

type Draft = {
  fnId: string;
  name: string;
  tags: string;
  items: ActionItem[];
  set?: ActionSet;
};

interface Props {
  selectedActions: SelectedAction[];
  onActionsChange: (actions: SelectedAction[]) => void;
  onClose: () => void;
  configureSelected: boolean;
  allowActionSets: boolean;
}

export function ChatActionsDialog({ selectedActions, onActionsChange, onClose, configureSelected, allowActionSets }: Props) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [ops, setOps] = useState<OpDef[]>();
  const [sets, setSets] = useState<ActionSet[]>([]);
  const [loadingError, setLoadingError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState<Draft>();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([getOpsForUser(), allowActionSets ? listActionSets() : Promise.resolve([])])
      .then(async ([result, savedSets]) => {
        if (!result.success || !Array.isArray(result.data)) throw new Error();
        const supported = await filterSupportedIntegrationOps(result.data);
        if (active) {
          setOps(Array.from(new Map<string, OpDef>((supported as OpDef[])
            .filter((op) => op.type !== 'http')
            .map((op) => [op.name, op])).values()));
          setSets(savedSets);
        }
      })
      .catch(() => { if (active) setLoadingError('Could not load actions.'); });
    return () => { active = false; };
  }, [allowActionSets, attempt]);

  const registry = new Map((ops ?? []).map((op) => [op.name, op]));
  const toSelected = (item: ActionItem) => {
    const latest = registry.get(item.name);
    if (!latest) return undefined;
    const entry = opToConfiguredTool({ ...latest, bindings: item.parameters ?? latest.bindings });
    return {
      ...entry,
      ...(item.customName ? { customName: item.customName } : {}),
      ...(item.customDescription ? { customDescription: item.customDescription } : {}),
    };
  };
  const candidate = draft && {
    fnId: draft.fnId,
    name: draft.name.trim(),
    ops: draft.items.flatMap((item) => {
      const entry = toSelected(item);
      return entry ? [entry] : [];
    }),
  };
  const issues = candidate ? Array.from(new Set([
    ...getActionBindingIssues([candidate]),
    ...getActionBindingConflicts([...selectedActions.filter((action) => action.fnId !== candidate.fnId), candidate]),
  ])) : [];
  const shownOps = (ops ?? []).filter((op) =>
    `${op.name} ${op.description ?? ''} ${op.tags?.join(' ') ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()));

  const openDraft = (next: Draft) => {
    setDraft(next);
    setExpanded(next.items.length === 1 ? next.items[0].name : undefined);
    setSaveError('');
    setQuery('');
  };
  const openSelected = (action: SelectedAction) => {
    const set = sets.find((saved) => setKey(saved.id ?? '') === action.fnId);
    openDraft({
      fnId: action.fnId,
      name: set?.name ?? action.name,
      tags: set?.tags.join(', ') ?? '',
      items: set?.actions ?? action.ops.map((op) => ({
        name: op.name,
        customName: op.customName,
        customDescription: op.customDescription,
        parameters: op.parameters,
      })),
      set,
    });
  };

  const canApply = draft && candidate && candidate.name && draft.items.length > 0 &&
    candidate.ops.length === draft.items.length && issues.length === 0 && !busy;
  const apply = async () => {
    if (!canApply || !draft || !candidate) return;
    let action = candidate;
    if (draft.set) {
      const tags = Array.from(new Set(draft.tags.split(',').map((tag) => tag.trim()).filter(Boolean)));
      const changed = !draft.set.id || draft.set.name !== candidate.name ||
        JSON.stringify(draft.set.tags) !== JSON.stringify(tags) ||
        draft.set.actions.length !== draft.items.length ||
        draft.items.some((item, index) => {
          const previous = draft.set?.actions[index];
          return previous?.name !== item.name || JSON.stringify(previous.parameters) !== JSON.stringify(item.parameters);
        });
      if (!changed) {
        onActionsChange([...selectedActions.filter((item) => item.fnId !== candidate.fnId), candidate]);
        onClose();
        return;
      }
      setBusy(true);
      setSaveError('');
      try {
        const saved = await saveActionSet({
          ...draft.set,
          name: candidate.name,
          tags,
          actions: draft.items.map((item) => ({
            ...item,
            operation: { ...registry.get(item.name), id: item.name },
          })),
        });
        action = { ...candidate, fnId: setKey(saved.id!) };
      } catch {
        setSaveError('Could not save the action set. Try again.');
        setBusy(false);
        return;
      }
    }
    onActionsChange([...selectedActions.filter((item) => item.fnId !== action.fnId), action]);
    onClose();
  };

  return createPortal(
    <dialog
      ref={dialog}
      aria-labelledby={id}
      data-new-ui-shell="true"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      className="m-auto w-[min(560px,calc(100%-24px))] max-w-none rounded-xl border border-[--border-subtle] bg-[--bg-raised] p-0 text-[--text-primary] shadow-2xl backdrop:bg-black/45"
    >
      <div className="flex max-h-[min(82vh,720px)] flex-col" style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
        <header className="flex shrink-0 items-center gap-2 border-b border-[--border-subtle] px-4 py-3">
          {draft && <button type="button" className={buttonClass} aria-label="Back to actions" disabled={busy}
            onClick={() => { setDraft(undefined); setQuery(''); }}><IconArrowLeft size={17} /></button>}
          <h2 id={id} className="flex-1 text-sm font-medium">
            {draft?.set ? draft.set.id ? 'Edit action set' : 'Create action set' : draft ? draft.name : 'Actions'}
          </h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close actions" className={buttonClass}><IconX size={16} /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
        <fieldset disabled={busy} className="min-w-0 space-y-4 p-4">
          {!ops && (loadingError ? (
            <div role="alert" className="text-[13px]">
              {loadingError} <button type="button" className={buttonClass} onClick={() => { setLoadingError(''); setAttempt(attempt + 1); }}>Retry</button>
            </div>
          ) : <p role="status" className="text-[13px] text-[--text-muted]">Loading actions…</p>)}
          {ops && !draft && (
            <>
              {selectedActions.length > 0 && (
                <section aria-label="Actions in this chat">
                  <h3 className="mb-1 px-3 text-xs text-[--text-muted]">In this chat</h3>
                  {selectedActions.filter((action) => !configureSelected || action.ops.some((op) =>
                    hasConfigurableParameters(registry.get(op.name)?.parameters ?? op.operation?.parameters) ||
                    Object.keys(op.parameters ?? {}).length > 0)).map((action) => (
                    <div key={action.fnId} className="flex items-center">
                      <button className={rowClass} type="button" onClick={() => openSelected(action)}><IconSettings size={16} />{action.name}</button>
                      <button className={buttonClass} type="button" aria-label={`Remove ${action.name}`}
                        onClick={() => onActionsChange(selectedActions.filter((item) => item.fnId !== action.fnId))}><IconX size={15} /></button>
                    </div>
                  ))}
                </section>
              )}
              {allowActionSets && <section aria-label="Saved action sets">
                <h3 className="mb-1 px-3 text-xs text-[--text-muted]">Action sets</h3>
                <button className={rowClass} type="button" onClick={() => openDraft({
                  fnId: '', name: '', tags: '', items: [], set: { name: '', tags: [], actions: [] },
                })}><IconPlus size={16} />Create action set</button>
                {sets.map((set) => (
                  <button key={set.id} className={rowClass} type="button" onClick={() => openDraft({
                    fnId: setKey(set.id!), name: set.name, tags: set.tags.join(', '), items: set.actions, set,
                  })}><IconListDetails size={16} />{set.name}</button>
                ))}
              </section>}
            </>
          )}
          {ops && draft && (
            <>
              {draft.set && (
                <div className="space-y-3">
                  <label className="block space-y-1 text-xs text-[--text-secondary]">
                    <span>Name</span><input className={inputClass} value={draft.name} maxLength={120}
                      onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
                  </label>
                  <label className="block space-y-1 text-xs text-[--text-secondary]">
                    <span>Tags (comma-separated)</span><input className={inputClass} value={draft.tags}
                      onChange={(event) => setDraft({ ...draft, tags: event.target.value })} />
                  </label>
                </div>
              )}
              {draft.items.map((item) => {
                const op = registry.get(item.name);
                const bindingDraft = bindingsToDraft(item.parameters ?? op?.bindings);
                const setBindings = (modes: typeof bindingDraft.modes, values: typeof bindingDraft.values) => {
                  setDraft({
                    ...draft,
                    items: draft.items.map((entry) => entry === item
                      ? { ...entry, parameters: buildBindings(op?.parameters, modes, values) }
                      : entry),
                  });
                };
                return (
                  <section key={item.name} className="rounded-lg border border-[--border-subtle] p-3">
                    <div className="flex items-center gap-2 text-[13px]">
                      <div className="min-w-0 flex-1 break-words">{item.customName || item.name}</div>
                      {hasConfigurableParameters(op?.parameters) && (
                        <button type="button" className={buttonClass} aria-expanded={expanded === item.name}
                          onClick={() => setExpanded(expanded === item.name ? undefined : item.name)}>
                          Configure
                        </button>
                      )}
                      {draft.set && <button type="button" className={buttonClass} aria-label={`Remove ${item.name} from set`}
                        onClick={() => setDraft({ ...draft, items: draft.items.filter((entry) => entry !== item) })}><IconX size={15} /></button>}
                    </div>
                    {!op && <p className="mt-1 text-xs text-[--text-muted]">This operation is currently unavailable.</p>}
                    {op && Object.keys(item.parameters ?? {}).some((name) => !Object.hasOwn(op.parameters?.properties ?? {}, name)) && (
                      <button type="button" className={buttonClass} onClick={() => setBindings(bindingDraft.modes, bindingDraft.values)}>
                        Remove obsolete parameter values
                      </button>
                    )}
                    {expanded === item.name && hasConfigurableParameters(op?.parameters) && (
                      <div className="mt-2">
                        <ParameterBindingEditor validateManual paramSource={op?.parameters}
                          paramModes={bindingDraft.modes} paramValues={bindingDraft.values}
                          onParamModeChange={(name, mode) => setBindings({ ...bindingDraft.modes, [name]: mode },
                            { ...bindingDraft.values, [name]: bindingDraft.modes[name] === mode ? bindingDraft.values[name] ?? '' : '' })}
                          onParamValueChange={(name, value) => setBindings(bindingDraft.modes, { ...bindingDraft.values, [name]: value })}
                        />
                      </div>
                    )}
                  </section>
                );
              })}
            </>
          )}
          {ops && allowActionSets && (!draft || draft.set) && (
            <section aria-label="Individual operations">
              <label className="block space-y-1 text-xs text-[--text-secondary]">
                <span>{draft ? 'Add operations to this set' : 'Individual operations'}</span>
                <input className={inputClass} type="search" value={query} placeholder="Search operations"
                  onChange={(event) => setQuery(event.target.value)} />
              </label>
              <div className="mt-2 max-h-48 overflow-y-auto">
                {shownOps.map((op) => (
                  <button key={op.name} className={rowClass} type="button" disabled={draft?.items.some((item) => item.name === op.name)}
                    onClick={() => {
                      const item = { name: op.name, parameters: op.bindings };
                      if (draft) {
                        setDraft({ ...draft, items: [...draft.items, item] });
                        setExpanded(op.name);
                      } else {
                        const current = selectedActions.find((action) => action.fnId === opKey(op.name));
                        if (current) openSelected(current);
                        else openDraft({ fnId: opKey(op.name), name: op.name, tags: '', items: [item] });
                      }
                    }}>
                    <IconPlus size={15} className="shrink-0" />
                    <span className="min-w-0 break-words">{op.name}</span>
                  </button>
                ))}
                {shownOps.length === 0 && <p className="px-3 py-2 text-[13px] text-[--text-muted]">No matching operations.</p>}
              </div>
            </section>
          )}
        </fieldset>
        </div>
        {draft && (
          <footer className="shrink-0 space-y-2 border-t border-[--border-subtle] px-4 py-3">
            {issues.length > 0 && (
              <div role="status" className="max-h-24 overflow-y-auto text-xs text-[--text-secondary]">
                <p>{issues.length} {issues.length === 1 ? 'value needs' : 'values need'} attention</p>
                <ul className="list-disc pl-4">{issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
              </div>
            )}
            {saveError && <p role="alert" className="text-xs text-[--text-secondary]">{saveError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className={buttonClass} disabled={busy} onClick={onClose}>Cancel</button>
              <button type="button" disabled={!canApply} onClick={apply}
                className="rounded-lg bg-[--accent] px-3 py-2 text-[13px] font-medium text-[--accent-fg] disabled:opacity-50">
                {busy ? 'Saving…' : draft.set ? 'Save and add' : 'Add to chat'}
              </button>
            </div>
          </footer>
        )}
      </div>
    </dialog>,
    document.body,
  );
}
