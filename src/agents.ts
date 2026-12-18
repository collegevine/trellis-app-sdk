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
import { getTrellisUser } from "./auth/server.js"
import { getAppConfig } from "./config.js"
import type { JsonValue } from "./ontology.js"
import { canonicalUuid } from "./uuid.js"

const OPERATION = "Agent conversations"
const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024
const ARTIFACT_ATTACHMENT = /^attachment; filename\*?=[ -~]+$/

function requireAgentAction(): void {
  requireAuthenticatedMode(OPERATION)
  requireSameOriginRequest()
}

/** A session for the signed-in subject and selected agent at this school. */
export interface AgentSession {
  session_id: string
  created_at: string
}

export interface ListAgentSessionsOptions {
  /** Filter by creation source. Use "current" for this app or omit for all sources. */
  source?: string
  /** 1–50 sessions per page. Defaults to 25. */
  limit?: number
  /** Pass the previous page's `next` UUID. */
  after?: string
}

export interface AgentSessionPage {
  sessions: AgentSession[]
  next?: string
}

/** Text, attachment references, and the caller's idempotency key for one agent turn. */
export interface SubmitAgentExecutionInput {
  /** Nonblank text, up to 16,384 characters. */
  text: string
  /** 1–128 visible ASCII characters. Reuse the key only for the same turn. */
  idempotencyKey: string
  /** Up to five IDs returned by uploadAgentAttachment or adoptAgentAttachment in this session. */
  attachmentIds?: readonly string[]
}

export interface AgentAttachmentReference {
  id: string
  name: string
  content_type: string
  size_bytes: number
}

interface AgentAttachmentMetadata {
  /** A caller-generated UUID. Reuse it when retrying the same file and metadata. */
  attachmentId: string
  filename: string
  contentType: string
}

export interface AdoptAgentAttachmentInput extends AgentAttachmentMetadata {
  /** An app-owned upload that the signed-in user can use in this session. */
  s3Key: string
}

export interface UploadAgentAttachmentInput extends AgentAttachmentMetadata {
  /** Raw attachment bytes, capped at 10 MiB. */
  bytes: Uint8Array
}

/** The API's receipt for an accepted agent turn. */
export interface AgentExecutionReceipt {
  id: string
  accepted_at: string
  session_id: string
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

/** Options for paging through the selected session's history. */
export interface AgentConversationHistoryOptions {
  /** 1–50 entries per page. The API defaults to 20. */
  limit?: number
  /** Pass the previous page's `next_before` cursor. */
  before?: string
}

/** Start a fresh turn from a terminal chat message. */
export type AgentExecutionResubmission = {
  /** Reuse this key only when retrying the same resubmission. */
  idempotencyKey: string
} & (
  | { mode: "resend"; text?: never }
  | { mode: "edit"; text: string }
)

export type AgentInputKind = "question" | "tool_approval"
export type AgentInputStatus = "pending" | "resolved"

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
export interface AgentConversationHistory extends AgentSession {
  closed_at?: string
  entries: AgentConversationEntry[]
  next_before?: string
  pending_input_requests: AgentPendingInputRequest[]
  has_more_pending_input_requests: boolean
}

/**
 * Create a session for the agent selected by CHAT_AGENT_ID. Server-only.
 * The SDK accepts upper-, lower- and mixed-case UUIDs and sends them in lowercase.
 * Retry with the same key to recover the session ID after a lost response.
 * Creation keys span apps for this person and agent. Generate a fresh
 * crypto.randomUUID() per chat and persist it before the first request.
 */
export async function createAgentSession({ idempotencyKey }: { idempotencyKey: string }): Promise<AgentSession> {
  requireAgentAction()
  validateIdempotencyKey(idempotencyKey)
  return request<AgentSession>(await sessionsPath(), { method: "POST", idempotencyKey })
}

/** List the signed-in subject's sessions with accepted turns for the selected agent. Server-only. */
export async function listAgentSessions({ limit, after, source }: ListAgentSessionsOptions = {}): Promise<AgentSessionPage> {
  requireAuthenticatedMode(OPERATION)
  validateLimit(limit)
  const cursor = after === undefined ? undefined : requireUuid(after, "session")
  if (source !== undefined && (typeof source !== "string" || !source || source.length > 256 || /[^!-~]|,/.test(source))) {
    throw new TrellisAppApiError("Invalid agent session source", 400, { error: "invalid_request" })
  }
  return request<AgentSessionPage>(`${await sessionsPath()}${queryString({ limit, after: cursor, source })}`)
}

/**
 * Accept a text turn for the agent selected by the server SDK. Server-only.
 * The SDK reads CHAT_AGENT_ID from {@link getAppConfig}. A missing or invalid
 * UUID raises `agent_not_configured` (422) before the conversation request.
 * Rails checks access to the requested agent on each call.
 * All agent conversation operations require an authenticated App deployment and
 * a signed-in HQ user, school user or constituent allowed by the live deployment.
 * Impersonated sessions cannot use agent conversations.
 *
 * Use the returned session and execution IDs to request a {@link createAgentExecutionStreamGrant}
 * or read the saved result with {@link getAgentExecution}.
 * On HTTP 429, `TrellisAppApiError.retryAfter` carries the API's retry hint when present.
 * Retry the same text and ordered attachment IDs using the same key. A different
 * turn needs a different key. Uploaded attachments total at most 10 MiB per turn.
 */
export async function submitAgentExecution(
  sessionId: string,
  { text, idempotencyKey, attachmentIds }: SubmitAgentExecutionInput
): Promise<AgentExecutionReceipt> {
  requireAgentAction()
  validateIdempotencyKey(idempotencyKey)
  if (attachmentIds !== undefined && (!Array.isArray(attachmentIds) || attachmentIds.length > MAX_TURN_ATTACHMENTS)) {
    throw new TrellisAppApiError("A turn accepts at most five attachment IDs", 400, { error: "invalid_request" })
  }
  const ids = attachmentIds && Array.from(attachmentIds, id => requireUuid(id, "attachment"))
  if (ids && new Set(ids).size !== ids.length) {
    throw new TrellisAppApiError("A turn requires unique attachment IDs", 400, { error: "invalid_request" })
  }
  const input = { text, ...(ids?.length && { attachment_ids: ids }) }
  return request<AgentExecutionReceipt>(await sessionPath(sessionId, "/executions"), {
    method: "POST", body: { input }, idempotencyKey
  })
}

/**
 * Store one user-scoped file for a conversation. Server-only.
 * Pass its returned ID to submitAgentExecution in the same session.
 */
export async function uploadAgentAttachment(
  sessionId: string,
  { attachmentId, filename, contentType, bytes }: UploadAgentAttachmentInput
): Promise<AgentAttachmentReference> {
  requireAgentAction()
  const id = requireUuid(attachmentId, "attachment")
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_INPUT_ATTACHMENT_BYTES) {
    throw new TrellisAppApiError("An agent attachment must contain between 1 byte and 10 MiB", 400, { error: "invalid_request" })
  }
  const query = queryString({ filename, content_type: contentType })
  const path = await sessionPath(sessionId, `/attachments/${id}${query}`)
  return requestRaw<AgentAttachmentReference>(path, bytes, "application/octet-stream", "PUT")
}

