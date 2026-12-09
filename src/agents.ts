import {
  queryString,
  request,
  requestAttachment,
  requestNoContent,
  requestRaw,
  requireAuthenticatedMode,
  requireSameOriginRequest,
  TrellisAppApiError
} from "./http.js"
import { parseAgentExecutionStreamGrant, type AgentExecutionStreamGrant } from "./agent-stream.js"
import { MAX_INPUT_ATTACHMENT_BYTES, MAX_TURN_ATTACHMENTS } from "./agent-attachments.js"
import type { JsonValue } from "./ontology.js"

const OPERATION = "Agent conversations"
const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024
const ATTACHMENT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const ARTIFACT_ATTACHMENT = /^attachment; filename\*?=[ -~]+$/

function requireAgentAction(): void {
  requireAuthenticatedMode(OPERATION)
  requireSameOriginRequest()
}

export type AgentExecutionTier = "cv-low" | "cv-mid" | "cv-high"

/** Text, attachment references, and the caller's idempotency key for one agent turn. */
export interface SubmitAgentExecutionInput {
  /** Nonblank text, up to 16,384 characters. */
  text: string
  /** 1–128 visible ASCII characters. Reuse the key only for the same turn. */
  idempotencyKey: string
  /** Up to five IDs from uploadAgentAttachment, in the same conversation. */
  attachmentIds?: readonly string[]
  /** An enabled deployment tier. Omit it to use the deployment default. */
  tier?: AgentExecutionTier
}

export interface AgentAttachmentReference {
  id: string
  name: string
  content_type: string
  size_bytes: number
}

export interface UploadAgentAttachmentInput {
  /** A caller-generated UUID. Reuse it when retrying the same file and metadata. */
  attachmentId: string
  filename: string
  contentType: string
  /** Raw attachment bytes, capped at 10 MiB. */
  bytes: Uint8Array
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
  result?: { text: string; widgets?: AgentWidget[] }
}

/** Selects the history that owns the operation. */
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

/** Start a fresh turn from a terminal chat message. */
export type AgentExecutionResubmission = AgentHistorySelection & {
  /** Reuse this key only when retrying the same resubmission. */
  idempotencyKey: string
} & (
  | { mode: "resend"; text?: never }
  | { mode: "edit"; text: string }
)

export type AgentInputKind = "question" | "tool_approval"
export type AgentInputStatus = "pending" | "resolved" | "expired"

/** For questions, answer or dismiss. For tool approvals, approve or deny. */
export type AgentInputResponse =
  | { outcome: "answered"; answers: Record<string, string>; reason?: never }
  | { outcome: "dismissed" | "approved" | "denied"; reason?: string; answers?: never }

/** A submitted input decision. An explicit confirmation is recorded as an approval. */
export type AgentInputDecision = AgentInputResponse | { outcome: "confirmed"; reason?: string; answers?: never }

/** A model question and its suggested options when supplied. */
export interface AgentQuestion {
  /** The key to use in an `answered` response's `answers`. */
  id: string
  text: string
  header?: string
  options?: { label: string; description?: string }[]
  multi_select?: boolean
}

/** The recorded effect of an approved tool action, independent of the approval decision. */
export interface AgentToolEffect {
  id: string
  status: "queued" | "dispatching" | "succeeded" | "failed" | "ambiguous" | "not_dispatched"
}

/** Temporary tool activity from the scoped execution stream. */
export interface AgentToolProgress {
  id: string
  name: string
  status: "running" | "succeeded" | "failed"
}

/** A durable declarative widget shown alongside an assistant response. */
export type AgentWidget = {
  id: string
  version: 1
  title: string
  actions?: { label: string; prompt: string }[]
} & (
  | { kind: "metric"; value: string }
  | { kind: "chart"; points: { label: string; value: number }[] }
  | { kind: "table"; columns: string[]; rows: string[][] }
)

/** A typed input request, with its recorded response and continuation when present. */
export type AgentInputRequest = {
  id: string
  status: AgentInputStatus
  response?: AgentInputResponse
  continuation_execution_id?: string
} & (
  | { kind: "question"; question: { questions: AgentQuestion[] } }
  | { kind: "tool_approval"; tool_approval: { tool_name: string; arguments: Record<string, JsonValue>; confirmation_required?: boolean }; tool_effect?: AgentToolEffect }
)

/** Reduced input state attached to an event or execution output in history. */
export interface AgentInputRequestSummary {
  id: string
  kind: AgentInputKind
  status: AgentInputStatus
  outcome?: AgentInputResponse["outcome"]
  continuation_execution_id?: string
  tool_effect?: AgentToolEffect
}

/** An actionable input request in the session-wide history summary. */
export interface AgentPendingInputRequest {
  id: string
  execution_id: string
  kind: AgentInputKind
  created_at: string
}

