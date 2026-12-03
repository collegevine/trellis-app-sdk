import {
  queryString,
  request,
  requestNoContent,
  requireAuthenticatedMode,
  TrellisAppApiError
} from "./http.js"
import type { JsonValue } from "./ontology.js"

const OPERATION = "Agent conversations"

/** Text and the caller's idempotency key for a single agent turn. */
export interface SubmitAgentExecutionInput {
  /** Nonblank text, up to 16,384 characters. */
  text: string
  /** 1–128 visible ASCII characters. Reuse the key only for the same turn. */
  idempotencyKey: string
}

/** The API's receipt for an accepted agent turn. */
export interface AgentExecutionReceipt {
  id: string
  accepted_at: string
  /** Opaque history handle required for status and controls. */
  history_id: string
}

export type AgentExecutionStatus = "pending" | "running" | "completed" | "failed" | "canceled"

/** The latest status and saved result of one agent execution. */
export interface AgentExecution {
  id: string
  accepted_at: string
  status: AgentExecutionStatus
  ended_at?: string
  reason?: string
  result?: { text: string }
}

/** Selects the history that owns an execution or is being closed. */
export interface AgentHistorySelection {
  /** Use the opaque `history_id` from the submit receipt or history response. */
  historyId: string
}

/**
 * Options for paging through a conversation's history.
 * Pass the previous page's `next_before` together with its `history_id`.
 */
export type AgentConversationHistoryOptions = {
  /** Omit to open the current history; use `previous_history_id` to open an older binding. */
  historyId?: string
  /** 1–50; the API defaults to 20. */
  limit?: number
} & (
  | { before?: never }
  | { historyId: string; before?: string }
)

export type AgentInputKind = "question" | "tool_approval"
export type AgentInputStatus = "pending" | "resolved" | "expired"

/** For questions, answer or dismiss. For tool approvals, approve or deny. */
export type AgentInputResponse =
  | { outcome: "answered"; answers: Record<string, string>; reason?: never }
  | { outcome: "dismissed" | "approved" | "denied"; reason?: string; answers?: never }

/** A model question and its suggested options when supplied. */
export interface AgentQuestion {
  /** The key to use in an `answered` response's `answers`. */
  id: string
  text: string
  header?: string
  options?: { label: string; description?: string }[]
  multi_select?: boolean
}

/** A typed input request, with its recorded response and continuation when present. */
export type AgentInputRequest = {
  id: string
  status: AgentInputStatus
  response?: AgentInputResponse
  continuation_execution_id?: string
} & (
  | { kind: "question"; question: { questions: AgentQuestion[] } }
  | { kind: "tool_approval"; tool_approval: { tool_name: string; arguments: Record<string, JsonValue> } }
)

/** Reduced input state attached to an event or execution output in history. */
export interface AgentInputRequestSummary {
  id: string
  kind: AgentInputKind
  status: AgentInputStatus
  outcome?: AgentInputResponse["outcome"]
  continuation_execution_id?: string
}

/** An actionable input request in the session-wide history summary. */
export interface AgentPendingInputRequest {
  id: string
  execution_id: string
  kind: AgentInputKind
  created_at: string
}

/** An accepted event and the corresponding saved agent output. */
export interface AgentConversationEntry {
  id: string
  accepted_at: string
  event: {
    id: string
    kind: string
    text?: string
    input_request?: AgentInputRequestSummary
  }
  output: {
    status: AgentExecutionStatus
    ended_at?: string
    reason?: string
    text?: string
    input_requests?: AgentInputRequestSummary[]
  }
}

/** One newest-first page of a conversation, including pending inputs across the session. */
export interface AgentConversationHistory {
  conversation_id: string
  history_id: string
  previous_history_id?: string
  created_at: string
  closed_at?: string
  entries: AgentConversationEntry[]
  next_before?: string
  pending_input_requests: AgentPendingInputRequest[]
  has_more_pending_input_requests: boolean
}

/**
 * Accept a text turn for the App's configured agent. Server-only.
 * All agent conversation operations require an authenticated App deployment and
 * a signed-in HQ operator permitted by the API.
 *
 * Poll with {@link getAgentExecution} using the returned ID and history handle.
 * On HTTP 429, `TrellisAppApiError.retryAfter` carries the API's retry hint when present.
 * Retry the same text using the same key. A different turn needs a different key.
 */