/**
 * Attach a staged file without transferring its bytes through the app server.
 * Server-only. Stage with the browser's `uploadFile(file, { agentSessionId })`.
 * The API checks the signed-in user's session and requires an upload scoped
 * to this app and session. Apply any additional file permissions in your app.
 * Reuse the same attachment UUID and file on retries.
 */
export async function adoptAgentAttachment(
  sessionId: string,
  { attachmentId, s3Key, filename, contentType }: AdoptAgentAttachmentInput
): Promise<AgentAttachmentReference> {
  requireAgentAction()
  const id = requireUuid(attachmentId, "attachment")
  return request<AgentAttachmentReference>(await sessionPath(sessionId, `/attachments/${id}/adopt`), {
    method: "POST", body: { s3_key: s3Key, filename, content_type: contentType }
  })
}

/**
 * Resend the original input or replace its text in a new execution. Server-only.
 * The original turn stays in history and previous tool decisions do not carry over.
 */
export async function resubmitAgentExecution(
  sessionId: string,
  executionId: string,
  { idempotencyKey, mode, text }: AgentExecutionResubmission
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
    await executionPath(sessionId, executionId, "/resubmissions"),
    { method: "POST", body: { mode, text }, idempotencyKey }
  )
}

/** Read the execution status and saved result. Server-only. */
export async function getAgentExecution(
  sessionId: string,
  executionId: string
): Promise<AgentExecution> {
  requireAuthenticatedMode(OPERATION)
  return request<AgentExecution>(await executionPath(sessionId, executionId))
}

/**
 * Request browser permission to stream one execution. Server-only.
 * Return this grant from an authenticated, non-cacheable app route so the
 * browser can open it using `openAgentExecutionStream` from `/client`.
 * Request a new grant for each reconnect.
 */
export async function createAgentExecutionStreamGrant(
  sessionId: string,
  executionId: string,
  { signal }: { signal?: AbortSignal } = {}
): Promise<AgentExecutionStreamGrant> {
  requireAgentAction()
  const data = await request<unknown>(await executionPath(sessionId, executionId, "/stream-grant"), {
    method: "POST", signal
  })
  try {
    return parseAgentExecutionStreamGrant(data)
  } catch {
    throw new TrellisAppApiError("Trellis App API returned an invalid agent stream grant", 502, { error: "invalid_stream_grant" })
  }
}