/** An explicitly published file belonging to a saved agent output. */
export interface AgentArtifactReference {
  id: string
  name: string
  /** Reported MIME type. Download responses use application/octet-stream. */
  content_type: string
  size_bytes: number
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
    attachments?: AgentAttachmentReference[]
    input_request?: AgentInputRequestSummary
    resubmission?: { source_execution_id: string; mode: AgentExecutionResubmission["mode"] }
  }
  output: {
    status: AgentExecutionStatus
    ended_at?: string
    reason?: string
    text?: string
    input_requests?: AgentInputRequestSummary[]
    artifacts?: AgentArtifactReference[]
    tools?: AgentToolProgress[]
    widgets?: AgentWidget[]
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
 * Use the returned ID and history handle to request a {@link createAgentExecutionStreamGrant}
 * or read the saved result with {@link getAgentExecution}.
 * On HTTP 429, `TrellisAppApiError.retryAfter` carries the API's retry hint when present.
 * Retry the same text and ordered attachment IDs using the same key. A different
 * turn needs a different key. Uploaded attachments total at most 10 MiB per turn.
 */
export async function submitAgentExecution(
  conversationId: string,
  { text, idempotencyKey, attachmentIds, tier }: SubmitAgentExecutionInput
): Promise<AgentExecutionReceipt> {
  requireAgentAction()
  validateIdempotencyKey(idempotencyKey)
  if (attachmentIds) {
    if (attachmentIds.length > MAX_TURN_ATTACHMENTS || new Set(attachmentIds).size !== attachmentIds.length) {
      throw new TrellisAppApiError("A turn requires at most five unique attachment IDs", 400, { error: "invalid_request" })
    }
    attachmentIds.forEach(validateAttachmentId)
  }
  const input = {
    text,
    ...(attachmentIds?.length && { attachment_ids: attachmentIds }),
    ...(tier !== undefined && { tier })
  }
  return request<AgentExecutionReceipt>(`${conversationPath(conversationId)}/executions`, {
    method: "POST", body: { input }, idempotencyKey
  })
}

/**
 * Store one user-scoped file for a conversation. Server-only.
 * Pass its returned ID to submitAgentExecution in the same conversation.
 */
export async function uploadAgentAttachment(
  conversationId: string,
  { attachmentId, filename, contentType, bytes }: UploadAgentAttachmentInput
): Promise<AgentAttachmentReference> {
  requireAgentAction()
  validateAttachmentId(attachmentId)
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_INPUT_ATTACHMENT_BYTES) {
    throw new TrellisAppApiError("An agent attachment must contain between 1 byte and 10 MiB", 400, { error: "invalid_request" })
  }
  const query = queryString({ filename, content_type: contentType })
  const path = `${conversationPath(conversationId)}/attachments/${attachmentId}${query}`
  return requestRaw<AgentAttachmentReference>(path, bytes, "application/octet-stream", "PUT")
}

function validateAttachmentId(id: string): void {
  if (!ATTACHMENT_ID.test(id) || id === "00000000-0000-0000-0000-000000000000") {
    throw new TrellisAppApiError("An agent attachment ID must be a nonzero UUID", 400, { error: "invalid_request" })
  }
}

/**
 * Resend the original input or replace its text in a new execution. Server-only.
 * The original turn stays in history and previous tool decisions do not carry over.
 */
export async function resubmitAgentExecution(
  conversationId: string,
  executionId: string,
  { historyId, idempotencyKey, mode, text }: AgentExecutionResubmission
): Promise<AgentExecutionReceipt> {
  requireAgentAction()
  validateIdempotencyKey(idempotencyKey)
  if (mode === "edit") {
    if (typeof text !== "string" || !text.trim() || text.includes("\0") || [...text].length > 16_384) {
      throw new TrellisAppApiError("Edited text must be nonblank and contain at most 16,384 characters", 400, { error: "invalid_request" })
    }
  } else if (mode !== "resend" || text !== undefined) {
    throw new TrellisAppApiError("Invalid agent execution resubmission", 400, { error: "invalid_request" })
  }
  return request<AgentExecutionReceipt>(
    `${executionPath(conversationId, executionId)}/resubmissions${historyQuery(historyId)}`,
    { method: "POST", body: { mode, text }, idempotencyKey }
  )
}

/** Read the execution status and saved result. Server-only. */
export async function getAgentExecution(
  conversationId: string,
  executionId: string,
  { historyId }: AgentHistorySelection
): Promise<AgentExecution> {
  requireAuthenticatedMode(OPERATION)
  return request<AgentExecution>(`${executionPath(conversationId, executionId)}${historyQuery(historyId)}`)
}

/**
 * Request browser permission to stream one execution. Server-only.
 * Return this grant from an authenticated, non-cacheable app route so the
 * browser can open it using `openAgentExecutionStream` from `/client`.
 * Request a new grant for each reconnect.
 */
