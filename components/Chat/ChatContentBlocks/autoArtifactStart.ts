/**
 * Decision for AutoArtifactsBlock's one-shot "start generating the artifact" effect.
 *
 * The block used to be remounted on every streamed token, so each fresh instance made this decision
 * once, with whatever `ready` was at that moment, and the instance that happened to mount after the
 * stream ended (`ready` true) started the artifact. The block now stays mounted while the request
 * streams in, so the decision must be made when `ready` becomes true, not at mount.
 *
 * - `'wait'`:  not ready yet (the message is still streaming); keep the one-shot unused.
 * - `'skip'`:  ready, but nothing to do (already prompted, or the message already has a status, or
 *              something else is streaming); the one-shot is consumed.
 * - `'start'`: ready and eligible; start generating. The one-shot is consumed.
 */
export type ArtifactStartDecision = 'wait' | 'skip' | 'start';

export const decideArtifactStart = (state: {
  ready: boolean;
  alreadyPrompted: boolean;
  artifactStatus: unknown;
  artifactIsStreaming: boolean;
  messageIsStreaming: boolean;
}): ArtifactStartDecision => {
  if (state.alreadyPrompted) return 'skip';
  if (!state.ready) return 'wait';
  if (state.artifactStatus || state.artifactIsStreaming || state.messageIsStreaming) return 'skip';
  return 'start';
};
