import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  adoptAgentAttachment,
  cancelAgentExecution,
  closeAgentConversation,
  createAgentSession,
  downloadAgentArtifact,
  getAgentConversationHistory,
  getAgentExecution,
  listAgentInputRequests,
  listAgentSessions,
  createAgentExecutionStreamGrant,
  resetAgentConversationSandbox,
  respondToAgentInputRequest,
  resubmitAgentExecution,
  submitAgentExecution,
  uploadAgentAttachment,
  TrellisAppApiError
} from "./index.js"
import type { AgentInputRequest } from "./index.js"
import { SESSION_COOKIE, type SessionCookie } from "./auth/cookies.js"
import { getAppConfig } from "./config.js"
import { runWithRequest } from "./context.js"
import { signedCookieHeader } from "./cookies.js"

vi.mock("./config.js", () => ({ getAppConfig: vi.fn() }))

const AGENT_ID = "ceaa61f2-db7c-494e-97f7-81faccc6d93d"
const APP_API_URL = "https://api.example.com/trellis/apps/api/v1"
const BASE_URL = "https://api.example.com/trellis/api/v1"
const OPERATOR_TOKEN = "tau_operator"
const SECRET = "tas_deployment"
const ATTACHMENT_ID = "e634233f-10f3-4e6f-b5f0-13a43c59406d"
const EXECUTION_ID = "3e511f3a-5e63-4e73-91e4-65f1106c59ea"
const SESSION_ID = "351ff4dd-b467-4612-ba96-2b733efd2db1"
const INPUT_ID = "d1d7d534-e1ad-410b-8eb3-4e9e4c723a89"
const CONTINUATION_ID = "3f225620-9f65-44ea-bdc4-d072f40e943b"
const ACCEPTED_AT = "2026-12-02T20:00:00Z"
const CURSOR = "AAAAAAAAAAAAAAAAbcdefghijk_-0123"
const SESSIONS_PATH = `orchestrator_agents/${AGENT_ID}/sessions`
const SESSION_PATH = `${SESSIONS_PATH}/${SESSION_ID}`
const EXECUTION_PATH = `${SESSION_PATH}/executions/${EXECUTION_ID}`
const INPUT_PATH = `${EXECUTION_PATH}/user-input-requests`
const EXECUTION_INPUT = { text: "Compare these options.", idempotencyKey: "turn-1" }

