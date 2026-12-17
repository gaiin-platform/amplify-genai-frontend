import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  IconArrowLeft,
  IconCheck,
  IconInfoCircle,
  IconListDetails,
  IconPencil,
  IconPlus,
  IconSearch,
  IconSettings,
  IconX,
} from '@tabler/icons-react';
import { listActionSets, saveActionSet, type ActionItem, type ActionSet } from '@/services/actionSetsService';
import { getOpsForUser } from '@/services/opsService';
import type { OpBindings, OpDef } from '@/types/op';
import { filterSupportedIntegrationOps } from '@/utils/app/ops';
import { ParameterBindingEditor } from '../views/assistant/ParameterBindingEditor';
import { bindingsToDraft, buildBindings, hasConfigurableParameters, resolveOps } from '../views/assistant/toolSelectionModel';
import type { SelectedAction } from './AttachMenu';
import { getActionBindingConflicts, getActionBindingIssues, opToConfiguredTool } from './conversationConnectorActions';
import {
  abilityName,
  findAbility,
  getAbilityGroups,
  itemsForAbilities,
  itemsForSet,
  splitActionSet,
  summarizeAbilities,
  unavailableAbilities,
} from './actionSetAbilities';
import { integrationIcon } from './integrationIcon';
import { useIntegrationConnections } from './useIntegrationConnections';

const inputClass = 'w-full rounded-lg border border-[--border-subtle] bg-[--bg-app] px-3 py-2 text-[13px] text-[--text-primary] placeholder:text-[--text-muted]';
const buttonClass = 'rounded-lg px-3 py-2 text-[13px] hover:bg-[--bg-hover] disabled:opacity-50';
const iconButtonClass = 'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[--text-muted] hover:bg-[--bg-hover] hover:text-[--text-primary] disabled:opacity-50';
const sectionTitleClass = 'text-xs font-medium uppercase tracking-wide text-[--text-muted]';
const setKey = (id: string) => `action-set:${id}`;

export const ACTION_SET_INFO =
  'An action set is a saved group of connector abilities, such as Read Email, Send Email and Schedule Meeting. ' +
  'If you use the same abilities together often, build a set once and add it to any chat in one step ' +
  'instead of picking each ability again every time.';

/**
 * `set`       create or edit a saved action set: pick abilities, then save and/or add it.
 * `configure` adjust parameter values on something already in the chat (not a saved set).
 */
type Draft = {
  mode: 'set' | 'configure';
  fnId: string;
  name: string;
  tags: string;
  abilityIds: string[];
  /** Operations from sets saved before abilities existed that no ability covers. Kept, never silently dropped. */
  extras: ActionItem[];
  /** Per-operation parameter values. Survives un-ticking an ability so re-ticking restores them. */
  params: ActionItem[];
  set?: ActionSet;
};

interface Props {
  selectedActions: SelectedAction[];
  onActionsChange: (actions: SelectedAction[]) => void;
  onClose: () => void;
  configureSelected: boolean;
  allowActionSets: boolean;
}

const hasObsoleteParameters = (op: OpDef | undefined, item: ActionItem) =>
  !!op && Object.keys(item.parameters ?? {}).some((name) => !Object.hasOwn(op.parameters?.properties ?? {}, name));

function OpParameters({ op, item, onChange }: { op: OpDef; item?: ActionItem; onChange: (parameters: OpBindings | undefined) => void }) {
  const bindingDraft = bindingsToDraft(item?.parameters ?? op.bindings);
  const update = (modes: typeof bindingDraft.modes, values: typeof bindingDraft.values) =>
    onChange(buildBindings(op.parameters, modes, values));
  return (
    <div className="mt-2 rounded-lg bg-[--bg-app] p-3">
      <p className="mb-2 break-words text-xs text-[--text-muted]">{op.name}</p>
      <ParameterBindingEditor validateManual paramSource={op.parameters}
        paramModes={bindingDraft.modes} paramValues={bindingDraft.values}
        onParamModeChange={(name, mode) => update({ ...bindingDraft.modes, [name]: mode },
          { ...bindingDraft.values, [name]: bindingDraft.modes[name] === mode ? bindingDraft.values[name] ?? '' : '' })}
        onParamValueChange={(name, value) => update(bindingDraft.modes, { ...bindingDraft.values, [name]: value })}
      />
    </div>
  );
}