export async function submitAgentExecution(
  conversationId: string,
  { text, idempotencyKey }: SubmitAgentExecutionInput
): Promise<AgentExecutionReceipt> {
  requireAuthenticatedMode(OPERATION)
  if (
    typeof idempotencyKey !== "string" || idempotencyKey.length === 0 ||
    idempotencyKey.length > 128 || /[^!-~]/.test(idempotencyKey)
  ) {
    throw new TrellisAppApiError(
      "Idempotency key must contain 1–128 visible ASCII characters", 400, { error: "invalid_request" }
    )
  }
  return request<AgentExecutionReceipt>(`${conversationPath(conversationId)}/executions`, {
    method: "POST",
    body: { input: { text } },
    idempotencyKey
  })
}

/** Poll once for the execution status and its saved result. Server-only. */
export async function getAgentExecution(
  conversationId: string,
  executionId: string,
  { historyId }: AgentHistorySelection
): Promise<AgentExecution> {
  requireAuthenticatedMode(OPERATION)
  return request<AgentExecution>(`${executionPath(conversationId, executionId)}${historyQuery(historyId)}`)
}

/** Read one page of accepted events, agent output, and pending input summaries. Server-only. */
export async function getAgentConversationHistory(
  conversationId: string,
  options: AgentConversationHistoryOptions = {}
): Promise<AgentConversationHistory> {
  requireAuthenticatedMode(OPERATION)
  if (options.before !== undefined && !options.historyId) {
    throw new TrellisAppApiError("A history ID is required when paging before a cursor", 400, { error: "invalid_request" })
  }
  const query = queryString({ history_id: options.historyId, before: options.before, limit: options.limit })
  return request<AgentConversationHistory>(`${conversationPath(conversationId)}${query}`)
}

/** List an execution's typed questions and tool approvals, including resolved inputs. Server-only. */
export async function listAgentInputRequests(
  conversationId: string,
  executionId: string,
  { historyId }: AgentHistorySelection
): Promise<AgentInputRequest[]> {
  requireAuthenticatedMode(OPERATION)
  const { user_input_requests } = await request<{ user_input_requests: AgentInputRequest[] }>(
    `${executionPath(conversationId, executionId)}/user-input-requests${historyQuery(historyId)}`
  )
  return user_input_requests
}

/**
 * Record an input response for an execution. Server-only.
 * For an answer, give one string value per question ID. An identical retry
 * under the same grant returns the recorded result. If a grant change causes
 * HTTP 409 `conversation_grant_changed`, use {@link listAgentInputRequests}
 * with the original execution and history IDs to check whether the response
 * was recorded. Poll any `continuation_execution_id` with the same history handle.
 */
export async function respondToAgentInputRequest(
  conversationId: string,
  executionId: string,
  requestId: string,
  response: AgentInputResponse,
  { historyId }: AgentHistorySelection
): Promise<AgentInputRequest> {
  requireAuthenticatedMode(OPERATION)
  return request<AgentInputRequest>(
    `${executionPath(conversationId, executionId)}/user-input-requests/${pathId(requestId)}/response${historyQuery(historyId)}`,
    { method: "PUT", body: { response } }
  )
}

/** Cancel one execution. Repeating the cancellation is safe. Server-only. */
export async function cancelAgentExecution(
  conversationId: string,
  executionId: string,
  { historyId }: AgentHistorySelection
): Promise<void> {
  requireAuthenticatedMode(OPERATION)
  return requestNoContent(
    `${executionPath(conversationId, executionId)}/cancel${historyQuery(historyId)}`,
    { method: "POST" }
  )
}

/** Close the selected session, retaining its readable history. Server-only. */
export async function closeAgentConversation(
  conversationId: string,
  { historyId }: AgentHistorySelection
): Promise<void> {
  requireAuthenticatedMode(OPERATION)
  return requestNoContent(`${conversationPath(conversationId)}/close${historyQuery(historyId)}`, {
    method: "POST"
  })
}

function conversationPath(conversationId: string): string {
  return `agents/conversations/${pathId(conversationId)}`
}

function executionPath(conversationId: string, executionId: string): string {
  return `${conversationPath(conversationId)}/executions/${pathId(executionId)}`
}

function historyQuery(historyId: string): string {
  return queryString({ history_id: historyId })
}

function pathId(id: string): string {
  // URL parsing normalizes dot segments even after encodeURIComponent.
  if (id === "" || id === "." || id === "..") {
    throw new TrellisAppApiError("Invalid agent conversation path ID", 400, { error: "invalid_request" })
  }
  return encodeURIComponent(id)
}
