/**
 * How a test says which features it covers: `annotation: [...covers('chat.stop@flow')]`.
 * The depth says what the test proves: loads (the page opens), reads (it shows real data), flow (the action is
 * carried out and checked). `npm run coverage -- --check` fails on an unknown id or a missing depth.
 */
export const covers = (...refs: string[]): { type: 'feature'; description: string }[] => refs.map((description) => ({ type: 'feature' as const, description }));
