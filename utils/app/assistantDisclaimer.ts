/**
 * Appends the assistant's disclaimer (streamed by the backend as `state.currentAssistantDisclaimer`
 * when the selected assistant defines one) to the end of a reply. Shared by the standard chat and
 * the URL assistant page so both show the disclaimer the same way.
 */
export const appendAssistantDisclaimer = (text: string, disclaimer?: unknown): string =>
    typeof disclaimer === 'string' && disclaimer ? `${text}\n\n${disclaimer}` : text;
