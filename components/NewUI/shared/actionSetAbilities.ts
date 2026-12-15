/**
 * Action sets are built from connector abilities (the same "Read Email",
 * "Schedule Meeting"… entries the Connectors menu shows), not from the raw
 * backend operations those abilities are made of.
 *
 * A saved set keeps two things:
 *   - `abilityIds`  what the user picked (the source of truth in the new UI)
 *   - `actions`     the operations those abilities resolve to, kept in step so
 *                   the classic UI and older clients can still read the set
 *
 * Sets saved before abilities existed have no `abilityIds`. They keep working:
 * their `actions` are sent as-is, and when edited we infer the abilities they
 * cover and keep any leftover operations as `extras` rather than dropping them.
 */
import type { ActionItem, ActionSet } from '@/services/actionSetsService';
import type { OpDef } from '@/types/op';
import {
  COMPOSITE_FUNCTION_CATEGORIES,
  type CompositeFunction,
  type CompositeFunctionCategory,
} from '@/utils/app/compositeFunctions';
import { inferSelectedComposites, isCompositeAvailable, resolveOps } from '../views/assistant/toolSelectionModel';

export const findAbility = (id: string): CompositeFunction | undefined => {
  for (const category of COMPOSITE_FUNCTION_CATEGORIES) {
    const fn = category.functions.find((candidate) => candidate.id === id);
    if (fn) return fn;
  }
  return undefined;
};

export interface AbilityGroup {
  category: CompositeFunctionCategory;
  abilities: CompositeFunction[];
}

const isConnected = (category: CompositeFunctionCategory, connected: Set<string>) =>
  category.integrationIds.some((id) => connected.has(id)) &&
  (category.requiresIntegrationIds ?? []).every((id) => connected.has(id));

/**
 * The abilities a user can pick from, grouped by connector.
 *
 * Only connected connectors with at least one deployed operation are listed.
 * Abilities that are already selected always stay visible, so a set never hides
 * something it contains just because a connector was disconnected.
 */
export const getAbilityGroups = (
  connectedIds: string[],
  availableOps: OpDef[],
  selectedIds: string[] = [],
): AbilityGroup[] => {
  const connected = new Set(connectedIds);
  const selected = new Set(selectedIds);
  return COMPOSITE_FUNCTION_CATEGORIES.flatMap((category) => {
    const listed = isConnected(category, connected);
    const abilities = category.functions.filter((fn) =>
      selected.has(fn.id) || (listed && isCompositeAvailable(fn, availableOps)));
    return abilities.length > 0 ? [{ category, abilities }] : [];
  });
};

export const abilityName = (id: string) => findAbility(id)?.name ?? id;

/** "Read Email, Send Email +2" — a one-line summary for list rows. */
export const summarizeAbilities = (abilityIds: string[], max = 3): string => {
  const names = abilityIds.map(abilityName);
  if (names.length <= max) return names.join(', ');
  return `${names.slice(0, max).join(', ')} +${names.length - max}`;
};

/**
 * The operations a set of abilities resolves to, de-duplicated (abilities share
 * operations such as "list messages"). Parameter values the user already chose
 * are carried over from `saved`.
 */
export const itemsForAbilities = (
  abilityIds: string[],
  availableOps: OpDef[],
  saved: ActionItem[] = [],
): ActionItem[] => {
  const savedByName = new Map(saved.map((item) => [item.name, item]));
  const seen = new Set<string>();
  const items: ActionItem[] = [];
  for (const id of abilityIds) {
    const fn = findAbility(id);
    if (!fn) continue;
    for (const op of resolveOps(fn, availableOps)) {
      if (seen.has(op.name)) continue;
      seen.add(op.name);
      const prior = savedByName.get(op.name);
      items.push({ ...prior, name: op.name, parameters: prior?.parameters ?? op.bindings });
    }
  }
  return items;
};

/** Split a saved set into the abilities it was built from and any operations those don't cover. */
export const splitActionSet = (
  set: Pick<ActionSet, 'abilityIds' | 'actions'>,
  availableOps: OpDef[],
): { abilityIds: string[]; extras: ActionItem[] } => {
  if (set.abilityIds) return { abilityIds: set.abilityIds, extras: [] };
  const abilityIds = inferSelectedComposites(
    set.actions.map((action) => ({ name: action.name }) as OpDef),
    availableOps,
  );
  const covered = new Set(itemsForAbilities(abilityIds, availableOps).map((item) => item.name));
  return { abilityIds, extras: set.actions.filter((action) => !covered.has(action.name)) };
};

/** The operations to send when a saved set is added to a chat. */
export const itemsForSet = (set: ActionSet, availableOps: OpDef[]): ActionItem[] =>
  set.abilityIds ? itemsForAbilities(set.abilityIds, availableOps, set.actions) : set.actions;

/** Abilities in `abilityIds` that no longer resolve to anything deployed. */
export const unavailableAbilities = (abilityIds: string[], availableOps: OpDef[]): string[] =>
  abilityIds.filter((id) => {
    const fn = findAbility(id);
    return !fn || !isCompositeAvailable(fn, availableOps);
  });