const STAGED_FILE = {
  attachmentId: ATTACHMENT_ID,
  filename: "Census 2027.csv",
  contentType: "text/csv",
  s3Key: `test/school/app/sessions/${SESSION_ID}/0df88c67-b7bf-46d4-849a-c66fa3ff530a/Census_2027.csv`
}

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock)
  vi.stubEnv("TRELLIS_APP_API_URL", APP_API_URL)
  vi.stubEnv("TRELLIS_APP_API_SECRET", SECRET)
  vi.stubEnv("TRELLIS_APP_AUTH_MODE", "authenticated")
  fetchMock.mockReset()
  vi.mocked(getAppConfig).mockReset().mockResolvedValue({ CHAT_AGENT_ID: AGENT_ID })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("agent sessions", () => {
  const session = { session_id: SESSION_ID, created_at: ACCEPTED_AT }

  it("opens a session with an empty body and retries with the original key", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(201, { data: session }))
    const create = () => createAgentSession({ idempotencyKey: "open-1" })

    expect(await withSession(create)).toEqual(session)
    expect(await withSession(create)).toEqual(session)
    expect(fetchMock.mock.calls[0]).toEqual(fetchMock.mock.calls[1])
    expectRequest(SESSIONS_PATH, "POST")
    const headers = new Headers(fetchMock.mock.calls[0]![1]?.headers)
    expect(headers.get("Idempotency-Key")).toBe("open-1")
    expect(headers.has("Content-Type")).toBe(false)
  })

  it("preserves the configured origin and mount prefix for the general API", async () => {
    vi.stubEnv("TRELLIS_APP_API_URL", "https://other.example.com:8443/gateway/trellis/apps/api/v1/")
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { sessions: [] } }))

    await withSession(() => listAgentSessions())

    expect(fetchMock.mock.calls[0]![0]).toBe(`https://other.example.com:8443/gateway/trellis/api/v1/${SESSIONS_PATH}`)
  })

  it("lists the signed-in user's sessions and follows a UUID cursor", async () => {
    const page = { sessions: [session], next: SESSION_ID }
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: page }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { sessions: [] } }))

    await withSession(async () => {
      const result = await listAgentSessions()
      expect(result).toEqual(page)
      expect(await listAgentSessions({ limit: 50, after: result.next })).toEqual({ sessions: [] })
    }, { method: "GET" })

    expectRequest(SESSIONS_PATH, "GET")
    expect(fetchMock.mock.calls[1]![0]).toBe(`${BASE_URL}/${SESSIONS_PATH}?limit=50&after=${SESSION_ID}`)
  })

  it("normalizes the configured agent and UUID cursor without changing the source filter", async () => {
    vi.mocked(getAppConfig).mockResolvedValue({ CHAT_AGENT_ID: AGENT_ID.toUpperCase() })
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { sessions: [] } }))

    await withSession(() => listAgentSessions({ after: SESSION_ID.replace("ff", "Ff"), source: "Client:Portal" }))

    expectRequest(`${SESSIONS_PATH}?after=${SESSION_ID}&source=Client%3APortal`, "GET")
  })

  it("filters by creation source only when requested, including on later pages", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { sessions: [session] } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { sessions: [] } }))
    await withSession(async () => {
      await listAgentSessions({ source: "current" })
      await listAgentSessions({ source: `app:${SESSION_ID}`, after: SESSION_ID })
    }, { method: "GET" })
    expectRequest(`${SESSIONS_PATH}?source=current`, "GET")
    expect(fetchMock.mock.calls[1]![0]).toBe(`${BASE_URL}/${SESSIONS_PATH}?after=${SESSION_ID}&source=app%3A${SESSION_ID}`)
  })

  it.each(["", "two sources", "a,b", "source\n", "x".repeat(257)])("rejects an invalid source before fetching (%#)", async source => {
    await expect(withSession(() => listAgentSessions({ source }))).rejects.toMatchObject({ status: 400 })
    expect(getAppConfig).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("uses the configured agent and propagates a session it cannot access as missing", async () => {
    const otherAgent = "65f03cc1-31a8-4582-bf08-5056240fc609"
    vi.mocked(getAppConfig).mockResolvedValue({ CHAT_AGENT_ID: otherAgent })
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "session_not_found" }))

    await expect(withSession(() => getAgentConversationHistory(SESSION_ID))).rejects.toMatchObject({ status: 404 })
    expectRequest(`orchestrator_agents/${otherAgent}/sessions/${SESSION_ID}`, "GET")
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("rejects a missing create key before reading app settings", async () => {
    await expect(withSession(() => createAgentSession({ idempotencyKey: "" }))).rejects.toMatchObject({ status: 400 })
    expect(getAppConfig).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([0, -1, 51, 1.5, NaN])("rejects invalid page size %s", async limit => {
    await withSession(async () => {
      await expect(listAgentSessions({ limit })).rejects.toMatchObject({ status: 400 })
      await expect(getAgentConversationHistory(SESSION_ID, { limit })).rejects.toMatchObject({ status: 400 })
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(["", "custom-name", "00000000-0000-0000-0000-000000000000", SESSION_ID + "/close"])(
    "rejects malformed session IDs and cursors (%#)", async sessionId => {
      await withSession(async () => {
        await expect(listAgentSessions({ after: sessionId })).rejects.toMatchObject({ status: 400 })
        await expect(submitAgentExecution(sessionId, EXECUTION_INPUT)).rejects.toMatchObject({ status: 400 })
      })
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )
})

describe("agent executions", () => {
  it("submits and retries the same text with the caller's idempotency key and both credentials", async () => {
    const receipt = { id: EXECUTION_ID, session_id: SESSION_ID, accepted_at: ACCEPTED_AT }
    fetchMock.mockImplementation(async () => jsonResponse(202, { data: receipt }))

    await withSession(async () => {
      expect(await submitAgentExecution(SESSION_ID, EXECUTION_INPUT)).toEqual(receipt)
      expect(await submitAgentExecution(SESSION_ID, EXECUTION_INPUT)).toEqual(receipt)
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0]).toEqual(fetchMock.mock.calls[1])
    expectRequest(`${SESSION_PATH}/executions`, "POST", {
      input: { text: EXECUTION_INPUT.text }
    })
    expect(fetchMock.mock.calls[0]![1]?.headers).toMatchObject({
      "Idempotency-Key": EXECUTION_INPUT.idempotencyKey
    })
  })

  it("uploads raw bytes under the conversation and submits the returned attachment ID", async () => {
    const bytes = new TextEncoder().encode("Synthetic enrollment count: 19")
    const attachment = { id: ATTACHMENT_ID, name: "Synthetic census.txt", content_type: "text/plain", size_bytes: bytes.length }
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: attachment }))
    fetchMock.mockResolvedValueOnce(jsonResponse(202, { data: { id: EXECUTION_ID } }))

    await withSession(async () => {
      const receipt = await uploadAgentAttachment(SESSION_ID, {
        attachmentId: ATTACHMENT_ID.toUpperCase(), bytes, filename: attachment.name, contentType: attachment.content_type
      })
      expect(receipt).toEqual(attachment)
      await submitAgentExecution(SESSION_ID, { ...EXECUTION_INPUT, attachmentIds: [receipt.id] })
    })

    const [upload, submit] = fetchMock.mock.calls
    expect(upload?.[0]).toBe(
      `${BASE_URL}/${SESSION_PATH}/attachments/${ATTACHMENT_ID}?filename=Synthetic+census.txt&content_type=text%2Fplain`
    )
    expect(upload?.[1]).toMatchObject({
      method: "PUT",
      headers: {
        "Content-Type": "application/octet-stream",
        Authorization: `Bearer ${OPERATOR_TOKEN}`,
        "X-Deployment-Secret": SECRET
      },
      body: bytes
    })
    expect(JSON.parse(String(submit?.[1]?.body))).toEqual({
      input: { text: EXECUTION_INPUT.text, attachment_ids: [ATTACHMENT_ID] }
    })
  })

  it("adopts an authorized file by key and retries the same attachment without fetching bytes", async () => {
    const attachment = { id: ATTACHMENT_ID, name: STAGED_FILE.filename, content_type: "text/csv", size_bytes: 1024 }
    fetchMock.mockImplementation(async () => jsonResponse(200, { data: attachment }))
    const record = { ...STAGED_FILE, attachmentId: ATTACHMENT_ID.toUpperCase(), privateNote: "internal" }
    const adopt = () => adoptAgentAttachment(SESSION_ID.toUpperCase(), record)

    expect(await withSession(adopt)).toEqual(attachment)
    expect(await withSession(adopt)).toEqual(attachment)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0]).toEqual(fetchMock.mock.calls[1])
    expectRequest(`${SESSION_PATH}/attachments/${ATTACHMENT_ID}/adopt`, "POST", {
      s3_key: STAGED_FILE.s3Key, filename: STAGED_FILE.filename, content_type: STAGED_FILE.contentType
    })
  })

  it("propagates an adoption refusal without trying to read the object", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(404, { error: "file_not_found" }))

    await expect(withSession(() => adoptAgentAttachment(SESSION_ID, STAGED_FILE)))
      .rejects.toMatchObject({ status: 404, body: { error: "file_not_found" } })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("keeps attachment order and the exact idempotency key while normalizing UUIDs", async () => {
    const attachmentIds = [ATTACHMENT_ID.toUpperCase(), INPUT_ID.replace("d1", "D1")] as const
    const idempotencyKey = SESSION_ID.toUpperCase()
    fetchMock.mockResolvedValue(jsonResponse(202, { data: { id: EXECUTION_ID } }))

    await withSession(() => submitAgentExecution(SESSION_ID.toUpperCase(), {
      text: EXECUTION_INPUT.text, attachmentIds, idempotencyKey
    }))

    expectRequest(`${SESSION_PATH}/executions`, "POST", {
      input: { text: EXECUTION_INPUT.text, attachment_ids: [ATTACHMENT_ID, INPUT_ID] }
    })
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get("Idempotency-Key")).toBe(idempotencyKey)
    expect(attachmentIds[0]).toBe(ATTACHMENT_ID.toUpperCase())
  })

  it.each([ATTACHMENT_ID, ATTACHMENT_ID.toUpperCase()])("rejects duplicate attachments regardless of case (%#)", async id => {
    await expect(withSession(() => submitAgentExecution(SESSION_ID, {
      ...EXECUTION_INPUT, attachmentIds: [ATTACHMENT_ID, id]
    }))).rejects.toMatchObject({ status: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(["!", "~".repeat(128)])("preserves visible ASCII idempotency keys at the length boundaries", async (idempotencyKey) => {
    fetchMock.mockResolvedValue(jsonResponse(202, { data: { id: EXECUTION_ID } }))

    await withSession(() => submitAgentExecution(SESSION_ID, { ...EXECUTION_INPUT, idempotencyKey }))

    const headers = new Headers(fetchMock.mock.calls[0]![1]?.headers)
    expect(headers.get("Idempotency-Key")).toBe(idempotencyKey)
  })

  it.each(["", " turn-1", "turn-1 ", "turn 1", "turn-1\n", "turn-1\r", "turn-1\t", "café", "\x7f", "a".repeat(129)])(
    "rejects invalid idempotency key %j before Fetch can normalize it",
    async (idempotencyKey) => {
      await expect(withSession(() => submitAgentExecution(SESSION_ID, { ...EXECUTION_INPUT, idempotencyKey })))
        .rejects.toMatchObject({ name: "TrellisAppApiError", status: 400, body: { error: "invalid_request" } })

      expect(fetchMock).not.toHaveBeenCalled()
    }
  )

  it("preserves Retry-After so the caller can retry without submitting again automatically", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(429, { error: "execution_capacity" }, { "Retry-After": "5" })
    )

    await expect(withSession(() => submitAgentExecution(SESSION_ID, EXECUTION_INPUT)))
      .rejects.toMatchObject({
        name: "TrellisAppApiError",
        status: 429,
        body: { error: "execution_capacity" },
        retryAfter: "5"
      })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("polls a pinned execution and returns its saved text without renaming wire fields", async () => {
    const execution = {
      id: EXECUTION_ID,
      accepted_at: ACCEPTED_AT,
      status: "completed",
      ended_at: ACCEPTED_AT,
      result: { text: "I recommend option A." }
    }
    fetchMock.mockResolvedValue(jsonResponse(200, { data: execution }))

    expect(await withSession(() => getAgentExecution(SESSION_ID, EXECUTION_ID)))
      .toEqual(execution)
    expectRequest(EXECUTION_PATH, "GET")
  })

  it("pages through one session using the returned cursor", async () => {
    const page = {
      session_id: SESSION_ID,
      created_at: ACCEPTED_AT,
      entries: [],
      pending_input_requests: [],
      has_more_pending_input_requests: false,
      next_before: CURSOR
    }
    fetchMock.mockImplementation(async () => jsonResponse(200, { data: page }))

    await withSession(async () => {
      expect(await getAgentConversationHistory(SESSION_ID)).toEqual(page)
      expect(await getAgentConversationHistory(SESSION_ID, {
        before: CURSOR,
        limit: 20
      })).toEqual(page)
    })

    expectRequest(SESSION_PATH, "GET")
    const [url, init] = fetchMock.mock.calls[1]!
    expect(new URL(String(url)).pathname).toBe(new URL(`${BASE_URL}/${SESSION_PATH}`).pathname)
    expect(Object.fromEntries(new URL(String(url)).searchParams)).toEqual({
      before: CURSOR,
      limit: "20"
    })
    expect(init?.method).toBe("GET")
  })
})

describe("agent artifact downloads", () => {
  const path = `${SESSION_PATH}/artifacts/${INPUT_ID}`
  const disposition = 'attachment; filename="report.html"'

  it("returns a private binary attachment under the user's selected history", async () => {
    const body = new Uint8Array([0, 128, 255])
    fetchMock.mockResolvedValue(new Response(body, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": disposition,
        "Content-Length": "3",
        "X-Internal-Object-Key": "private-key",
        "Set-Cookie": "internal=never-forward",
      }
    }))

    const result = await withSession(() => downloadAgentArtifact(SESSION_ID, INPUT_ID))

    expectRequest(path, "GET", undefined, "application/octet-stream")
    expect(fetchMock.mock.calls[0]?.[1]?.redirect).toBe("error")
    expect(result.headers.get("Content-Type")).toBe("application/octet-stream")
    expect(result.headers.get("Content-Disposition")).toBe(disposition)
    expect(result.headers.get("Content-Length")).toBe("3")
    expect(result.headers.get("Cache-Control")).toBe("private, no-store, no-transform")
    expect(result.headers.get("X-Content-Type-Options")).toBe("nosniff")
    expect(result.headers.get("Set-Cookie")).toBeNull()
    expect(result.headers.get("X-Internal-Object-Key")).toBeNull()
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(body)
  })

  it.each<Record<string, string>>([
    {},
    { "Content-Encoding": "gzip", "Content-Length": "23" }
  ])("returns decoded attachment bytes with the actual length (%j)", async (wireHeaders) => {
    fetchMock.mockResolvedValue(new Response("abc", {
      headers: { "Content-Type": "application/octet-stream", "Content-Disposition": disposition, ...wireHeaders }
    }))

    const result = await withSession(() => downloadAgentArtifact(SESSION_ID, INPUT_ID))

    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ "Accept-Encoding": "identity" })
    expect(result.headers.get("Content-Length")).toBe("3")
    expect(result.headers.get("Content-Encoding")).toBeNull()
    expect(await result.text()).toBe("abc")
  })

  it("cancels a body that exceeds the limit without a length header", async () => {
    const cancel = vi.fn()
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(6 * 1024 * 1024))
        controller.enqueue(new Uint8Array(6 * 1024 * 1024))
      },
      cancel
    })
    fetchMock.mockResolvedValue(new Response(body, {
      headers: { "Content-Type": "application/octet-stream", "Content-Disposition": disposition }
    }))

    await expect(withSession(() => downloadAgentArtifact(SESSION_ID, INPUT_ID)))
      .rejects.toMatchObject({ status: 502, body: { error: "invalid_artifact_download" } })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each(["2", "5"])("rejects a streamed identity body whose actual length differs from %s", async (declaredLength) => {
    fetchMock.mockResolvedValue(new Response("abc", {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": disposition,
        "Content-Length": declaredLength
      }
    }))

    const result = await withSession(() => downloadAgentArtifact(SESSION_ID, INPUT_ID))

    await expect(result.text()).rejects.toMatchObject({ status: 502, body: { error: "invalid_artifact_download" } })
  })

  it("preserves streaming for responses with an identity length", async () => {
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined
    const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller } })
    fetchMock.mockResolvedValue(new Response(body, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": disposition,
        "Content-Length": "3"
      }
    }))

    const result = await withSession(() => downloadAgentArtifact(SESSION_ID, INPUT_ID))

    stream!.enqueue(new Uint8Array([1, 2, 3]))
    stream!.close()
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
  })

  it("rejects inline content and preserves authorization errors", async () => {
    fetchMock.mockResolvedValueOnce(new Response("<script>bad</script>", {
      headers: { "Content-Type": "text/html", "Content-Disposition": 'inline; filename="bad.html"' }
    })).mockResolvedValueOnce(jsonResponse(404, { error: "not_found" }))

    await expect(withSession(() => downloadAgentArtifact(SESSION_ID, INPUT_ID)))
      .rejects.toMatchObject({ status: 502, body: { error: "invalid_artifact_download" } })
    await expect(withSession(() => downloadAgentArtifact(SESSION_ID, INPUT_ID)))
      .rejects.toMatchObject({ status: 404, body: { error: "not_found" } })
  })
})