/** Read one page of accepted events, agent output, and pending input summaries. Server-only. */
export async function getAgentConversationHistory(
  sessionId: string,
  options: AgentConversationHistoryOptions = {}
): Promise<AgentConversationHistory> {
  requireAuthenticatedMode(OPERATION)
  validateLimit(options.limit)
  const query = queryString({ before: options.before, limit: options.limit })
  return request<AgentConversationHistory>(await sessionPath(sessionId, query))
}

/**
 * Download a published file from the selected session. Server-only.
 * An authenticated app route can return this attachment response to the browser.
 */
export async function downloadAgentArtifact(
  sessionId: string,
  artifactId: string,
  { signal }: { signal?: AbortSignal } = {}
): Promise<Response> {
  requireAuthenticatedMode(OPERATION)
  const path = await sessionPath(sessionId, `/artifacts/${requireUuid(artifactId, "artifact")}`)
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
  sessionId: string,
  executionId: string
): Promise<AgentInputRequest[]> {
  requireAuthenticatedMode(OPERATION)
  const { user_input_requests } = await request<{ user_input_requests: AgentInputRequest[] }>(
    await executionPath(sessionId, executionId, "/user-input-requests")
  )
  return user_input_requests
}

/**
 * Record an input response for an execution. Server-only.
 * For an answer, give one string value per question ID. An identical retry
 * returns the recorded result across devices. On HTTP 409, call
 * {@link listAgentInputRequests} to check for an existing decision.
 */
export async function respondToAgentInputRequest(
  sessionId: string,
  executionId: string,
  requestId: string,
  response: AgentInputDecision
): Promise<AgentInputRequest> {
  requireAgentAction()
  return request<AgentInputRequest>(
    await executionPath(sessionId, executionId, `/user-input-requests/${requireUuid(requestId, "input request")}/response`),
    { method: "PUT", body: { response } }
  )
}

/** Cancel one execution. Repeating the cancellation is safe. Server-only. */
export async function cancelAgentExecution(
  sessionId: string,
  executionId: string
): Promise<void> {
  requireAgentAction()
  return requestNoContent(
    await executionPath(sessionId, executionId, "/cancel"),
    { method: "POST" }
  )
}

/** Close after resolving pending requests. A pending request returns HTTP 409. Server-only. */
export async function closeAgentConversation(sessionId: string): Promise<void> {
  requireAgentAction()
  return requestNoContent(await sessionPath(sessionId, "/close"), {
    method: "POST"
  })
}

/**
 * Reset the sandbox while retaining the selected session and history. Server-only.
 * Reuse the idempotency key when retrying a reset after a lost response.
 */
export async function resetAgentConversationSandbox(
  sessionId: string,
  { idempotencyKey }: { idempotencyKey: string }
): Promise<void> {
  requireAgentAction()
  validateIdempotencyKey(idempotencyKey)
  return requestNoContent(await sessionPath(sessionId, "/sandbox/reset"), {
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

function validateLimit(limit: number | undefined): void {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 50)) {
    throw new TrellisAppApiError("Limit must be an integer from 1 to 50", 400, { error: "invalid_request" })
  }
}

function requireUuid(id: string, kind: string): string {
  const uuid = canonicalUuid(id)
  if (!uuid) {
    throw new TrellisAppApiError(`An agent ${kind} ID must be a nonzero UUID`, 400, { error: "invalid_request" })
  }
  return uuid
}

async function sessionsPath(): Promise<string> {
  // Config uses deployment credentials alone. Check the caller before loading it.
  if (!getTrellisUser()) {
    throw new TrellisAppApiError("Agent conversations require a live user session", 401, null)
  }
  const config = await getAppConfig().catch(() => {
    throw new TrellisAppApiError("Unable to load app settings", 502, { error: "app_config_unavailable" })
  })
  const agentId = canonicalUuid(config?.CHAT_AGENT_ID)
  if (!agentId) {
    throw new TrellisAppApiError("Set CHAT_AGENT_ID to a valid Orchestrator agent UUID", 422, {
      error: "agent_not_configured"
    })
  }
  return `/trellis/api/v1/orchestrator_agents/${agentId}/sessions`
}

async function sessionPath(sessionId: string, suffix: string): Promise<string> {
  const id = requireUuid(sessionId, "session")
  return `${await sessionsPath()}/${id}${suffix}`
}

function executionPath(sessionId: string, executionId: string, suffix = ""): Promise<string> {
  return sessionPath(sessionId, `/executions/${requireUuid(executionId, "execution")}${suffix}`)
}
