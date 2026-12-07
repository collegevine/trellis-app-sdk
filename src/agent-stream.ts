import type { AgentExecutionStatus, AgentInputRequest, AgentQuestion, AgentToolProgress } from "./agents.js"
import type { JsonValue } from "./ontology.js"

/** Short-lived permission to read one execution's direct Orchestrator stream. Keep in memory. */
export interface AgentExecutionStreamGrant {
  url: string
  token: string
  expires_at: string
}

export interface AgentExecutionStreamOptions {
  /** Opaque ID from the last processed event from this execution. */
  lastEventId?: string
  signal?: AbortSignal
}

/**
 * A frame from the execution stream. Event IDs are opaque resume cursors.
 * Output is a temporary text preview. Use the saved execution result after
 * the terminal event and read current input state before showing a replayed request.
 */
export type AgentExecutionStreamEvent =
  | { type: "output"; id: string; data: { text: string } }
  | { type: "tool_progress"; id: string; data: AgentToolProgress }
  | { type: "user_input_request"; id: string; data: AgentInputRequest & { status: "pending" } }
  | {
    type: "terminal"
    id: string
    data: { status: Extract<AgentExecutionStatus, "completed" | "failed" | "canceled">; reason?: string }
  }
  | { type: "replay_expired"; id?: never; data: { reason: string } }
  | { type: "replay_unavailable"; id?: never; data: { reason: string } }

/** The server sent a recognized event with an invalid payload or cursor. */
export class AgentExecutionStreamProtocolError extends Error {
  constructor(message = "The agent execution stream returned an invalid event") {
    super(message)
    this.name = "AgentExecutionStreamProtocolError"
  }
}

/**
 * Open a direct Orchestrator stream using a grant from the app's authenticated
 * server. Use a new grant on reconnect and forward the last processed event ID.
 * Returns the unbuffered response, including HTTP 204 for a consumed terminal
 * cursor and HTTP 410 for an expired preview cursor.
 */
export async function openAgentExecutionStream(
  grant: AgentExecutionStreamGrant,
  { lastEventId, signal }: AgentExecutionStreamOptions = {}
): Promise<Response> {
  const { url, token } = parseAgentExecutionStreamGrant(grant)
  const headers: Record<string, string> = { Accept: "text/event-stream", Authorization: `Bearer ${token}` }
  if (lastEventId !== undefined) {
    if (!isAgentStreamCursor(lastEventId)) throw new AgentExecutionStreamProtocolError("Invalid agent execution stream cursor")
    headers["Last-Event-ID"] = lastEventId
  }

  const response = await fetch(url, { headers, signal, credentials: "omit", redirect: "error", cache: "no-store" })
  if (response.ok && response.status !== 204) {
    const contentType = response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase()
    if (response.status !== 200 || contentType !== "text/event-stream" || !response.body) {
      await response.body?.cancel().catch(() => {})
      throw new AgentExecutionStreamProtocolError("The agent server did not return an event stream")
    }
  }
  return response
}

export function parseAgentExecutionStreamGrant(value: unknown): AgentExecutionStreamGrant {
  if (isRecord(value) && typeof value.url === "string" && typeof value.token === "string" &&
      typeof value.expires_at === "string" && Number.isFinite(Date.parse(value.expires_at)) &&
      value.token.length <= 4096 && /^[A-Za-z0-9._~+/=-]+$/.test(value.token)) {
    const url = URL.parse(value.url)
    const loopback = url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    if (url && (url.protocol === "https:" || loopback) && !url.username && !url.password && !url.search && !url.hash) {
      return { url: url.href, token: value.token, expires_at: value.expires_at }
    }
  }
  throw new AgentExecutionStreamProtocolError("The app server returned an invalid agent stream grant")
}

// Reject characters that Fetch cannot send unchanged in a header. Leave
// interpretation of the opaque cursor to the API.
export function isAgentStreamCursor(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 64 && !/[^!-~]/.test(value)
}

interface Frame {
  type?: string
  id?: string
  data: string[]
}

/**
 * Decode incrementally from a fetch response body. Keepalives and unknown
 * events are ignored. Breaking out of iteration releases and cancels the body.
 * Pass an AbortSignal to fetch to interrupt a pending read.
 */