describe("agent execution stream grants", () => {
  const grant = {
    url: `https://orchestrator.example.com/api/v2/browser/executions/${EXECUTION_ID}/stream`,
    token: "browser-stream.token",
    expires_at: "2026-12-02T20:00:30Z"
  }

  it("uses the existing user and deployment credentials to create a scoped grant", async () => {
    const { signal } = new AbortController()
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { ...grant, internal: "ignored" } }))

    await expect(withSession(() => createAgentExecutionStreamGrant(SESSION_ID, EXECUTION_ID, { signal })))
      .resolves.toEqual(grant)

    expectRequest(`${EXECUTION_PATH}/stream-grant`, "POST")
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: "error", signal })
  })

  it("preserves denied access and retry hints", async () => {
    fetchMock.mockResolvedValue(jsonResponse(429, { error: "stream_capacity" }, { "Retry-After": "5" }))

    await expect(withSession(() => createAgentExecutionStreamGrant(SESSION_ID, EXECUTION_ID)))
      .rejects.toMatchObject({ status: 429, body: { error: "stream_capacity" }, retryAfter: "5" })
  })

  it.each([
    { token: "bad\r\nheader" },
    { url: "http://orchestrator.example.com/stream" },
    { url: "https://orchestrator.example.com/stream?token=leak" },
    { expires_at: "bad date" }
  ])("rejects invalid grants from the API", async invalid => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { ...grant, ...invalid } }))

    await expect(withSession(() => createAgentExecutionStreamGrant(SESSION_ID, EXECUTION_ID)))
      .rejects.toMatchObject({ status: 502, body: { error: "invalid_stream_grant" } })
  })
})

