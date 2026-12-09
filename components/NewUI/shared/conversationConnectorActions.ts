import type { SelectedAction } from './AttachMenu';
import type { OpDef } from '@/types/op';
import { getOpsForUser } from '@/services/opsService';
import { getManualBindingErrors } from './opParamValidation';

/** Conversation.data key for the New UI's active connector selection. */
export const CONVERSATION_CONNECTOR_ACTIONS_KEY = 'nuiConnectorActions';
export const NEW_CHAT_ACTIONS_KEY = 'amplify_open_new_chat_actions';

/**
 * Read the active New UI connector selection stored on one conversation.
 * Invalid/legacy values are treated as an empty selection rather than leaked
 * into a request.
 */
export const getConversationConnectorActions = (conversation: any): SelectedAction[] => {
  const actions = conversation?.data?.[CONVERSATION_CONNECTOR_ACTIONS_KEY];
  if (!Array.isArray(actions)) return [];
  return actions.filter(
    (action): action is SelectedAction =>
      Boolean(action) &&
      typeof action.fnId === 'string' &&
      typeof action.name === 'string' &&
      Array.isArray(action.ops) &&
      action.ops.every((op: ActionOp) => op && typeof op.name === 'string'),
  );
};

type ActionOp = SelectedAction['ops'][number];

export const opToConfiguredTool = (op: OpDef): ActionOp => ({
  name: op.name,
  ...(op.bindings ? { parameters: op.bindings } : {}),
  operation: {
    tool_name: op.name,
    name: op.name,
    description: op.description,
    id: op.name,
    type: op.type ?? '',
    parameters: op.parameters,
    tags: op.tags ?? [],
    method: op.method,
  },
});

export const hasManualActionBindings = (actions: SelectedAction[]) =>
  actions.some(({ ops }) => ops.some(({ parameters }) =>
    Object.values(parameters ?? {}).some((binding) => binding?.mode === 'manual')));

const collectActionTools = (actions: SelectedAction[]) => {
  const tools = new Map<string, ActionOp>();
  const conflicts = new Set<string>();
  for (const { name: actionName, ops } of actions) {
    for (const op of ops) {
      const previous = tools.get(op.name);
      if (!previous) {
        tools.set(op.name, op);
        continue;
      }
      let parameters = { ...previous.parameters };
      for (const [name, binding] of Object.entries(op.parameters ?? {})) {
        if (!binding) continue;
        const existing = Object.hasOwn(parameters, name) ? parameters[name] : undefined;
        if (existing?.mode === 'manual') {
          if (binding.mode === 'manual' && existing.value !== binding.value) {
            conflicts.add(`${actionName} uses a different manual value for ${op.name} · ${name}. Use the same value or remove one action.`);
          }
        } else if (!existing || binding.mode === 'manual') {
          parameters = { ...parameters, [name]: binding };
        }
      }
      tools.set(op.name, { ...previous, parameters });
    }
  }
  return { tools: Array.from(tools.values()), conflicts: Array.from(conflicts) };
};

export const getConfiguredToolsForActions = (actions: SelectedAction[]) => collectActionTools(actions).tools;
export const getActionBindingConflicts = (actions: SelectedAction[]) => collectActionTools(actions).conflicts;

export const getActionBindingIssues = (actions: SelectedAction[]) => [
  ...actions.flatMap(({ name, ops }) => ops.flatMap((op) =>
    getManualBindingErrors(op.operation?.parameters, op.parameters).map((issue) =>
      `${name} · ${op.name} · ${issue.name}. ${issue.error}`))),
  ...getActionBindingConflicts(actions),
];

/** Refresh only for manual bindings. An old conversation can outlive a connector schema. */
export const refreshManualActionSchemas = async (actions: SelectedAction[]): Promise<SelectedAction[]> => {
  const result = await getOpsForUser();
  if (!result.success || !Array.isArray(result.data)) {
    throw new Error('Could not verify action parameters. Try again.');
  }
  const ops = new Map<string, OpDef>((result.data as OpDef[]).map((op) => [op.name, op]));
  return actions.map((action) => ({
    ...action,
    ops: action.ops.map((op) => {
      if (!Object.values(op.parameters ?? {}).some((binding) => binding?.mode === 'manual')) return op;
      const current = ops.get(op.name);
      return { ...op, operation: { ...op.operation, parameters: current?.parameters } };
    }),
  }));
};

/** Return a conversation copy with its New UI connector selection updated. */
export const withConversationConnectorActions = <T extends { data?: any }>(
  conversation: T,
  actions: SelectedAction[],
): T => ({
  ...conversation,
  data: {
    ...(conversation.data ?? {}),
    [CONVERSATION_CONNECTOR_ACTIONS_KEY]: actions,
  },
});
