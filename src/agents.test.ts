import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  cancelAgentExecution,
  closeAgentConversation,
  downloadAgentArtifact,
  getAgentConversationHistory,
  getAgentExecution,
  listAgentInputRequests,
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
import { runWithRequest } from "./context.js"
import { signedCookieHeader } from "./cookies.js"

const BASE_URL = "https://api.example.com/trellis/apps/api/v1"
const OPERATOR_TOKEN = "tau_operator"
const SECRET = "tas_deployment"
const CONVERSATION_ID = "conversation-a"
const ATTACHMENT_ID = "e634233f-10f3-4e6f-b5f0-13a43c59406d"
const EXECUTION_ID = "3e511f3a-5e63-4e73-91e4-65f1106c59ea"
const HISTORY_ID = "351ff4dd-b467-4612-ba96-2b733efd2db1"
const INPUT_ID = "d1d7d534-e1ad-410b-8eb3-4e9e4c723a89"
const CONTINUATION_ID = "3f225620-9f65-44ea-bdc4-d072f40e943b"
const ACCEPTED_AT = "2026-12-02T20:00:00Z"
const SESSION = { historyId: HISTORY_ID }
const CURSOR = "AAAAAAAAAAAAAAAAbcdefghijk_-0123"
const CONVERSATION_PATH = `agents/conversations/${CONVERSATION_ID}`
const EXECUTION_PATH = `${CONVERSATION_PATH}/executions/${EXECUTION_ID}`
const INPUT_PATH = `${EXECUTION_PATH}/user-input-requests`
const HISTORY_QUERY = `?history_id=${HISTORY_ID}`
const EXECUTION_INPUT = { text: "Compare these options.", idempotencyKey: "turn-1" }

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock)
  vi.stubEnv("TRELLIS_APP_API_URL", BASE_URL)
  vi.stubEnv("TRELLIS_APP_API_SECRET", SECRET)
  vi.stubEnv("TRELLIS_APP_AUTH_MODE", "authenticated")
  fetchMock.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("agent executions", () => {
  it("submits and retries the same text with the caller's idempotency key and both credentials", async () => {
    const receipt = { id: EXECUTION_ID, history_id: HISTORY_ID, accepted_at: ACCEPTED_AT }
    fetchMock.mockImplementation(async () => jsonResponse(202, { data: receipt }))

    await withSession(async () => {
      expect(await submitAgentExecution(CONVERSATION_ID, EXECUTION_INPUT)).toEqual(receipt)
      expect(await submitAgentExecution(CONVERSATION_ID, EXECUTION_INPUT)).toEqual(receipt)
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0]).toEqual(fetchMock.mock.calls[1])
    expectRequest(`${CONVERSATION_PATH}/executions`, "POST", {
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
      const receipt = await uploadAgentAttachment(CONVERSATION_ID, {
        attachmentId: ATTACHMENT_ID, bytes, filename: attachment.name, contentType: attachment.content_type
      })
      expect(receipt).toEqual(attachment)
      await submitAgentExecution(CONVERSATION_ID, { ...EXECUTION_INPUT, attachmentIds: [receipt.id] })
    })

    const [upload, submit] = fetchMock.mock.calls
    expect(upload?.[0]).toBe(
      `${BASE_URL}/${CONVERSATION_PATH}/attachments/${ATTACHMENT_ID}?filename=Synthetic+census.txt&content_type=text%2Fplain`
    )
    expect(upload?.[1]).toMatchObject({
      method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: bytes
    })
    expect(JSON.parse(String(submit?.[1]?.body))).toEqual({
      input: { text: EXECUTION_INPUT.text, attachment_ids: [ATTACHMENT_ID] }
    })
  })

  it("sends the selected deployment tier on the same conversation", async () => {
    fetchMock.mockResolvedValue(jsonResponse(202, { data: { id: EXECUTION_ID } }))
    await withSession(() => submitAgentExecution(CONVERSATION_ID, { ...EXECUTION_INPUT, tier: "cv-high" }))
    expectRequest(`${CONVERSATION_PATH}/executions`, "POST", {
      input: { text: EXECUTION_INPUT.text, tier: "cv-high" }
    })
  })

  it("rejects duplicate references before submitting a turn", async () => {
    await expect(withSession(() => submitAgentExecution(CONVERSATION_ID, {
      ...EXECUTION_INPUT, attachmentIds: [ATTACHMENT_ID, ATTACHMENT_ID]
    }))).rejects.toMatchObject({ status: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(["!", "~".repeat(128)])("preserves visible ASCII idempotency keys at the length boundaries", async (idempotencyKey) => {
    fetchMock.mockResolvedValue(jsonResponse(202, { data: { id: EXECUTION_ID } }))

    await withSession(() => submitAgentExecution(CONVERSATION_ID, { ...EXECUTION_INPUT, idempotencyKey }))

    const headers = new Headers(fetchMock.mock.calls[0]![1]?.headers)
    expect(headers.get("Idempotency-Key")).toBe(idempotencyKey)
  })

  it.each(["", " turn-1", "turn-1 ", "turn 1", "turn-1\n", "turn-1\r", "turn-1\t", "café", "\x7f", "a".repeat(129)])(
    "rejects invalid idempotency key %j before Fetch can normalize it",
    async (idempotencyKey) => {
      await expect(withSession(() => submitAgentExecution(CONVERSATION_ID, { ...EXECUTION_INPUT, idempotencyKey })))
        .rejects.toMatchObject({ name: "TrellisAppApiError", status: 400, body: { error: "invalid_request" } })

      expect(fetchMock).not.toHaveBeenCalled()
    }
  )

  it("preserves Retry-After so the caller can retry without submitting again automatically", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(429, { error: "execution_capacity" }, { "Retry-After": "5" })
    )

    await expect(withSession(() => submitAgentExecution(CONVERSATION_ID, EXECUTION_INPUT)))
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

    expect(await withSession(() => getAgentExecution(CONVERSATION_ID, EXECUTION_ID, SESSION)))
      .toEqual(execution)
    expectRequest(`${EXECUTION_PATH}${HISTORY_QUERY}`, "GET")
  })

  it("gets current history by default and pins pagination to the selected history handle", async () => {
    const page = {
      conversation_id: CONVERSATION_ID,
      history_id: HISTORY_ID,
      previous_history_id: "older-history",
      created_at: ACCEPTED_AT,
      entries: [],
      pending_input_requests: [],
      has_more_pending_input_requests: false,
      next_before: CURSOR
    }
    fetchMock.mockImplementation(async () => jsonResponse(200, { data: page }))

    await withSession(async () => {
      expect(await getAgentConversationHistory(CONVERSATION_ID)).toEqual(page)
      expect(await getAgentConversationHistory(CONVERSATION_ID, {
        historyId: HISTORY_ID,
        before: CURSOR,
        limit: 20
      })).toEqual(page)
    })

    expectRequest(CONVERSATION_PATH, "GET")
    const [url, init] = fetchMock.mock.calls[1]!
    expect(new URL(String(url)).pathname).toBe(new URL(`${BASE_URL}/${CONVERSATION_PATH}`).pathname)
    expect(Object.fromEntries(new URL(String(url)).searchParams)).toEqual({
      history_id: HISTORY_ID,
      before: CURSOR,
      limit: "20"
    })
    expect(init?.method).toBe("GET")
  })

  it("rejects a pagination cursor without its history handle before fetching", async () => {
    await expect(withSession(
      // @ts-expect-error A cursor always requires a history ID.
      () => getAgentConversationHistory(CONVERSATION_ID, { before: CURSOR })
    )).rejects.toMatchObject({ name: "TrellisAppApiError", status: 400, body: { error: "invalid_request" } })

    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("agent artifact downloads", () => {
  const path = `${CONVERSATION_PATH}/artifacts/${INPUT_ID}${HISTORY_QUERY}`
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

    const result = await withSession(() => downloadAgentArtifact(CONVERSATION_ID, INPUT_ID, SESSION))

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

    const result = await withSession(() => downloadAgentArtifact(CONVERSATION_ID, INPUT_ID, SESSION))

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

    await expect(withSession(() => downloadAgentArtifact(CONVERSATION_ID, INPUT_ID, SESSION)))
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

    const result = await withSession(() => downloadAgentArtifact(CONVERSATION_ID, INPUT_ID, SESSION))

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

    const result = await withSession(() => downloadAgentArtifact(CONVERSATION_ID, INPUT_ID, SESSION))

    stream!.enqueue(new Uint8Array([1, 2, 3]))
    stream!.close()
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
  })

  it("rejects inline content and preserves authorization errors", async () => {
    fetchMock.mockResolvedValueOnce(new Response("<script>bad</script>", {
      headers: { "Content-Type": "text/html", "Content-Disposition": 'inline; filename="bad.html"' }
    })).mockResolvedValueOnce(jsonResponse(404, { error: "not_found" }))

    await expect(withSession(() => downloadAgentArtifact(CONVERSATION_ID, INPUT_ID, SESSION)))
      .rejects.toMatchObject({ status: 502, body: { error: "invalid_artifact_download" } })
    await expect(withSession(() => downloadAgentArtifact(CONVERSATION_ID, INPUT_ID, SESSION)))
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

    await expect(withSession(() => createAgentExecutionStreamGrant(CONVERSATION_ID, EXECUTION_ID, { ...SESSION, signal })))
      .resolves.toEqual(grant)

    expectRequest(`${EXECUTION_PATH}/stream-grant${HISTORY_QUERY}`, "POST")
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: "error", signal })
  })

  it("preserves denied access and retry hints", async () => {
    fetchMock.mockResolvedValue(jsonResponse(429, { error: "stream_capacity" }, { "Retry-After": "5" }))

    await expect(withSession(() => createAgentExecutionStreamGrant(CONVERSATION_ID, EXECUTION_ID, SESSION)))
      .rejects.toMatchObject({ status: 429, body: { error: "stream_capacity" }, retryAfter: "5" })
  })

  it.each([
    { token: "bad\r\nheader" },
    { url: "http://orchestrator.example.com/stream" },
    { url: "https://orchestrator.example.com/stream?token=leak" },
    { expires_at: "bad date" }
  ])("rejects invalid grants from the API", async invalid => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { ...grant, ...invalid } }))

    await expect(withSession(() => createAgentExecutionStreamGrant(CONVERSATION_ID, EXECUTION_ID, SESSION)))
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

    expect(await withSession(() => listAgentInputRequests(CONVERSATION_ID, EXECUTION_ID, SESSION)))
      .toEqual([question, approval])
    expectRequest(`${INPUT_PATH}${HISTORY_QUERY}`, "GET")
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

    const [request] = await withSession(() => listAgentInputRequests(CONVERSATION_ID, EXECUTION_ID, SESSION))
    expect(request).toEqual(recorded)
    expect(request?.kind === "tool_approval" && request.tool_effect?.status).toBe("ambiguous")
  })

  it("uses PUT for question answers, preserving question IDs and the continuation handle", async () => {
    const response = { outcome: "answered" as const, answers: { campus_code: "North" } }
    const answered = { ...question, status: "resolved", response, continuation_execution_id: CONTINUATION_ID }
    fetchMock.mockResolvedValue(jsonResponse(202, { data: answered }))

    expect(await withSession(() => respondToAgentInputRequest(
      CONVERSATION_ID, EXECUTION_ID, INPUT_ID, response, SESSION
    ))).toEqual(answered)
    expectRequest(`${INPUT_PATH}/${INPUT_ID}/response${HISTORY_QUERY}`, "PUT", { response })
  })

  it("surfaces a grant change and can still read the previous grant's recorded response", async () => {
    const response = { outcome: "answered" as const, answers: { campus_code: "North" } }
    const recorded = { ...question, status: "resolved", response }
    fetchMock
      .mockResolvedValueOnce(jsonResponse(409, { error: "conversation_grant_changed" }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { user_input_requests: [recorded] } }))

    await expect(withSession(() => respondToAgentInputRequest(
      CONVERSATION_ID, EXECUTION_ID, INPUT_ID, response, SESSION
    ))).rejects.toMatchObject({ status: 409, body: { error: "conversation_grant_changed" } })
    expect(fetchMock).toHaveBeenCalledOnce()

    expect(await withSession(() => listAgentInputRequests(CONVERSATION_ID, EXECUTION_ID, SESSION)))
      .toEqual([recorded])
    expect(fetchMock).toHaveBeenLastCalledWith(`${BASE_URL}/${INPUT_PATH}${HISTORY_QUERY}`,
      expect.objectContaining({ method: "GET" }))
  })

  it("sends a typed approval denial with an optional reason and no answers", async () => {
    const response = { outcome: "denied" as const, reason: "Outside the task's scope" }
    const denied = { ...approval, status: "resolved", response }
    fetchMock.mockResolvedValue(jsonResponse(202, { data: denied }))

    expect(await withSession(() => respondToAgentInputRequest(
      CONVERSATION_ID, EXECUTION_ID, INPUT_ID, response, SESSION
    ))).toEqual(denied)
    expectRequest(`${INPUT_PATH}/${INPUT_ID}/response${HISTORY_QUERY}`, "PUT", { response })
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
      CONVERSATION_ID, EXECUTION_ID, INPUT_ID, response, SESSION
    ))).toEqual(request)
    expectRequest(`${INPUT_PATH}/${INPUT_ID}/response${HISTORY_QUERY}`, "PUT", { response })
  })

  it.each([
    [`${EXECUTION_PATH}/cancel`, () => cancelAgentExecution(CONVERSATION_ID, EXECUTION_ID, SESSION)],
    [`${CONVERSATION_PATH}/close`, () => closeAgentConversation(CONVERSATION_ID, SESSION)]
  ])("treats an empty 204 from %s as success", async (path, run) => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))

    await expect(withSession(run)).resolves.toBeUndefined()
    expectRequest(`${path}${HISTORY_QUERY}`, "POST")
  })

  it("resets a selected sandbox with a stable idempotency key", async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }))

    const reset = () => resetAgentConversationSandbox(CONVERSATION_ID, { ...SESSION, idempotencyKey: "reset-1" })
    await expect(withSession(reset)).resolves.toBeUndefined()
    await expect(withSession(reset)).resolves.toBeUndefined()

    expect(fetchMock.mock.calls[0]).toEqual(fetchMock.mock.calls[1])
    expectRequest(`${CONVERSATION_PATH}/sandbox/reset${HISTORY_QUERY}`, "POST")
    expect(fetchMock.mock.calls[0]![1]?.headers).toMatchObject({ "Idempotency-Key": "reset-1" })
  })

  it("requires a valid reset key", async () => {
    await expect(withSession(() => resetAgentConversationSandbox(CONVERSATION_ID, { ...SESSION, idempotencyKey: "" })))
      .rejects.toMatchObject({ status: 400, body: { error: "invalid_request" } })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("keeps the normal typed API error for an unsuccessful control request", async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "execution_not_found" }))

    const failure = withSession(() => cancelAgentExecution(CONVERSATION_ID, EXECUTION_ID, SESSION))
    await expect(failure).rejects.toBeInstanceOf(TrellisAppApiError)
    await expect(failure).rejects.toMatchObject({ status: 404, body: { error: "execution_not_found" } })
  })

  it("rejects an unexpected 200 HTML response instead of reporting a successful close", async () => {
    fetchMock.mockResolvedValue(new Response("<html>Sign in</html>", { status: 200 }))

    await expect(withSession(() => closeAgentConversation(CONVERSATION_ID, SESSION)))
      .rejects.toMatchObject({ name: "TrellisAppApiError", status: 200 })
  })
})