describe("agent input and lifecycle controls", () => {
  const question = {
    id: INPUT_ID,
    kind: "question",
    status: "pending",
    question: { questions: [{ id: "campus_code", text: "Which campus?" }] }
  }
  const approval = {
    id: INPUT_ID,
    kind: "tool_approval",
    status: "pending",
    tool_approval: { tool_name: "lookup", arguments: { campus_code: "north" } }
  }

  it("lists both kinds of typed input for the pinned execution", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { user_input_requests: [question, approval] } }))

    expect(await withSession(() => listAgentInputRequests(SESSION_ID, EXECUTION_ID)))
      .toEqual([question, approval])
    expectRequest(INPUT_PATH, "GET")
  })

  it("keeps the tool execution effect separate from the recorded approval", async () => {
    const recorded = {
      ...approval,
      kind: "tool_approval",
      status: "resolved",
      response: { outcome: "approved" },
      continuation_execution_id: CONTINUATION_ID,
      tool_effect: { id: INPUT_ID, status: "ambiguous" }
    } satisfies AgentInputRequest
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { user_input_requests: [recorded] } }))

    const [request] = await withSession(() => listAgentInputRequests(SESSION_ID, EXECUTION_ID))
    expect(request).toEqual(recorded)
    expect(request?.kind === "tool_approval" && request.tool_effect?.status).toBe("ambiguous")
  })

  it("uses PUT for question answers, preserving question IDs and the continuation handle", async () => {
    const response = { outcome: "answered" as const, answers: { campus_code: "North" } }
    const answered = { ...question, status: "resolved", response, continuation_execution_id: CONTINUATION_ID }
    fetchMock.mockResolvedValue(jsonResponse(202, { data: answered }))

    expect(await withSession(() => respondToAgentInputRequest(
      SESSION_ID, EXECUTION_ID, INPUT_ID, response
    ))).toEqual(answered)
    expectRequest(`${INPUT_PATH}/${INPUT_ID}/response`, "PUT", { response })
  })

  it("normalizes path UUIDs without rewriting question keys or answer text", async () => {
    const response = { outcome: "answered" as const, answers: { CampusID: "North" } }
    fetchMock.mockResolvedValue(jsonResponse(202, { data: { ...question, status: "resolved", response } }))

    await withSession(() => respondToAgentInputRequest(
      SESSION_ID.toUpperCase(), EXECUTION_ID.toUpperCase(), INPUT_ID.toUpperCase(), response
    ))
    expectRequest(`${INPUT_PATH}/${INPUT_ID}/response`, "PUT", { response })
  })

  it("surfaces a conflicting decision and loads the response saved on another device", async () => {
    const response = { outcome: "answered" as const, answers: { campus_code: "North" } }
    const recorded = { ...question, status: "resolved", response: { outcome: "dismissed" } }
    fetchMock
      .mockResolvedValueOnce(jsonResponse(409, { error: "execution_conflict" }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { user_input_requests: [recorded] } }))

    await expect(withSession(() => respondToAgentInputRequest(
      SESSION_ID, EXECUTION_ID, INPUT_ID, response
    ))).rejects.toMatchObject({ status: 409, body: { error: "execution_conflict" } })
    expect(fetchMock).toHaveBeenCalledOnce()

    expect(await withSession(() => listAgentInputRequests(SESSION_ID, EXECUTION_ID)))
      .toEqual([recorded])
    expect(fetchMock).toHaveBeenLastCalledWith(`${BASE_URL}/${INPUT_PATH}`,
      expect.objectContaining({ method: "GET" }))

    const receipt = { id: CONTINUATION_ID, session_id: SESSION_ID, accepted_at: ACCEPTED_AT }
    fetchMock.mockResolvedValueOnce(jsonResponse(202, { data: receipt }))
    expect(await withSession(() => submitAgentExecution(SESSION_ID, EXECUTION_INPUT))).toEqual(receipt)
  })

  it("sends a typed approval denial with an optional reason and no answers", async () => {
    const response = { outcome: "denied" as const, reason: "Outside the task's scope" }
    const denied = { ...approval, status: "resolved", response }
    fetchMock.mockResolvedValue(jsonResponse(202, { data: denied }))

    expect(await withSession(() => respondToAgentInputRequest(
      SESSION_ID, EXECUTION_ID, INPUT_ID, response
    ))).toEqual(denied)
    expectRequest(`${INPUT_PATH}/${INPUT_ID}/response`, "PUT", { response })
  })

  it("sends explicit confirmation and returns the saved approval decision", async () => {
    const response = { outcome: "confirmed" as const, reason: "Reviewed the exact call" }
    const request = {
      ...approval,
      kind: "tool_approval",
      status: "resolved",
      tool_approval: { ...approval.tool_approval, confirmation_required: true },
      response: { outcome: "approved", reason: response.reason }
    } satisfies AgentInputRequest
    fetchMock.mockResolvedValue(jsonResponse(202, { data: request }))

    expect(await withSession(() => respondToAgentInputRequest(
      SESSION_ID, EXECUTION_ID, INPUT_ID, response
    ))).toEqual(request)
    expectRequest(`${INPUT_PATH}/${INPUT_ID}/response`, "PUT", { response })
  })

  it.each([
    [`${EXECUTION_PATH}/cancel`, () => cancelAgentExecution(SESSION_ID, EXECUTION_ID)],
    [`${SESSION_PATH}/close`, () => closeAgentConversation(SESSION_ID)]
  ])("treats an empty 204 from %s as success", async (path, run) => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))

    await expect(withSession(run)).resolves.toBeUndefined()
    expectRequest(path, "POST")
  })

  it("resets a selected sandbox with a stable idempotency key", async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }))

    const reset = () => resetAgentConversationSandbox(SESSION_ID, { idempotencyKey: "reset-1" })
    await expect(withSession(reset)).resolves.toBeUndefined()
    await expect(withSession(reset)).resolves.toBeUndefined()

    expect(fetchMock.mock.calls[0]).toEqual(fetchMock.mock.calls[1])
    expectRequest(`${SESSION_PATH}/sandbox/reset`, "POST")
    expect(fetchMock.mock.calls[0]![1]?.headers).toMatchObject({ "Idempotency-Key": "reset-1" })
  })

  it("requires a valid reset key", async () => {
    await expect(withSession(() => resetAgentConversationSandbox(SESSION_ID, { idempotencyKey: "" })))
      .rejects.toMatchObject({ status: 400, body: { error: "invalid_request" } })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("keeps the normal typed API error for an unsuccessful control request", async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "execution_not_found" }))

    const failure = withSession(() => cancelAgentExecution(SESSION_ID, EXECUTION_ID))
    await expect(failure).rejects.toBeInstanceOf(TrellisAppApiError)
    await expect(failure).rejects.toMatchObject({ status: 404, body: { error: "execution_not_found" } })
  })

  it("rejects an unexpected 200 HTML response instead of reporting a successful close", async () => {
    fetchMock.mockResolvedValue(new Response("<html>Sign in</html>", { status: 200 }))

    await expect(withSession(() => closeAgentConversation(SESSION_ID)))
      .rejects.toMatchObject({ name: "TrellisAppApiError", status: 200 })
  })
})