export async function* readAgentExecutionEvents(
  body: ReadableStream<Uint8Array>
): AsyncGenerator<AgentExecutionStreamEvent, void, void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let line = ""
  let splitCRLF = false
  let frame: Frame = { data: [] }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      let chunk = decoder.decode(value, { stream: true })
      if (!chunk) continue
      if (splitCRLF && chunk.startsWith("\n")) chunk = chunk.slice(1)
      splitCRLF = chunk.endsWith("\r")
      let offset = 0
      for (const newline of chunk.matchAll(/\r\n?|\n/g)) {
        line += chunk.slice(offset, newline.index)
        offset = newline.index + newline[0].length
        if (line === "") {
          const event = decodeFrame(frame)
          frame = { data: [] }
          if (event) yield event
        } else {
          addField(frame, line)
          line = ""
        }
      }
      line += chunk.slice(offset)
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function addField(frame: Frame, line: string): void {
  const colon = line.indexOf(":")
  const key = colon < 0 ? line : line.slice(0, colon)
  let value = colon < 0 ? "" : line.slice(colon + 1)
  if (value.startsWith(" ")) value = value.slice(1)
  switch (key) {
    case "event":
      frame.type = value
      break
    case "id":
      frame.id = value
      break
    case "data":
      frame.data.push(value)
      break
  }
}

function decodeFrame({ type, id, data: lines }: Frame): AgentExecutionStreamEvent | undefined {
  switch (type) {
    case "output":
    case "tool_progress":
    case "user_input_request":
    case "terminal":
    case "replay_expired":
    case "replay_unavailable":
      break
    default:
      return
  }
  if (!lines.length) return

  let data: unknown
  try {
    data = JSON.parse(lines.join("\n"))
  } catch {
    throw new AgentExecutionStreamProtocolError()
  }
  if (!isRecord(data)) throw new AgentExecutionStreamProtocolError()

  if (type === "replay_expired" || type === "replay_unavailable") {
    if (typeof data.reason !== "string") throw new AgentExecutionStreamProtocolError()
    return { type, data: { reason: data.reason } }
  }
  if (!isAgentStreamCursor(id)) throw new AgentExecutionStreamProtocolError()
  if (type === "output" && typeof data.text === "string") return { type, id, data: { text: data.text } }
  if (type === "tool_progress" && typeof data.id === "string" &&
      /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(data.id) &&
      typeof data.name === "string" && /^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/.test(data.name) &&
      (data.status === "running" || data.status === "succeeded" || data.status === "failed")) {
    return { type, id, data: { id: data.id, name: data.name, status: data.status } }
  }
  if (type === "user_input_request") return { type, id, data: pendingRequest(data) }
  if (type === "terminal" && isTerminalStatus(data.status) && (data.reason === undefined || typeof data.reason === "string")) {
    return { type, id, data: { status: data.status, ...(data.reason !== undefined && { reason: data.reason }) } }
  }
  throw new AgentExecutionStreamProtocolError()
}

function pendingRequest(data: Record<string, unknown>): AgentInputRequest & { status: "pending" } {
  const { id, status, kind, question, tool_approval: tool } = data
  if (typeof id === "string" && status === "pending") {
    if (kind === "question" && isRecord(question) && Array.isArray(question.questions) && question.questions.every(isQuestion)) {
      return { id, status, kind, question: { questions: question.questions } }
    }
    if (kind === "tool_approval" && isRecord(tool) && typeof tool.tool_name === "string" && isRecord(tool.arguments) &&
        (tool.confirmation_required === undefined || typeof tool.confirmation_required === "boolean")) {
      // Nested values came from JSON.parse, so the object contains only JSON values.
      return {
        id, status, kind,
        tool_approval: {
          tool_name: tool.tool_name,
          arguments: tool.arguments as Record<string, JsonValue>,
          ...(tool.confirmation_required !== undefined && { confirmation_required: tool.confirmation_required })
        }
      }
    }
  }
  throw new AgentExecutionStreamProtocolError()
}

function isTerminalStatus(status: unknown) {
  return status === "completed" || status === "failed" || status === "canceled"
}

function isQuestion(value: unknown): value is AgentQuestion {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.text !== "string") return false
  if (value.header !== undefined && typeof value.header !== "string") return false
  if (value.multi_select !== undefined && typeof value.multi_select !== "boolean") return false
  return value.options === undefined || (Array.isArray(value.options) && value.options.every(option =>
    isRecord(option) && typeof option.label === "string" &&
    (option.description === undefined || typeof option.description === "string")
  ))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
