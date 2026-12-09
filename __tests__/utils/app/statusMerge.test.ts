import { describe, expect, it } from 'vitest';
import { Status } from '@/types/workflow';
import { appendStatus } from '@/utils/app/statusMerge';
import { mergedList, st, statusSequences } from './fixtures/statusSequences';

const r = (message: any, extra: Partial<Status> = {}): Status =>
  st({ id: 'reasoning', summary: 'Thinking Details:', message, inProgress: true, animated: true, ...extra });
const other = st({ id: 'smart-context', message: 'Analyzing', inProgress: true, animated: true });

const shape = (list: Status[]) => list.map((s) => `${s.id}:${String(s.message)}`);

describe('appendStatus', () => {
  it.each<[string, Status[], Status, string[]]>([
    ['appends to an empty list', [], r('a'), ['reasoning:a']],
    ['merges a reasoning chunk into a trailing reasoning entry with the same flags', [r('a')], r('b'), ['reasoning:ab']],
    ['does not merge across a non-reasoning status', [r('a'), other], r('b'), ['reasoning:a', 'smart-context:Analyzing', 'reasoning:b']],
    ['does not merge when inProgress differs', [r('a')], r('b', { inProgress: false }), ['reasoning:a', 'reasoning:b']],
    ['keeps a final inProgress false entry as its own entry', [r('a'), r('b')].reduce(appendStatus, [] as Status[]), r('', { inProgress: false }), ['reasoning:ab', 'reasoning:']],
    ['does not merge when sticky differs', [r('a')], r('b', { sticky: true }), ['reasoning:a', 'reasoning:b']],
    ['does not merge when animated differs', [r('a')], r('b', { animated: false }), ['reasoning:a', 'reasoning:b']],
    ['does not merge when the incoming message is not a string', [r('a')], r(undefined), ['reasoning:a', 'reasoning:undefined']],
    ['does not merge into a previous entry whose message is not a string', [r(5)], r('b'), ['reasoning:5', 'reasoning:b']],
    ['appends other ids untouched, even when repeated', [other], other, ['smart-context:Analyzing', 'smart-context:Analyzing']],
    ['appends a non-reasoning status after a reasoning entry', [r('a')], other, ['reasoning:a', 'smart-context:Analyzing']],
  ])('%s', (_name, list, incoming, expected) => {
    expect(shape(appendStatus(list, incoming))).toEqual(expected);
  });

  it('gives the merged entry every field of the incoming status, with the joined message', () => {
    const prev = r('a', { summary: 'Old', icon: 'bolt', type: 'old' });
    const incoming = r('b', { summary: 'New', type: 'new' });
    const [merged] = appendStatus([prev], incoming);
    expect(merged).toEqual({ ...incoming, message: 'ab' });
    expect(merged).not.toHaveProperty('icon');
  });

  it('appends other ids as the same object', () => {
    expect(appendStatus([r('a')], other)[1]).toBe(other);
  });

  it('does not mutate the input list or its entries', () => {
    const prev = r('a');
    const list = Object.freeze([Object.freeze(prev)]) as Status[];
    const out = appendStatus(list, r('b'));
    expect(out).not.toBe(list);
    expect(list).toEqual([r('a')]);
    expect(prev.message).toBe('a');
  });

  it('collapses a run of identical-flag reasoning chunks to one entry per run', () => {
    const seq = [r('a'), r('b'), r('c'), other, r('d'), r('e'), r('f', { inProgress: false })];
    expect(shape(mergedList(seq))).toEqual(['reasoning:abc', 'smart-context:Analyzing', 'reasoning:de', 'reasoning:f']);
  });

  it('never makes the list longer than plain appending, over the shared sequences', () => {
    for (const seq of statusSequences) {
      expect(mergedList(seq).length).toBeLessThanOrEqual(seq.length);
    }
  });
});
