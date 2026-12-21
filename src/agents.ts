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
import {
  MAX_INPUT_ATTACHMENT_BYTES,
  MAX_TURN_ATTACHMENTS,
  parseAttachmentTicket,
  type AgentAttachmentTicket
} from "./agent-attachments.js"
import { ENV_UPLOADS_MAX_BYTES } from "./env.js"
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
  /** Up to five IDs returned by `uploadAttachment` or `completeAttachment` in this session. */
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

export interface PrepareAgentAttachmentInput extends AgentAttachmentMetadata {
  sizeBytes: number
  /** Lowercase hexadecimal SHA-256 of the exact file. */
  sha256: string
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

/** Server-side conversations with one agent. Each call uses the current request's credentials. */
export interface AgentClient {
  /**
   * Create a session. Save a fresh `crypto.randomUUID()` before the first request
   * and retry with the same key to recover the session ID after a lost response.
   * Creation keys span apps for this person and agent.
   */
  createSession(options: { idempotencyKey: string }): Promise<AgentSession>

  /** List this person's sessions with accepted turns, optionally filtered by source. */
  listSessions(options?: ListAgentSessionsOptions): Promise<AgentSessionPage>

  /**
   * Submit a turn. Use the execution ID to stream the reply or read the saved result.
   * Retry the same text and ordered attachment IDs with the same key. A different
   * turn needs a fresh key. Attachments total at most 10 MiB per turn.
   * On HTTP 429, `TrellisAppApiError.retryAfter` carries the API's retry hint when present.
   */
  submitExecution(sessionId: string, input: SubmitAgentExecutionInput): Promise<AgentExecutionReceipt>

  /** Upload a file from the server. Pass the returned ID to `submitExecution` in this session. */
  uploadAttachment(sessionId: string, input: UploadAgentAttachmentInput): Promise<AgentAttachmentReference>

  /** Reserve an attachment for a direct browser upload. Return the ticket with Cache-Control: no-store. */
  prepareAttachment(sessionId: string, input: PrepareAgentAttachmentInput): Promise<AgentAttachmentTicket>

  /** Verify an uploaded file and return its reference. Safe to retry with the same ID. */
  completeAttachment(sessionId: string, attachmentId: string): Promise<AgentAttachmentReference>

  /**
   * Resend the original input or replace its text in a new execution.
   * The original turn stays in history and previous tool decisions do not carry over.
   */
  resubmitExecution(sessionId: string, executionId: string, input: AgentExecutionResubmission): Promise<AgentExecutionReceipt>

  /** Read the execution status and saved result. */
  getExecution(sessionId: string, executionId: string): Promise<AgentExecution>

  /**
   * Return this grant from an authenticated, non-cacheable app route so the
   * browser can open it using `openAgentExecutionStream` from `/client`.
   * Request a new grant for each reconnect.
   */
  createExecutionStreamGrant(
    sessionId: string,
    executionId: string,
    options?: { signal?: AbortSignal }
  ): Promise<AgentExecutionStreamGrant>

  /** Read one page of accepted events, agent output, and pending input summaries. */
  getHistory(sessionId: string, options?: AgentConversationHistoryOptions): Promise<AgentConversationHistory>

  /** Return a private attachment response that an authenticated route can send to the browser. */
  downloadArtifact(sessionId: string, artifactId: string, options?: { signal?: AbortSignal }): Promise<Response>

  /** List an execution's questions and tool approvals, including resolved inputs. */
  listInputRequests(sessionId: string, executionId: string): Promise<AgentInputRequest[]>

  /**
   * Record a decision. Supply one string per question ID for answers.
   * Identical retries return the recorded result across devices. On HTTP 409,
   * use `listInputRequests` to check for an existing decision.
   */
  respondToInputRequest(
    sessionId: string,
    executionId: string,
    requestId: string,
    response: AgentInputDecision
  ): Promise<AgentInputRequest>

  /** Cancel one execution. Repeating the cancellation is safe. */
  cancelExecution(sessionId: string, executionId: string): Promise<void>

  /** Close after resolving pending requests. A pending request returns HTTP 409. */
  closeConversation(sessionId: string): Promise<void>

