import { describe, expect, it } from 'vitest';
import {
  findAbility,
  getAbilityGroups,
  itemsForAbilities,
  itemsForSet,
  splitActionSet,
  summarizeAbilities,
  unavailableAbilities,
} from '@/components/NewUI/shared/actionSetAbilities';
import { COMPOSITE_FUNCTION_CATEGORIES } from '@/utils/app/compositeFunctions';
import type { OpDef } from '@/types/op';

const op = (name: string, extra: Partial<OpDef> = {}) => ({ name, ...extra }) as OpDef;
const allOpNames = Array.from(new Set(COMPOSITE_FUNCTION_CATEGORIES.flatMap((c) => c.functions.flatMap((f) => f.operations))));
const liveOps = allOpNames.map((name) => op(name));

describe('ability catalogue', () => {
  it('has unique ability ids, so a saved id always means one ability', () => {
    const ids = COMPOSITE_FUNCTION_CATEGORIES.flatMap((c) => c.functions.map((f) => f.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('getAbilityGroups', () => {
  it('lists only connected connectors that have deployed operations', () => {
    const groups = getAbilityGroups(['microsoft_outlook'], liveOps);
    expect(groups.map((g) => g.category.id)).toEqual(['outlook']);
    expect(groups[0].abilities.map((a) => a.id)).toContain('readEmail');
  });

  it('hides abilities whose operations are not deployed', () => {
    const groups = getAbilityGroups(['microsoft_outlook'], [op('microsoftListMessages')]);
    const ids = groups.flatMap((g) => g.abilities.map((a) => a.id));
    expect(ids).toContain('readEmail');
    expect(ids).not.toContain('sendEmail');
  });

  it('keeps an already-selected ability visible after its connector is disconnected', () => {
    expect(getAbilityGroups([], liveOps)).toEqual([]);
    const groups = getAbilityGroups([], liveOps, ['readEmail']);
    expect(groups.flatMap((g) => g.abilities.map((a) => a.id))).toEqual(['readEmail']);
  });
});

describe('itemsForAbilities', () => {
  it('resolves abilities to operations once, even when abilities share them', () => {
    const names = itemsForAbilities(['readEmail', 'searchEmails'], liveOps).map((i) => i.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain('microsoftListMessages');
  });

  it('carries over parameter values already chosen for an operation', () => {
    const parameters = { top: { mode: 'manual', value: '5' } } as any;
    const items = itemsForAbilities(['readEmail'], liveOps, [{ name: 'microsoftListMessages', parameters }]);
    expect(items.find((i) => i.name === 'microsoftListMessages')?.parameters).toEqual(parameters);
  });

  it('ignores unknown ability ids and operations that are not deployed', () => {
    expect(itemsForAbilities(['noSuchAbility'], liveOps)).toEqual([]);
    expect(itemsForAbilities(['readEmail'], [])).toEqual([]);
  });
});

describe('saved sets', () => {
  const readEmail = findAbility('readEmail')!;

  it('re-resolves a set from its abilities, so newly deployed operations are picked up', () => {
    const items = itemsForSet({ name: 's', tags: [], abilityIds: ['readEmail'], actions: [] }, liveOps);
    expect(items.map((i) => i.name)).toEqual(expect.arrayContaining(readEmail.operations));
  });

  it('sends a set saved before abilities existed exactly as it was saved', () => {
    const actions = [{ name: 'someLegacyOp' }];
    expect(itemsForSet({ name: 's', tags: [], actions }, liveOps)).toBe(actions);
  });

  it('infers abilities for a legacy set and keeps the operations no ability covers', () => {
    const actions = [...readEmail.operations.map((name) => ({ name })), { name: 'someLegacyOp' }];
    const { abilityIds, extras } = splitActionSet({ actions }, liveOps);
    expect(abilityIds).toContain('readEmail');
    expect(extras).toEqual([{ name: 'someLegacyOp' }]);
  });

  it('never reports extras for a set that already stores its abilities', () => {
    expect(splitActionSet({ abilityIds: ['readEmail'], actions: [{ name: 'gone' }] }, liveOps))
      .toEqual({ abilityIds: ['readEmail'], extras: [] });
  });

  it('flags abilities that no longer resolve to anything', () => {
    expect(unavailableAbilities(['readEmail', 'noSuchAbility'], [op('microsoftListMessages')])).toEqual(['noSuchAbility']);
  });
});

describe('summarizeAbilities', () => {
  it('names the first few abilities and counts the rest', () => {
    expect(summarizeAbilities(['readEmail', 'sendEmail'])).toBe('Read Email, Send Email');
    expect(summarizeAbilities(['readEmail', 'sendEmail', 'searchEmails', 'draftEmail', 'deleteEmail'])).toMatch(/ \+2$/);
  });
});
