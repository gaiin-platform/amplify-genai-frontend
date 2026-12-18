import type { Message } from '@/types/chat';

/** Most recent messages (about 5 turns) considered for the agent final-answer request. */
export const AGENT_HISTORY_MAX_MESSAGES = 10;
/** Per-message cap; longer messages are truncated with a marker. */
export const AGENT_HISTORY_MAX_MESSAGE_CHARS = 4_000;
/** Total cap (about 4k tokens) across all history messages. */
export const AGENT_HISTORY_MAX_TOTAL_CHARS = 16_000;

export interface AgentHistoryMessage {
    role: 'user' | 'assistant';
    content: string;
}

const TRUNCATION_MARKER = '\n[...truncated]';

/**
 * Bounded, text-only slice of earlier conversation turns for the agent final-answer request.
 *
 * `earlierMessages` must be the messages BEFORE the current user prompt (the prompt itself is
 * repeated in the work-log message). Only user/assistant text is kept: never `data` (agent logs,
 * sources, data sources), tool calls or tool results. Newest messages win when a budget is hit.
 * Consecutive same-role messages are merged and the result starts with a user message, so role
 * alternation stays valid for providers that require it.
 */
export const buildAgentHistory = (earlierMessages: Message[] | undefined): AgentHistoryMessage[] => {
    if (!earlierMessages?.length) return [];

    const usable = earlierMessages.filter(
        (m) =>
            (m.role === 'user' || m.role === 'assistant') &&
            typeof m.content === 'string' &&
            m.content.trim().length > 0 &&
            !m.tool_calls?.length &&
            !m.tool_call_id,
    );

    const picked: AgentHistoryMessage[] = [];
    let total = 0;
    for (let i = usable.length - 1; i >= 0 && picked.length < AGENT_HISTORY_MAX_MESSAGES; i--) {
        let content = usable[i].content.trim();
        if (content.length > AGENT_HISTORY_MAX_MESSAGE_CHARS) {
            content = content.slice(0, AGENT_HISTORY_MAX_MESSAGE_CHARS - TRUNCATION_MARKER.length) + TRUNCATION_MARKER;
        }
        if (total + content.length > AGENT_HISTORY_MAX_TOTAL_CHARS) break;
        total += content.length;
        picked.unshift({ role: usable[i].role as 'user' | 'assistant', content });
    }

    const merged: AgentHistoryMessage[] = [];
    for (const m of picked) {
        const last = merged[merged.length - 1];
        if (last && last.role === m.role) last.content += `\n\n${m.content}`;
        else merged.push({ ...m });
    }
    while (merged.length && merged[0].role !== 'user') merged.shift();
    return merged;
};