  /** Reset the sandbox and retain history. Reuse the key when retrying after a lost response. */
  resetConversationSandbox(sessionId: string, options: { idempotencyKey: string }): Promise<void>
}

/**
 * Select an agent by its Orchestrator UUID. Server-only.
 *
 * Create a client for each agent your app uses. The client retains only the
 * normalized path. Each operation requires an authenticated deployment and a
 * signed-in, non-impersonated user or constituent. Rails checks access on every call.
 *
 * @param agentId - Nonzero UUID in any letter case. Invalid IDs throw
 * `TrellisAppApiError` (400, `invalid_request`) before any request.
 * @example
 * ```ts
 * const advisor = agent(advisorId)
 * const page = await advisor.listSessions({ source: "current" })
 * ```
 */
export function agent(agentId: string): AgentClient {
  const sessionsPath = `orchestrator_agents/${requireUuid(agentId, "agent")}/sessions`

  function sessionPath(sessionId: string, suffix = ""): string {
    return `${sessionsPath}/${requireUuid(sessionId, "session")}${suffix}`
  }

  function executionPath(sessionId: string, executionId: string, suffix = ""): string {
    return sessionPath(sessionId, `/executions/${requireUuid(executionId, "execution")}${suffix}`)
  }

  return {
    async createSession({ idempotencyKey }) {
      requireAgentAction()
      validateIdempotencyKey(idempotencyKey)
      return request<AgentSession>(sessionsPath, { method: "POST", idempotencyKey })
    },

    async listSessions({ limit, after, source } = {}) {
      requireAuthenticatedMode(OPERATION)
      validateLimit(limit)
      const cursor = after === undefined ? undefined : requireUuid(after, "session")
      if (source !== undefined && (typeof source !== "string" || !source || source.length > 256 || /[^!-~]|,/.test(source))) {
        throw new TrellisAppApiError("Invalid agent session source", 400, { error: "invalid_request" })
      }
      return request<AgentSessionPage>(`${sessionsPath}${queryString({ limit, after: cursor, source })}`)
    },

    async submitExecution(sessionId, { text, idempotencyKey, attachmentIds }) {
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
      return request<AgentExecutionReceipt>(sessionPath(sessionId, "/executions"), {
        method: "POST", body: { input }, idempotencyKey
      })
    },

    async uploadAttachment(sessionId, { attachmentId, filename, contentType, bytes }) {
      requireAgentAction()
      const id = requireUuid(attachmentId, "attachment")
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_INPUT_ATTACHMENT_BYTES) {
        throw new TrellisAppApiError("An agent attachment must contain between 1 byte and 10 MiB", 400, { error: "invalid_request" })
      }
      const query = queryString({ filename, content_type: contentType })
      const path = sessionPath(sessionId, `/attachments/${id}${query}`)
      return requestRaw<AgentAttachmentReference>(path, bytes, "application/octet-stream", "PUT")
    },

    async prepareAttachment(sessionId, { attachmentId, filename, contentType, sizeBytes, sha256 }) {
      requireAgentAction()
      const id = requireUuid(attachmentId, "attachment")
      const appLimit = Number(process.env[ENV_UPLOADS_MAX_BYTES] ?? MAX_INPUT_ATTACHMENT_BYTES)
      if (!Number.isInteger(appLimit) || !Number.isInteger(sizeBytes) || sizeBytes < 1 ||
          sizeBytes > Math.min(appLimit, MAX_INPUT_ATTACHMENT_BYTES) ||
          typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) || typeof contentType !== "string") {
        throw new TrellisAppApiError("Invalid attachment metadata", 400, { error: "invalid_request" })
      }
      const path = sessionPath(sessionId, "/attachments")
      try {
        const data = await request(path, {
          method: "POST",
          body: { id, name: filename, content_type: contentType.toLowerCase(), size_bytes: sizeBytes, sha256 }
        })
        const ticket = parseAttachmentTicket(data, id)
        if (ticket) return ticket
      } catch (error) {
        throw attachmentTicketError(error)
      }
      throw attachmentTicketError()
    },

    async completeAttachment(sessionId, attachmentId) {
      requireAgentAction()
      const id = requireUuid(attachmentId, "attachment")
      return request<AgentAttachmentReference>(sessionPath(sessionId, `/attachments/${id}/complete`), {
        method: "POST", body: {}
      })
    },

