import { Status } from '@/types/workflow';
import { appendStatus } from '@/utils/app/statusMerge';

/** A status as the dispatch sites build it (newStatus fills summary/type/inProgress). */
export const st = (fields: Partial<Status> & { id: string }): Status => ({
  summary: '',
  message: '',
  type: 'info',
  inProgress: false,
  ...fields,
});

const chunk = (message: any, extra: Partial<Status> = {}): Status =>
  st({ id: 'reasoning', summary: 'Thinking Details:', message, icon: 'bolt', inProgress: true, animated: true, ...extra });

/** Hand-picked sequences for the cases the merge rule has to respect. */
const handPicked: Status[][] = [
  [],
  [chunk('a')],
  [chunk('Let '), chunk('me '), chunk('think.')],
  // A non-reasoning status between chunks.
  [chunk('a'), st({ id: 'smart-context', message: 'x', inProgress: true }), chunk('b'), chunk('c')],
  // The closing entry of a reasoning run is not in progress.
  [chunk('a'), chunk('b'), chunk('', { inProgress: false })],
  [chunk('a'), chunk('b', { inProgress: false }), chunk('c')],
  // Sticky and animated changes mid-run.
  [chunk('a'), chunk('b', { sticky: true }), chunk('c', { sticky: true }), chunk('d')],
  [chunk('a', { inProgress: false, sticky: true }), chunk('b', { inProgress: false })],
  [chunk('a', { inProgress: false }), chunk('b', { inProgress: false, sticky: true })],
  [chunk('a', { animated: false }), chunk('b'), chunk('c', { animated: false })],
  // Later chunks change fields the consumers take from the latest entry.
  [chunk('a', { summary: 'One', icon: 'bolt' }), chunk('b', { summary: 'Two', icon: 'info' })],
  // Non-string messages (meta from the stream is not typed).
  [chunk('a'), chunk(undefined), chunk('b'), chunk(null), chunk(7), chunk('c')],
  // Other ids, including repeated ones the consumers reduce to the latest.
  [st({ id: 'mcp_tool_1', message: 'Running x', inProgress: true }), chunk('a'),
    st({ id: 'mcp_tool_1', message: 'Done x' }), chunk('b'), chunk('c')],
  // A tool call status in the agent's flat format.
  [chunk('a'), st({ id: 'agent', summary: 'Calling: search', message: 'Calling: search\n   with:\n      q: "x"', inProgress: true }), chunk('b')],
];

/** Deterministic pseudo-random sequences (fixed-seed LCG), so a failure is reproducible. */
const generated = (count: number, seed: number): Status[][] => {
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
  const out: Status[][] = [];
  for (let n = 0; n < count; n++) {
    const len = 1 + Math.floor(rnd() * 14);
    const seq: Status[] = [];
    for (let k = 0; k < len; k++) {
      const r = rnd();
      if (r < 0.65) {
        seq.push(chunk(pick<any>(['a', 'b', ' ', '', 'xyz', undefined, 3]), {
          inProgress: pick([true, true, true, false]),
          sticky: pick([undefined, undefined, true, false]),
          animated: pick([true, true, false, undefined]),
          summary: pick(['Thinking Details:', 'Thought']),
        }));
      } else {
        seq.push(st({
          id: pick(['smart-context', 'mcp_tool_1', 'mcp_tool_2', 'agent']),
          message: pick(['m1', 'm2', 'Calling: search\n   with:\n      q: "x"']),
          summary: pick(['s', 'Calling: search']),
          inProgress: pick([true, false]),
          sticky: pick([undefined, true]),
        }));
      }
    }
    out.push(seq);
  }
  return out;
};

export const statusSequences: Status[][] = [...handPicked, ...generated(400, 361)];

/** The list the reducer builds from a sequence of `append` dispatches. */
export const mergedList = (seq: Status[]): Status[] => seq.reduce(appendStatus, [] as Status[]);