describe("agent access", () => {
  it.each([
    {}, { CHAT_AGENT_ID: "" }, { CHAT_AGENT_ID: AGENT_ID.toUpperCase() + " " },
    { CHAT_AGENT_ID: "00000000-0000-0000-0000-000000000000" },
    { CHAT_AGENT_ID: "private-value/../" + AGENT_ID }, { CHAT_AGENT_ID: AGENT_ID + "\n" },
    { CHAT_AGENT_ID: [AGENT_ID] }
  ])("rejects a missing or malformed setting without disclosing it or calling the agent (%#)", async (settings) => {
    vi.mocked(getAppConfig).mockResolvedValue(settings as Record<string, string>)
    const call = withSession(() => getAgentConversationHistory(SESSION_ID))
    await expect(call).rejects.toMatchObject({
      status: 422, body: { error: "agent_not_configured" },
      message: "Set CHAT_AGENT_ID to a valid Orchestrator agent UUID"
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("requires a live session before reading deployment settings", async () => {
    const request = new Request("http://localhost/")
    await expect(runWithRequest({ request }, () => getAgentConversationHistory(SESSION_ID)))
      .rejects.toMatchObject({ status: 401 })
    expect(getAppConfig).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects anonymous deployments for every operation before sending credentials", async () => {
    vi.stubEnv("TRELLIS_APP_AUTH_MODE", "anonymous")
    const calls = [
      createAgentSession({ idempotencyKey: "open-1" }),
      listAgentSessions(),
      adoptAgentAttachment(SESSION_ID, STAGED_FILE),
      submitAgentExecution(SESSION_ID, EXECUTION_INPUT),
      getAgentExecution(SESSION_ID, EXECUTION_ID),
      createAgentExecutionStreamGrant(SESSION_ID, EXECUTION_ID),
      getAgentConversationHistory(SESSION_ID),
      listAgentInputRequests(SESSION_ID, EXECUTION_ID),
      respondToAgentInputRequest(SESSION_ID, EXECUTION_ID, INPUT_ID, { outcome: "approved" }),
      cancelAgentExecution(SESSION_ID, EXECUTION_ID),
      closeAgentConversation(SESSION_ID),
      resetAgentConversationSandbox(SESSION_ID, { idempotencyKey: "reset-1" })
    ]
    await Promise.all(calls.map(call => expect(call).rejects.toMatchObject({ status: 401 })))
    expect(getAppConfig).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(["00000000-0000-0000-0000-000000000000", "not-a-uuid", ATTACHMENT_ID + "\n"])(
    "rejects invalid execution, request and file UUIDs before fetching (%#)", async id => {
      await withSession(async () => {
        await expect(getAgentExecution(SESSION_ID, id)).rejects.toMatchObject({ status: 400 })
        await expect(respondToAgentInputRequest(SESSION_ID, EXECUTION_ID, id, { outcome: "denied" }))
          .rejects.toMatchObject({ status: 400 })
        await expect(downloadAgentArtifact(SESSION_ID, id)).rejects.toMatchObject({ status: 400 })
        await expect(adoptAgentAttachment(SESSION_ID, { ...STAGED_FILE, attachmentId: id }))
          .rejects.toMatchObject({ status: 400 })
        await expect(uploadAgentAttachment(SESSION_ID, {
          attachmentId: id, filename: "note.txt", bytes: new Uint8Array([1]), contentType: "text/plain"
        })).rejects.toMatchObject({ status: 400 })
        await expect(submitAgentExecution(SESSION_ID, { ...EXECUTION_INPUT, attachmentIds: [id] }))
          .rejects.toMatchObject({ status: 400 })
      })
      expect(getAppConfig).not.toHaveBeenCalled()
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )

  it("does not allow a path ID to resolve to another API route", async () => {
    await withSession(async () => {
      await expect(getAgentConversationHistory("..")).rejects.toMatchObject({ status: 400 })
      await expect(getAgentExecution(SESSION_ID, "..")).rejects.toMatchObject({ status: 400 })
      await expect(respondToAgentInputRequest(
        SESSION_ID, EXECUTION_ID, ".", { outcome: "dismissed" }
      )).rejects.toMatchObject({ status: 400 })
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("agent action origin checks", () => {
  it.each([
    { site: "same-site", origin: "http://sibling.test", method: "POST" },
    { site: "cross-site", origin: "http://localhost", method: "POST" },
    { site: "same-origin", origin: "http://sibling.test", method: "POST" },
    { origin: "null", method: "POST" },
    { method: "POST" },
    { site: "same-origin", method: "GET" }
  ])("rejects untrusted action requests (%j) before making an API call", async ({ site, origin, method }) => {
    fetchMock.mockResolvedValue(jsonResponse(202, { data: { id: EXECUTION_ID } }))

    await expect(withSession(() => submitAgentExecution(SESSION_ID, EXECUTION_INPUT), {
      method,
      ...(site && { site }),
      ...(origin && { origin })
    })).rejects.toMatchObject({ status: 403, body: { error: "invalid_request_origin" } })
    expect(getAppConfig).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("applies the origin check to every agent action", async () => {
    const result = await withSession(() => {
      const actions = [
        createAgentSession({ idempotencyKey: "open-1" }),
        adoptAgentAttachment(SESSION_ID, STAGED_FILE),
        uploadAgentAttachment(SESSION_ID, {
          attachmentId: ATTACHMENT_ID, filename: "note.txt", bytes: new Uint8Array([1]), contentType: "text/plain"
        }),
        resubmitAgentExecution(SESSION_ID, EXECUTION_ID, {
          mode: "resend", idempotencyKey: "resend-1"
        }),
        createAgentExecutionStreamGrant(SESSION_ID, EXECUTION_ID),
        respondToAgentInputRequest(SESSION_ID, EXECUTION_ID, INPUT_ID, { outcome: "approved" }),
        cancelAgentExecution(SESSION_ID, EXECUTION_ID),
        closeAgentConversation(SESSION_ID),
        resetAgentConversationSandbox(SESSION_ID, { idempotencyKey: "reset-1" })
      ]
      return Promise.allSettled(actions)
    }, { method: "POST", site: "same-site" })

    expect(getAppConfig).not.toHaveBeenCalled()
    expect(result).toHaveLength(9)
    for (const outcome of result) {
      expect(outcome).toMatchObject({
        status: "rejected",
        reason: { status: 403, body: { error: "invalid_request_origin" } }
      })
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("allows the matching Origin when Fetch Metadata is absent", async () => {
    fetchMock.mockResolvedValue(jsonResponse(202, { data: { id: EXECUTION_ID } }))

    await expect(withSession(() => submitAgentExecution(SESSION_ID, EXECUTION_INPUT), {
      method: "POST", origin: "http://localhost"
    })).resolves.toEqual({ id: EXECUTION_ID })
  })

  it("keeps safe reads available on ordinary navigations", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { id: EXECUTION_ID } }))

    await expect(withSession(() => getAgentExecution(SESSION_ID, EXECUTION_ID), {
      method: "GET", site: "cross-site"
    })).resolves.toEqual({ id: EXECUTION_ID })
  })
})

function withSession<T>(
  run: () => T,
  { method, site, origin }: { method: string; site?: string; origin?: string } = { method: "POST", site: "same-origin" }
): T {
  const session: SessionCookie = {
    accessToken: OPERATOR_TOKEN,
    expiresAt: Math.floor(Date.now() / 1000) + 300,
    user: { name: "Test operator", emailHashes: [], subjectType: "hq_user" }
  }
  const cookie = signedCookieHeader({ name: SESSION_COOKIE, value: session, maxAgeSeconds: 300 }).split(";")[0]!
  const headers = new Headers({ cookie })
  if (site !== undefined) headers.set("Sec-Fetch-Site", site)
  if (origin !== undefined) headers.set("Origin", origin)
  const request = new Request("http://localhost/", { method, headers })
  return runWithRequest({ request }, run)
}

function jsonResponse(status: number, body: unknown, headers?: Record<string, string>): Response {
  return Response.json(body, { status, headers })
}

function expectRequest(path: string, method: string, body?: unknown, accept = "application/json"): void {
  const [url, init] = fetchMock.mock.calls[0]!
  expect(url).toBe(`${BASE_URL}/${path}`)
  expect(init?.method).toBe(method)
  expect(init?.headers).toMatchObject({
    Authorization: `Bearer ${OPERATOR_TOKEN}`,
    "X-Deployment-Secret": SECRET,
    Accept: accept
  })
  if (body === undefined) {
    expect(init?.body).toBeUndefined()
  } else {
    expect(init?.headers).toMatchObject({ "Content-Type": "application/json" })
    expect(JSON.parse(String(init?.body))).toEqual(body)
  }
}

describe("agent execution resubmissions", () => {
  it("resends a selected execution with a stable caller key and no replacement text", async () => {
    const receipt = { id: CONTINUATION_ID, session_id: SESSION_ID, accepted_at: ACCEPTED_AT }
    fetchMock.mockImplementation(async () => jsonResponse(202, { data: receipt }))
    const resend = () => resubmitAgentExecution(SESSION_ID, EXECUTION_ID, {
      mode: "resend", idempotencyKey: "resend-1"
    })
    expect(await withSession(resend)).toEqual(receipt)
    expect(await withSession(resend)).toEqual(receipt)
    expect(fetchMock.mock.calls[0]).toEqual(fetchMock.mock.calls[1])
    expectRequest(`${EXECUTION_PATH}/resubmissions`, "POST", { mode: "resend" })
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get("Idempotency-Key")).toBe("resend-1")
  })

  it("sends an explicit edit without modifying the original execution", async () => {
    fetchMock.mockResolvedValue(jsonResponse(202, { data: { id: CONTINUATION_ID } }))

    expect(await withSession(() => resubmitAgentExecution(SESSION_ID, EXECUTION_ID, {
      mode: "edit", text: "A revised message.", idempotencyKey: "edit-1"
    }))).toEqual({ id: CONTINUATION_ID })
    expectRequest(`${EXECUTION_PATH}/resubmissions`, "POST", {
      mode: "edit", text: "A revised message."
    })
  })

  it("rejects an invalid edit or retry key before making the request", async () => {
    await expect(withSession(() => resubmitAgentExecution(SESSION_ID, EXECUTION_ID, {
      mode: "edit", text: " ", idempotencyKey: "edit-1"
    }))).rejects.toMatchObject({ status: 400, body: { error: "invalid_request" } })
    await expect(withSession(() => resubmitAgentExecution(SESSION_ID, EXECUTION_ID, {
      mode: "resend", idempotencyKey: ""
    }))).rejects.toMatchObject({ status: 400, body: { error: "invalid_request" } })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