    async resubmitExecution(sessionId, executionId, { idempotencyKey, mode, text }) {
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
        executionPath(sessionId, executionId, "/resubmissions"),
        { method: "POST", body: { mode, text }, idempotencyKey }
      )
    },

    async getExecution(sessionId, executionId) {
      requireAuthenticatedMode(OPERATION)
      return request<AgentExecution>(executionPath(sessionId, executionId))
    },

    async createExecutionStreamGrant(sessionId, executionId, { signal } = {}) {
      requireAgentAction()
      const data = await request<unknown>(executionPath(sessionId, executionId, "/stream-grant"), {
        method: "POST", signal
      })
      try {
        return parseAgentExecutionStreamGrant(data)
      } catch {
        throw new TrellisAppApiError("Trellis App API returned an invalid agent stream grant", 502, { error: "invalid_stream_grant" })
      }
    },

    async getHistory(sessionId, options = {}) {
      requireAuthenticatedMode(OPERATION)
      validateLimit(options.limit)
      const query = queryString({ before: options.before, limit: options.limit })
      return request<AgentConversationHistory>(sessionPath(sessionId, query))
    },

    async downloadArtifact(sessionId, artifactId, { signal } = {}) {
      requireAuthenticatedMode(OPERATION)
      const path = sessionPath(sessionId, `/artifacts/${requireUuid(artifactId, "artifact")}`)
      const response = await requestAttachment(path, signal)
      return artifactResponse(response, signal)
    },

    async listInputRequests(sessionId, executionId) {
      requireAuthenticatedMode(OPERATION)
      const { user_input_requests } = await request<{ user_input_requests: AgentInputRequest[] }>(
        executionPath(sessionId, executionId, "/user-input-requests")
      )
      return user_input_requests
    },

    async respondToInputRequest(sessionId, executionId, requestId, response) {
      requireAgentAction()
      return request<AgentInputRequest>(
        executionPath(sessionId, executionId, `/user-input-requests/${requireUuid(requestId, "input request")}/response`),
        { method: "PUT", body: { response } }
      )
    },

    async cancelExecution(sessionId, executionId) {
      requireAgentAction()
      return requestNoContent(
        executionPath(sessionId, executionId, "/cancel"),
        { method: "POST" }
      )
    },

    async closeConversation(sessionId) {
      requireAgentAction()
      return requestNoContent(sessionPath(sessionId, "/close"), {
        method: "POST"
      })
    },

    async resetConversationSandbox(sessionId, { idempotencyKey }) {
      requireAgentAction()
      validateIdempotencyKey(idempotencyKey)
      return requestNoContent(sessionPath(sessionId, "/sandbox/reset"), {
        method: "POST",
        idempotencyKey
      })
    }
  }
}

// A malformed response or transport error can contain the signed URL. Only
// return known error codes and the numeric retry hint from the chat API.
const ATTACHMENT_ERROR_CODES = new Set([
  "invalid_request", "invalid_grant", "unauthorized", "forbidden", "not_found",
  "attachment_quota_exceeded", "execution_conflict", "file_too_large",
  "execution_capacity", "rate_limited", "temporarily_unavailable"
])

function attachmentTicketError(error?: unknown): TrellisAppApiError {
  if (error instanceof TrellisAppApiError && error.status >= 400 && error.status <= 599) {
    const code = (error.body as { error?: unknown } | null)?.error
    const body = typeof code === "string" && ATTACHMENT_ERROR_CODES.has(code) ? { error: code } : null
    const retryAfter = error.retryAfter && /^[0-9]{1,6}$/.test(error.retryAfter) ? error.retryAfter : undefined
    return new TrellisAppApiError("Attachment request failed", error.status, body, retryAfter)
  }
  return new TrellisAppApiError("Invalid attachment ticket", 502, { error: "invalid_attachment_ticket" })
}

async function artifactResponse(response: Response, signal?: AbortSignal): Promise<Response> {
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
  const bytes = await readArtifactBody(response.body, expectedBytes, signal)
  return new Response(bytes, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": disposition,
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "private, no-store, no-transform",
      "X-Content-Type-Options": "nosniff"
    }
  })
}

async function readArtifactBody(
  body: ReadableStream<Uint8Array> | null,
  expectedBytes: number | undefined,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  const limit = expectedBytes ?? MAX_ARTIFACT_BYTES
  let size = 0
  try {
    const bounded = body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength
        if (size > limit) throw invalidArtifactDownload()
        controller.enqueue(chunk)
      }
    }), { signal })
    const bytes = await new Response(bounded).arrayBuffer()
    if (expectedBytes !== undefined && bytes.byteLength !== expectedBytes) throw invalidArtifactDownload()
    return bytes
  } catch (error) {
    if (signal?.aborted || error instanceof TrellisAppApiError) throw error
    throw invalidArtifactDownload()
  }
}

function invalidArtifactDownload(): TrellisAppApiError {
  return new TrellisAppApiError("Trellis App API returned an invalid attachment", 502, { error: "invalid_artifact_download" })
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
    throw new TrellisAppApiError(`The ${kind} ID must be a nonzero UUID`, 400, { error: "invalid_request" })
  }
  return uuid
}