export async function createAgentExecutionStreamGrant(
  conversationId: string,
  executionId: string,
  { historyId, signal }: AgentHistorySelection & { signal?: AbortSignal }
): Promise<AgentExecutionStreamGrant> {
  requireAgentAction()
  const data = await request<unknown>(`${executionPath(conversationId, executionId)}/stream-grant${historyQuery(historyId)}`, {
    method: "POST", signal, redirect: "error"
  })
  try {
    return parseAgentExecutionStreamGrant(data)
  } catch {
    throw new TrellisAppApiError("Trellis App API returned an invalid agent stream grant", 502, { error: "invalid_stream_grant" })
  }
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

/**
 * Download a published file from the selected history. Server-only.
 * An authenticated app route can return this attachment response to the browser.
 */
export async function downloadAgentArtifact(
  conversationId: string,
  artifactId: string,
  { historyId, signal }: AgentHistorySelection & { signal?: AbortSignal }
): Promise<Response> {
  requireAuthenticatedMode(OPERATION)
  const path = `${conversationPath(conversationId)}/artifacts/${pathId(artifactId)}${historyQuery(historyId)}`
  const response = await requestAttachment(path, signal)
  const disposition = response.headers.get("Content-Disposition")
  const length = response.headers.get("Content-Length")
  // Fetch decodes compressed responses but preserves their original headers.
  const isEncoded = (response.headers.get("Content-Encoding") ?? "identity").toLowerCase() !== "identity"
  const expectedBytes = length !== null && !isEncoded ? Number(length) : undefined
  if (
    response.status !== 200 || response.headers.get("Content-Type") !== "application/octet-stream" ||
    !disposition || !ARTIFACT_ATTACHMENT.test(disposition) ||
    (length !== null && !/^[0-9]+$/.test(length)) ||
    (expectedBytes !== undefined && expectedBytes > MAX_ARTIFACT_BYTES)
  ) {
    await response.body?.cancel().catch(() => {})
    throw invalidArtifactDownload()
  }
  const bounded = boundArtifactBody(response.body, expectedBytes)
  // Stream identity responses with a verified header. Buffer only when we
  // need to determine the decoded size before committing a response.
  const attachment = expectedBytes === undefined
    ? await bufferArtifactBody(bounded, signal)
    : { body: bounded, size: expectedBytes }
  return new Response(attachment.body, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": disposition,
      "Content-Length": String(attachment.size),
      "Cache-Control": "private, no-store, no-transform",
      "X-Content-Type-Options": "nosniff"
    }
  })
}

function boundArtifactBody(
  body: ReadableStream<Uint8Array> | null,
  expectedBytes: number | undefined
): ReadableStream<Uint8Array> | null {
  if (body === null) {
    if (expectedBytes) throw invalidArtifactDownload()
    return null
  }

  const limit = expectedBytes ?? MAX_ARTIFACT_BYTES
  let size = 0
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength
      if (size > limit) throw invalidArtifactDownload()
      controller.enqueue(chunk)
    },
    flush() {
      if (expectedBytes !== undefined && size !== expectedBytes) throw invalidArtifactDownload()
    }
  }))
}

async function bufferArtifactBody(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal | undefined
): Promise<{ body: ArrayBuffer; size: number }> {
  try {
    const bytes = await new Response(body).arrayBuffer()
    return { body: bytes, size: bytes.byteLength }
  } catch (error) {
    if (signal?.aborted || error instanceof TrellisAppApiError) throw error
    throw invalidArtifactDownload()
  }
}

function invalidArtifactDownload(): TrellisAppApiError {
  return new TrellisAppApiError("Trellis App API returned an invalid attachment", 502, { error: "invalid_artifact_download" })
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
 * was recorded. Follow any `continuation_execution_id` with the same history handle.
 */
export async function respondToAgentInputRequest(
  conversationId: string,
  executionId: string,
  requestId: string,
  response: AgentInputDecision,
  { historyId }: AgentHistorySelection
): Promise<AgentInputRequest> {
  requireAgentAction()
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
  requireAgentAction()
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
  requireAgentAction()
  return requestNoContent(`${conversationPath(conversationId)}/close${historyQuery(historyId)}`, {
    method: "POST"
  })
}

/**
 * Reset the sandbox while retaining the selected session and history. Server-only.
 * Reuse the idempotency key when retrying a reset after a lost response.
 */
export async function resetAgentConversationSandbox(
  conversationId: string,
  { historyId, idempotencyKey }: AgentHistorySelection & { idempotencyKey: string }
): Promise<void> {
  requireAgentAction()
  validateIdempotencyKey(idempotencyKey)
  return requestNoContent(`${conversationPath(conversationId)}/sandbox/reset${historyQuery(historyId)}`, {
    method: "POST",
    idempotencyKey
  })
}

function validateIdempotencyKey(key: string): void {
  if (typeof key !== "string" || key.length === 0 || key.length > 128 || /[^!-~]/.test(key)) {
    throw new TrellisAppApiError(
      "Idempotency key must contain 1–128 visible ASCII characters", 400, { error: "invalid_request" }
    )
  }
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