describe("agent access", () => {
  it("rejects anonymous deployments for every operation before sending credentials", async () => {
    vi.stubEnv("TRELLIS_APP_AUTH_MODE", "anonymous")
    const calls = [
      submitAgentExecution(CONVERSATION_ID, EXECUTION_INPUT),
      getAgentExecution(CONVERSATION_ID, EXECUTION_ID, SESSION),
      createAgentExecutionStreamGrant(CONVERSATION_ID, EXECUTION_ID, SESSION),
      getAgentConversationHistory(CONVERSATION_ID),
      listAgentInputRequests(CONVERSATION_ID, EXECUTION_ID, SESSION),
      respondToAgentInputRequest(CONVERSATION_ID, EXECUTION_ID, INPUT_ID, { outcome: "approved" }, SESSION),
      cancelAgentExecution(CONVERSATION_ID, EXECUTION_ID, SESSION),
      closeAgentConversation(CONVERSATION_ID, SESSION),
      resetAgentConversationSandbox(CONVERSATION_ID, { ...SESSION, idempotencyKey: "reset-1" })
    ]
    await Promise.all(calls.map(call => expect(call).rejects.toMatchObject({ status: 401 })))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("does not allow a path ID to resolve to another API route", async () => {
    await withSession(async () => {
      await expect(getAgentConversationHistory("..")).rejects.toMatchObject({ status: 400 })
      await expect(getAgentExecution(CONVERSATION_ID, "..", SESSION)).rejects.toMatchObject({ status: 400 })
      await expect(respondToAgentInputRequest(
        CONVERSATION_ID, EXECUTION_ID, ".", { outcome: "dismissed" }, SESSION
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

    await expect(withSession(() => submitAgentExecution(CONVERSATION_ID, EXECUTION_INPUT), {
      method,
      ...(site && { site }),
      ...(origin && { origin })
    })).rejects.toMatchObject({ status: 403, body: { error: "invalid_request_origin" } })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("applies the origin check to every agent action", async () => {
    const result = await withSession(() => {
      const actions = [
        uploadAgentAttachment(CONVERSATION_ID, {
          attachmentId: ATTACHMENT_ID, filename: "note.txt", bytes: new Uint8Array([1]), contentType: "text/plain"
        }),
        resubmitAgentExecution(CONVERSATION_ID, EXECUTION_ID, {
          ...SESSION, mode: "resend", idempotencyKey: "resend-1"
        }),
        createAgentExecutionStreamGrant(CONVERSATION_ID, EXECUTION_ID, SESSION),
        respondToAgentInputRequest(CONVERSATION_ID, EXECUTION_ID, INPUT_ID, { outcome: "approved" }, SESSION),
        cancelAgentExecution(CONVERSATION_ID, EXECUTION_ID, SESSION),
        closeAgentConversation(CONVERSATION_ID, SESSION),
        resetAgentConversationSandbox(CONVERSATION_ID, { ...SESSION, idempotencyKey: "reset-1" })
      ]
      return Promise.allSettled(actions)
    }, { method: "POST", site: "same-site" })

    expect(result).toHaveLength(7)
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

    await expect(withSession(() => submitAgentExecution(CONVERSATION_ID, EXECUTION_INPUT), {
      method: "POST", origin: "http://localhost"
    })).resolves.toEqual({ id: EXECUTION_ID })
  })

  it("keeps safe reads available on ordinary navigations", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { id: EXECUTION_ID } }))

    await expect(withSession(() => getAgentExecution(CONVERSATION_ID, EXECUTION_ID, SESSION), {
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
    const receipt = { id: CONTINUATION_ID, history_id: HISTORY_ID, accepted_at: ACCEPTED_AT }
    fetchMock.mockImplementation(async () => jsonResponse(202, { data: receipt }))
    const resend = () => resubmitAgentExecution(CONVERSATION_ID, EXECUTION_ID, {
      ...SESSION, mode: "resend", idempotencyKey: "resend-1"
    })
    expect(await withSession(resend)).toEqual(receipt)
    expect(await withSession(resend)).toEqual(receipt)
    expect(fetchMock.mock.calls[0]).toEqual(fetchMock.mock.calls[1])
    expectRequest(`${EXECUTION_PATH}/resubmissions${HISTORY_QUERY}`, "POST", { mode: "resend" })
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get("Idempotency-Key")).toBe("resend-1")
  })

  it("sends an explicit edit without modifying the original execution", async () => {
    fetchMock.mockResolvedValue(jsonResponse(202, { data: { id: CONTINUATION_ID } }))

    expect(await withSession(() => resubmitAgentExecution(CONVERSATION_ID, EXECUTION_ID, {
      ...SESSION, mode: "edit", text: "A revised message.", idempotencyKey: "edit-1"
    }))).toEqual({ id: CONTINUATION_ID })
    expectRequest(`${EXECUTION_PATH}/resubmissions${HISTORY_QUERY}`, "POST", {
      mode: "edit", text: "A revised message."
    })
  })

  it("rejects an invalid edit or retry key before making the request", async () => {
    await expect(withSession(() => resubmitAgentExecution(CONVERSATION_ID, EXECUTION_ID, {
      ...SESSION, mode: "edit", text: " ", idempotencyKey: "edit-1"
    }))).rejects.toMatchObject({ status: 400, body: { error: "invalid_request" } })
    await expect(withSession(() => resubmitAgentExecution(CONVERSATION_ID, EXECUTION_ID, {
      ...SESSION, mode: "resend", idempotencyKey: ""
    }))).rejects.toMatchObject({ status: 400, body: { error: "invalid_request" } })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
