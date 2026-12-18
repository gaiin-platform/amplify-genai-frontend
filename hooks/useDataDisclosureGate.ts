import { useCallback, useEffect, useState } from 'react';
import { DataDisclosureContent, fetchDataDisclosureStatus } from '@/services/dataDisclosureService';

export type DataDisclosureGateStatus = 'off' | 'loading' | 'accepted' | 'required' | 'error';

/** Same exemptions as the home page: feature off, or running on localhost. */
export const isDataDisclosureEnforced = (featureOn: boolean | undefined): boolean =>
    !!featureOn && typeof window !== 'undefined' && window.location.hostname !== 'localhost';

/**
 * Data Disclosure Agreement decision for pages that do not run the home page's loader (the URL
 * assistant page). `featureOn` is `featureFlags.dataDisclosure`; pass `undefined` until flags are
 * known. A failed decision lookup fails closed (`error`, with `retry`).
 */
export const useDataDisclosureGate = (featureOn: boolean | undefined, ready = true) => {
    const enforced = isDataDisclosureEnforced(featureOn);
    const [status, setStatus] = useState<DataDisclosureGateStatus>(enforced ? 'loading' : 'off');
    const [disclosure, setDisclosure] = useState<DataDisclosureContent | null>(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (!ready) return;
        if (!enforced) {
            setStatus('off');
            return;
        }
        let active = true;
        setStatus('loading');
        fetchDataDisclosureStatus()
            .then((result) => {
                if (!active) return;
                setDisclosure(result.disclosure);
                setStatus(result.accepted ? 'accepted' : 'required');
            })
            .catch((error) => {
                console.error('Failed to check data disclosure decision:', error);
                if (active) setStatus('error');
            });
        return () => { active = false; };
    }, [enforced, ready, attempt]);

    const markAccepted = useCallback(() => setStatus('accepted'), []);
    const retry = useCallback(() => setAttempt((n) => n + 1), []);
    return { status, disclosure, markAccepted, retry };
};
