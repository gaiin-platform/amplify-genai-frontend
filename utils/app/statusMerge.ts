import { Status } from '@/types/workflow';

const REASONING_ID = 'reasoning';

/**
 * Appends a status to the Home `status` list.
 *
 * Reasoning ("thinking") output arrives as one status per streamed chunk, all
 * with the id "reasoning". The readers of the list join the messages of every
 * reasoning entry and take every other field from the latest one, so a chunk
 * can be folded into the previous entry instead of growing the list:
 *  - the previous entry must be the last entry of the list, so the order of
 *    the reasoning text relative to other statuses is unchanged;
 *  - inProgress, sticky and animated must match, because some readers test
 *    whether ANY entry is in progress or sticky;
 *  - both messages must be strings, because the readers treat a non-string
 *    message differently (one stringifies it, another skips it).
 * The folded entry carries the incoming fields, as the latest chunk would.
 * Any other status is appended unchanged. The input list is never mutated.
 */
export const appendStatus = (list: Status[], status: Status): Status[] => {
  const last = list.length > 0 ? list[list.length - 1] : undefined;
  if (
    status?.id === REASONING_ID &&
    last?.id === REASONING_ID &&
    last.inProgress === status.inProgress &&
    last.sticky === status.sticky &&
    last.animated === status.animated &&
    typeof last.message === 'string' &&
    typeof status.message === 'string'
  ) {
    return [...list.slice(0, -1), { ...status, message: last.message + status.message }];
  }
  return [...list, status];
};
