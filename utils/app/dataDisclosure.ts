export interface LiveDataDisclosure {
  /** Object name of the PDF, without the storage folder prefix. */
  fileName: string;
  version?: number;
  timestamp?: string;
}

/**
 * Reads the response of `getLatestDataDisclosure()` (a `{ statusCode, body }` envelope whose body is
 * JSON with `latest_agreement`). Returns null when there is no document on file or the response is
 * an error / unreadable.
 */
export const parseLatestDataDisclosure = (result: any): LiveDataDisclosure | null => {
  try {
    if (!result) return null;
    const body = typeof result.body === 'string' ? JSON.parse(result.body) : (result.body ?? result);
    const agreement = body?.latest_agreement;
    if (!agreement?.pdf_id || typeof agreement.pdf_id !== 'string') return null;
    return {
      fileName: agreement.pdf_id.split('/').pop() as string,
      version: agreement.version !== undefined ? Number(agreement.version) : undefined,
      timestamp: agreement.timestamp,
    };
  } catch {
    return null;
  }
};

interface WaitOptions {
  intervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Stop waiting early (e.g. the panel was closed). */
  isCancelled?: () => boolean;
}

/**
 * The upload only puts the PDF in S3; a Lambda then converts it and records the new version.
 * Poll the latest document until the uploaded file is the one on record.
 * Resolves with it, or null if it does not show up within the timeout (or was cancelled).
 */
export const waitForDataDisclosure = async (
  fetchLatest: () => Promise<any>,
  uploadedFileName: string,
  { intervalMs = 3000, timeoutMs = 90000, sleep, isCancelled }: WaitOptions = {},
): Promise<LiveDataDisclosure | null> => {
  const wait = sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const attempts = Math.max(1, Math.ceil(timeoutMs / intervalMs));
  for (let i = 0; i < attempts; i++) {
    if (isCancelled?.()) return null;
    await wait(intervalMs);
    if (isCancelled?.()) return null;
    try {
      const latest = parseLatestDataDisclosure(await fetchLatest());
      if (latest && latest.fileName === uploadedFileName) return latest;
    } catch {
      // a failed check is retried on the next attempt
    }
  }
  return null;
};