export function ChatActionsDialog({ selectedActions, onActionsChange, onClose, configureSelected, allowActionSets }: Props) {
  const id = useId();
  const infoId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const { connected, loading: loadingConnections } = useIntegrationConnections();
  const [ops, setOps] = useState<OpDef[]>();
  const [sets, setSets] = useState<ActionSet[]>([]);
  const [loadingError, setLoadingError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState<Draft>();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string>();
  const [showInfo, setShowInfo] = useState(false);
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
      .catch(() => { if (active) setLoadingError('Could not load your connector abilities.'); });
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

  /** The operations the draft will send, derived so ticking abilities can never leave stale operations behind. */
  const draftItems = (current: Draft): ActionItem[] => current.mode === 'configure'
    ? current.params
    : [...itemsForAbilities(current.abilityIds, ops ?? [], current.params), ...current.extras];

  const items = draft ? draftItems(draft) : [];
  const candidate = draft && {
    fnId: draft.fnId,
    name: draft.name.trim(),
    ops: items.flatMap((item) => {
      const entry = toSelected(item);
      return entry ? [entry] : [];
    }),
  };
  const missingAbilities = draft?.mode === 'set' ? unavailableAbilities(draft.abilityIds, ops ?? []) : [];
  const issues = candidate ? Array.from(new Set([
    ...missingAbilities.map((abilityId) => `${abilityName(abilityId)} isn't available right now. Reconnect its connector or untick it.`),
    ...getActionBindingIssues([candidate]),
    ...getActionBindingConflicts([...selectedActions.filter((action) => action.fnId !== candidate.fnId), candidate]),
  ])) : [];

  const openDraft = (next: Draft) => {
    setDraft(next);
    setExpanded(undefined);
    setSaveError('');
    setQuery('');
  };
  const openSet = (set: ActionSet) => {
    const { abilityIds, extras } = splitActionSet(set, ops ?? []);
    openDraft({
      mode: 'set',
      fnId: setKey(set.id ?? ''),
      name: set.name,
      tags: set.tags.join(', '),
      abilityIds,
      extras,
      params: set.actions,
      set,
    });
  };
  const openNewSet = () => openDraft({
    mode: 'set', fnId: '', name: '', tags: '', abilityIds: [], extras: [], params: [],
    set: { name: '', tags: [], actions: [] },
  });
  const openSelected = (action: SelectedAction) => {
    const set = sets.find((saved) => setKey(saved.id ?? '') === action.fnId);
    if (set) { openSet(set); return; }
    openDraft({
      mode: 'configure', fnId: action.fnId, name: action.name, tags: '', abilityIds: [], extras: [],
      params: action.ops.map((op) => ({
        name: op.name,
        customName: op.customName,
        customDescription: op.customDescription,
        parameters: op.parameters,
      })),
    });
  };

  const addSetToChat = (set: ActionSet) => {
    const setItems = itemsForSet(set, ops ?? []);
    const entry = {
      fnId: setKey(set.id ?? ''),
      name: set.name,
      ops: setItems.flatMap((item) => {
        const selected = toSelected(item);
        return selected ? [selected] : [];
      }),
    };
    const problems = [
      ...getActionBindingIssues([entry]),
      ...getActionBindingConflicts([...selectedActions.filter((action) => action.fnId !== entry.fnId), entry]),
    ];
    // Anything that needs a decision (a changed connector, a clashing value) is resolved in the editor.
    if (setItems.length === 0 || entry.ops.length !== setItems.length || problems.length > 0) {
      openSet(set);
      return;
    }
    onActionsChange([...selectedActions.filter((action) => action.fnId !== entry.fnId), entry]);
    onClose();
  };

  const canApply = !!draft && !!candidate && !!candidate.name && items.length > 0 &&
    candidate.ops.length === items.length && issues.length === 0 && !busy;

  const apply = async (addToChat: boolean) => {
    if (!canApply || !draft || !candidate) return;
    let action = candidate;
    if (draft.mode === 'set' && draft.set) {
      const tags = Array.from(new Set(draft.tags.split(',').map((tag) => tag.trim()).filter(Boolean)));
      const previous = draft.set;
      const unchanged = !!previous.id && previous.name === candidate.name &&
        JSON.stringify(previous.tags) === JSON.stringify(tags) &&
        JSON.stringify(previous.abilityIds ?? []) === JSON.stringify(draft.abilityIds) &&
        previous.actions.length === items.length &&
        items.every((item, index) => previous.actions[index]?.name === item.name &&
          JSON.stringify(previous.actions[index].parameters) === JSON.stringify(item.parameters));
      let saved = previous;
      if (!unchanged) {
        setBusy(true);
        setSaveError('');
        try {
          saved = await saveActionSet({
            ...previous,
            name: candidate.name,
            tags,
            abilityIds: draft.abilityIds,
            actions: items.map((item) => ({ ...item, operation: { ...registry.get(item.name), id: item.name } })),
          });
        } catch {
          setSaveError('Could not save the action set. Try again.');
          setBusy(false);
          return;
        }
        setSets((current) => current.some((set) => set.id === saved.id)
          ? current.map((set) => (set.id === saved.id ? saved : set))
          : [...current, saved]);
        setBusy(false);
      }
      if (!addToChat) {
        // Renaming a set that is already in this chat renames it there too.
        const key = setKey(saved.id!);
        if (selectedActions.some((item) => item.fnId === key)) {
          onActionsChange(selectedActions.map((item) => (item.fnId === key ? { ...candidate, fnId: key } : item)));
        }
        setDraft(undefined);
        return;
      }
      action = { ...candidate, fnId: setKey(saved.id!) };
    }
    onActionsChange([...selectedActions.filter((item) => item.fnId !== action.fnId), action]);
    onClose();
  };

  const updateParameters = (opName: string, parameters: OpBindings | undefined) => {
    if (!draft) return;
    const existing = draftItems(draft).find((item) => item.name === opName);
    const next: ActionItem = { ...existing, name: opName, parameters };
    const replaces = (list: ActionItem[]) => list.some((item) => item.name === opName)
      ? list.map((item) => (item.name === opName ? next : item))
      : [...list, next];
    setDraft({ ...draft, params: replaces(draft.params), extras: draft.extras.map((item) => (item.name === opName ? next : item)) });
  };
  const obsolete = items.filter((item) => hasObsoleteParameters(registry.get(item.name), item));
  const removeObsolete = () => {
    if (!draft) return;
    const cleaned = (list: ActionItem[]) => list.map((item) => {
      const op = registry.get(item.name);
      if (!op || !hasObsoleteParameters(op, item)) return item;
      const bindingDraft = bindingsToDraft(item.parameters);
      return { ...item, parameters: buildBindings(op.parameters, bindingDraft.modes, bindingDraft.values) };
    });
    setDraft({ ...draft, params: cleaned(draft.params), extras: cleaned(draft.extras) });
  };

  const toggleAbility = (abilityId: string) => {
    if (!draft) return;
    const on = draft.abilityIds.includes(abilityId);
    setDraft({
      ...draft,
      abilityIds: on ? draft.abilityIds.filter((entry) => entry !== abilityId) : [...draft.abilityIds, abilityId],
    });
    if (on && expanded === abilityId) setExpanded(undefined);
  };

  const term = query.trim().toLowerCase();
  const groups = draft?.mode === 'set'
    ? getAbilityGroups(connected, ops ?? [], draft.abilityIds)
      .map(({ category, abilities }) => ({
        category,
        abilities: abilities.filter((fn) => !term || `${fn.name} ${fn.description} ${category.label}`.toLowerCase().includes(term)),
      }))
      .filter(({ abilities }) => abilities.length > 0)
    : [];

  const configurableOps = (fnId: string) => {
    const fn = findAbility(fnId);
    return fn ? resolveOps(fn, ops ?? []).filter((op) => hasConfigurableParameters(op.parameters)) : [];
  };

  const title = !draft ? 'Action sets'
    : draft.mode === 'configure' ? `Configure ${draft.name}`
    : draft.set?.id ? 'Edit action set' : 'New action set';

  const inChat = selectedActions.filter((action) => !configureSelected || action.ops.some((op) =>
    hasConfigurableParameters(registry.get(op.name)?.parameters ?? op.operation?.parameters) ||
    Object.keys(op.parameters ?? {}).length > 0));

  return createPortal(
    <dialog
      ref={dialog}
      aria-labelledby={id}
      data-new-ui-shell="true"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      className="m-auto w-[min(520px,calc(100%-24px))] max-w-none rounded-xl border border-[--border-subtle] bg-[--bg-raised] p-0 text-[--text-primary] shadow-2xl backdrop:bg-black/45"
    >
      <div className="flex max-h-[min(82vh,720px)] flex-col" style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
        <header className="flex shrink-0 items-center gap-1 border-b border-[--border-subtle] px-3 py-2.5">
          {draft && (
            <button type="button" className={iconButtonClass} aria-label="Back to action sets" disabled={busy}
              onClick={() => { setDraft(undefined); setQuery(''); }}><IconArrowLeft size={17} /></button>
          )}
          <h2 id={id} className="min-w-0 flex-1 truncate px-1 text-sm font-medium">{title}</h2>
          <button type="button" className={iconButtonClass} aria-label="What is an action set?"
            aria-expanded={showInfo} aria-controls={infoId} onClick={() => setShowInfo(!showInfo)}
            style={showInfo ? { color: 'var(--text-primary)', background: 'var(--bg-hover)' } : undefined}>
            <IconInfoCircle size={17} />
          </button>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close action sets" className={iconButtonClass}><IconX size={17} /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <fieldset disabled={busy} className="min-w-0 space-y-5 p-4">
            {showInfo && (
              <div id={infoId} className="flex items-start gap-2.5 rounded-lg border border-[--border-subtle] bg-[--bg-app] p-3 text-[13px] leading-5 text-[--text-secondary]">
                <IconInfoCircle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-[--text-muted]" />
                <p className="m-0">{ACTION_SET_INFO}</p>
              </div>
            )}
            {!ops && (loadingError ? (
              <div role="alert" className="text-[13px]">
                {loadingError} <button type="button" className={buttonClass} onClick={() => { setLoadingError(''); setAttempt(attempt + 1); }}>Retry</button>
              </div>
            ) : <p role="status" className="text-[13px] text-[--text-muted]">Loading…</p>)}

            {ops && !draft && (
              <>
                {inChat.length > 0 && (
                  <section aria-label="In this chat" className="space-y-1.5">
                    <h3 className={sectionTitleClass}>In this chat</h3>
                    <ul className="m-0 list-none space-y-1 p-0">
                      {inChat.map((action) => {
                        const editable = sets.some((saved) => setKey(saved.id ?? '') === action.fnId) || action.ops.some((op) =>
                          hasConfigurableParameters(registry.get(op.name)?.parameters ?? op.operation?.parameters));
                        return (
                          <li key={action.fnId} className="flex items-center gap-1 rounded-lg border border-[--border-subtle] py-1 pl-3 pr-1">
                            <span className="min-w-0 flex-1 truncate text-[13px]">{action.name}</span>
                            {editable && (
                              <button type="button" className={iconButtonClass} aria-label={`Configure ${action.name}`}
                                onClick={() => openSelected(action)}><IconSettings size={16} /></button>
                            )}
                            <button type="button" className={iconButtonClass} aria-label={`Remove ${action.name}`}
                              onClick={() => onActionsChange(selectedActions.filter((item) => item.fnId !== action.fnId))}><IconX size={16} /></button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}

                {allowActionSets && !configureSelected && (
                  <section aria-label="Your action sets" className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <h3 className={sectionTitleClass}>Your action sets</h3>
                      {sets.length > 0 && (
                        <button type="button" className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[--text-primary] hover:bg-[--bg-hover]"
                          onClick={openNewSet}><IconPlus size={14} />New action set</button>
                      )}
                    </div>
                    {sets.length === 0 ? (
                      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-[--border-subtle] px-4 py-7 text-center">
                        <IconListDetails size={24} className="text-[--text-muted]" aria-hidden="true" />
                        <p className="m-0 max-w-[340px] text-[13px] leading-5 text-[--text-secondary]">
                          Group the connector abilities you use together, like Read Email and Send Email, then add them to any chat in one step.
                        </p>
                        <button type="button" onClick={openNewSet}
                          className="flex items-center gap-1.5 rounded-lg bg-[--accent] px-3 py-2 text-[13px] font-medium text-[--accent-fg]">
                          <IconPlus size={15} />Create action set
                        </button>
                      </div>
                    ) : (
                      <ul className="m-0 list-none space-y-1 p-0">
                        {sets.map((set) => {
                          const { abilityIds } = splitActionSet(set, ops);
                          const added = selectedActions.some((action) => action.fnId === setKey(set.id ?? ''));
                          return (
                            <li key={set.id} className="flex items-center gap-1 rounded-lg border border-[--border-subtle] py-1.5 pl-3 pr-1.5">
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[13px] font-medium">{set.name}</div>
                                <div className="truncate text-xs text-[--text-muted]">
                                  {abilityIds.length > 0 ? summarizeAbilities(abilityIds) : `${set.actions.length} saved ${set.actions.length === 1 ? 'operation' : 'operations'}`}
                                </div>
                              </div>
                              <button type="button" className={iconButtonClass} aria-label={`Edit ${set.name}`}
                                onClick={() => openSet(set)}><IconPencil size={15} /></button>
                              <button type="button" disabled={added} aria-label={added ? `${set.name} is in this chat` : `Add ${set.name} to chat`}
                                onClick={() => addSetToChat(set)}
                                className="flex shrink-0 items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-[--text-primary] ring-1 ring-inset ring-[--border-subtle] hover:bg-[--bg-hover] disabled:opacity-60">
                                {added ? <><IconCheck size={13} />Added</> : 'Add'}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                )}
                {!allowActionSets && inChat.length === 0 && (
                  <p className="text-[13px] text-[--text-muted]">Action sets aren&apos;t available for this workspace.</p>
                )}
              </>
            )}

            {ops && draft?.mode === 'set' && (
              <>
                <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
                  <label className="block space-y-1 text-xs text-[--text-secondary]">
                    <span>Name</span>
                    <input className={inputClass} value={draft.name} maxLength={120} placeholder="e.g. Email triage"
                      onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
                  </label>
                  <label className="block space-y-1 text-xs text-[--text-secondary]">
                    <span>Tags <span className="text-[--text-muted]">(optional)</span></span>
                    <input className={inputClass} value={draft.tags} placeholder="work, email"
                      onChange={(event) => setDraft({ ...draft, tags: event.target.value })} />
                  </label>
                </div>

                <section aria-label="Abilities" className="space-y-2">
                  <div className="flex items-baseline justify-between">
                    <h3 className={sectionTitleClass}>Abilities</h3>
                    <span role="status" className="text-xs text-[--text-muted]">{draft.abilityIds.length} selected</span>
                  </div>
                  <div className="relative">
                    <IconSearch size={14} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[--text-muted]" />
                    <input className={`${inputClass} pl-8`} type="search" value={query} placeholder="Search abilities"
                      aria-label="Search abilities" onChange={(event) => setQuery(event.target.value)} />
                  </div>
                  <div className="max-h-[300px] space-y-3 overflow-y-auto pr-1">
                    {loadingConnections && groups.length === 0 && <p className="text-[13px] text-[--text-muted]">Loading connectors…</p>}
                    {!loadingConnections && groups.length === 0 && (
                      <p className="px-1 py-3 text-[13px] leading-5 text-[--text-muted]">
                        {term ? 'No abilities match your search.' : 'No abilities yet. Connect a service from the + menu (Add connector) and its abilities will show up here.'}
                      </p>
                    )}
                    {groups.map(({ category, abilities }) => (
                      <div key={category.id}>
                        <div className="mb-1 flex items-center gap-2 px-1 text-xs font-medium text-[--text-secondary]">
                          {integrationIcon(category.integrationIds[0], 14)}
                          {category.label}
                        </div>
                        <ul className="m-0 list-none space-y-0.5 p-0">
                          {abilities.map((fn) => {
                            const checked = draft.abilityIds.includes(fn.id);
                            const missing = missingAbilities.includes(fn.id);
                            const configurable = checked ? configurableOps(fn.id) : [];
                            return (
                              <li key={fn.id}>
                                <div className="flex items-start gap-1 rounded-lg hover:bg-[--bg-hover]">
                                  <button type="button" role="checkbox" aria-checked={checked}
                                    onClick={() => toggleAbility(fn.id)}
                                    className="flex min-w-0 flex-1 items-start gap-2.5 rounded-lg px-2 py-1.5 text-left">
                                    <span aria-hidden="true" className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded text-[--accent-fg]"
                                      style={{ background: checked ? 'var(--accent)' : 'transparent', border: checked ? 'none' : '1.5px solid var(--border-subtle)' }}>
                                      {checked && <IconCheck size={10} strokeWidth={3} />}
                                    </span>
                                    <span className="min-w-0 flex-1">
                                      <span className="block text-[13px] font-medium">{fn.name}</span>
                                      <span className="block text-xs leading-4 text-[--text-muted]">
                                        {missing ? 'Not available right now. Reconnect its connector or untick it.' : fn.description}
                                      </span>
                                    </span>
                                  </button>
                                  {configurable.length > 0 && (
                                    <button type="button" aria-expanded={expanded === fn.id} aria-label={`Configure ${fn.name}`}
                                      onClick={() => setExpanded(expanded === fn.id ? undefined : fn.id)}
                                      className="mt-1 shrink-0 rounded-lg px-2 py-1 text-xs text-[--text-secondary] hover:text-[--text-primary]">
                                      Configure
                                    </button>
                                  )}
                                </div>
                                {expanded === fn.id && configurable.map((op) => (
                                  <div key={op.name} className="ml-8 mr-2">
                                    <OpParameters op={op} item={items.find((item) => item.name === op.name)}
                                      onChange={(parameters) => updateParameters(op.name, parameters)} />
                                  </div>
                                ))}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ))}
                  </div>
                </section>

                {draft.extras.length > 0 && (
                  <section aria-label="Other saved operations" className="space-y-1.5">
                    <h3 className={sectionTitleClass}>Other saved operations</h3>
                    <p className="m-0 text-xs leading-4 text-[--text-muted]">
                      This set was saved before abilities existed. These operations aren&apos;t part of any ability, so they&apos;re kept as they are.
                    </p>
                    <ul className="m-0 list-none space-y-1 p-0">
                      {draft.extras.map((item) => (
                        <li key={item.name} className="flex items-center gap-1 rounded-lg border border-[--border-subtle] py-0.5 pl-3 pr-1 text-xs">
                          <span className="min-w-0 flex-1 break-words">{item.customName || item.name}{!registry.has(item.name) && ' (unavailable)'}</span>
                          <button type="button" className={iconButtonClass} aria-label={`Remove ${item.name} from set`}
                            onClick={() => setDraft({ ...draft, extras: draft.extras.filter((entry) => entry !== item) })}><IconX size={14} /></button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </>
            )}

            {ops && draft?.mode === 'configure' && (
              <section aria-label="Parameters" className="space-y-1">
                {draft.params.flatMap((item) => {
                  const op = registry.get(item.name);
                  return op && hasConfigurableParameters(op.parameters) ? [{ item, op }] : [];
                }).map(({ item, op }) => (
                  <OpParameters key={item.name} op={op} item={item} onChange={(parameters) => updateParameters(item.name, parameters)} />
                ))}
                {draft.params.some((item) => !registry.has(item.name)) && (
                  <p className="text-xs text-[--text-muted]">Some operations are currently unavailable.</p>
                )}
              </section>
            )}

            {ops && draft && obsolete.length > 0 && (
              <button type="button" className={`${buttonClass} ring-1 ring-inset ring-[--border-subtle]`} onClick={removeObsolete}>
                Remove obsolete parameter values
              </button>
            )}
          </fieldset>
        </div>
        {draft && (
          <footer className="shrink-0 space-y-2 border-t border-[--border-subtle] px-4 py-3">
            {issues.length > 0 && (
              <div role="status" className="max-h-24 overflow-y-auto text-xs text-[--text-secondary]">
                <p className="m-0 font-medium">Needs attention</p>
                <ul className="m-0 list-disc pl-4">{issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
              </div>
            )}
            {saveError && <p role="alert" className="m-0 text-xs text-[--text-secondary]">{saveError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className={buttonClass} disabled={busy} onClick={onClose}>Cancel</button>
              {draft.mode === 'set' && (
                <button type="button" disabled={!canApply} onClick={() => apply(false)}
                  className={`${buttonClass} ring-1 ring-inset ring-[--border-subtle]`}>
                  Save
                </button>
              )}
              <button type="button" disabled={!canApply} onClick={() => apply(true)}
                className="rounded-lg bg-[--accent] px-3 py-2 text-[13px] font-medium text-[--accent-fg] disabled:opacity-50">
                {busy ? 'Saving…' : draft.mode === 'set' ? 'Save and add to chat' : 'Apply'}
              </button>
            </div>
          </footer>
        )}
      </div>
    </dialog>,
    document.body,
  );
}
