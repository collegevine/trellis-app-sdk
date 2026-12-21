import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { agent, TrellisAppApiError, type AgentInputRequest } from "./index.js"
import { SESSION_COOKIE, type SessionCookie } from "./auth/cookies.js"
import { runWithRequest } from "./context.js"
import { signedCookieHeader } from "./cookies.js"

const AGENT_ID = "ceaa61f2-db7c-494e-97f7-81faccc6d93d"
const OTHER_AGENT_ID = "65f03cc1-31a8-4582-bf08-5056240fc609"
const client = agent(AGENT_ID)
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

const FILE_INPUT = {
  attachmentId: ATTACHMENT_ID,
  filename: "Census 2027.csv",
  contentType: "text/csv",
  sizeBytes: 1024,
  sha256: "12".repeat(32)
}

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock)
  vi.stubEnv("TRELLIS_API_URL", BASE_URL)
  vi.stubEnv("TRELLIS_APP_API_SECRET", SECRET)
  vi.stubEnv("TRELLIS_APP_AUTH_MODE", "authenticated")
  fetchMock.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("agent sessions", () => {
  const session = { session_id: SESSION_ID, created_at: ACCEPTED_AT }

  it("opens a session with an empty body and retries with the original key", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(201, { data: session }))
    const create = () => client.createSession({ idempotencyKey: "open-1" })

    expect(await withSession(create)).toEqual(session)
    expect(await withSession(create)).toEqual(session)
    expect(fetchMock.mock.calls[0]).toEqual(fetchMock.mock.calls[1])
    expectRequest(SESSIONS_PATH, "POST")
    const headers = new Headers(fetchMock.mock.calls[0]![1]?.headers)
    expect(headers.get("Idempotency-Key")).toBe("open-1")
    expect(headers.has("Content-Type")).toBe(false)
  })

  it("preserves the configured origin and mount prefix for the general API", async () => {
    vi.stubEnv("TRELLIS_API_URL", "https://other.example.com:8443/gateway/trellis/api/v1/")
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { sessions: [] } }))

    await withSession(() => client.listSessions())

    expect(fetchMock.mock.calls[0]![0]).toBe(`https://other.example.com:8443/gateway/trellis/api/v1/${SESSIONS_PATH}`)
  })

  it("lists the signed-in user's sessions and follows a UUID cursor", async () => {
    const page = { sessions: [session], next: SESSION_ID }
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: page }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { sessions: [] } }))

    await withSession(async () => {
      const result = await client.listSessions()
      expect(result).toEqual(page)
      expect(await client.listSessions({ limit: 50, after: result.next })).toEqual({ sessions: [] })
    }, { method: "GET" })

    expectRequest(SESSIONS_PATH, "GET")
    expect(fetchMock.mock.calls[1]![0]).toBe(`${BASE_URL}/${SESSIONS_PATH}?limit=50&after=${SESSION_ID}`)
  })

  it("normalizes the selected agent and UUID cursor without changing the source filter", async () => {
    const selected = agent(AGENT_ID.toUpperCase())
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { sessions: [] } }))

    await withSession(() => selected.listSessions({ after: SESSION_ID.replace("ff", "Ff"), source: "Client:Portal" }))

    expectRequest(`${SESSIONS_PATH}?after=${SESSION_ID}&source=Client%3APortal`, "GET")
  })

  it("filters by creation source only when requested, including on later pages", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { sessions: [session] } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { sessions: [] } }))
    await withSession(async () => {
      await client.listSessions({ source: "current" })
      await client.listSessions({ source: `app:${SESSION_ID}`, after: SESSION_ID })
    }, { method: "GET" })
    expectRequest(`${SESSIONS_PATH}?source=current`, "GET")
    expect(fetchMock.mock.calls[1]![0]).toBe(`${BASE_URL}/${SESSIONS_PATH}?after=${SESSION_ID}&source=app%3A${SESSION_ID}`)
  })

  it.each(["", "two sources", "a,b", "source\n", "x".repeat(257)])("rejects an invalid source before fetching (%#)", async source => {
    await expect(withSession(() => client.listSessions({ source }))).rejects.toMatchObject({ status: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("keeps agents and user credentials separate across overlapping requests", async () => {
    const other = withSession(() => agent(OTHER_AGENT_ID))
    fetchMock.mockImplementation(async () => jsonResponse(201, { data: session }))

    const users = [OPERATOR_TOKEN, "tau_second"]
    await Promise.all(users.map((accessToken, index) =>
      withSession(async () => {
        await Promise.resolve()
        return Promise.all([
          client.createSession({ idempotencyKey: `first-${index}` }),
          other.createSession({ idempotencyKey: `second-${index}` })
        ])
      }, { method: "POST", site: "same-origin", accessToken })
    ))

    const requests = fetchMock.mock.calls.map(([url, init]) => {
      const headers = new Headers(init?.headers)
      return [url, headers.get("Authorization"), headers.get("Idempotency-Key")]
    })
    expect(requests).toHaveLength(4)
    for (const [index, token] of users.entries()) {
      expect(requests).toContainEqual([`${BASE_URL}/${SESSIONS_PATH}`, `Bearer ${token}`, `first-${index}`])
      expect(requests).toContainEqual([
        `${BASE_URL}/orchestrator_agents/${OTHER_AGENT_ID}/sessions`, `Bearer ${token}`, `second-${index}`
      ])
    }
  })

  it("propagates wrong-agent failures for reads and writes without trying another agent", async () => {
    const other = agent(OTHER_AGENT_ID)
    fetchMock.mockImplementation(async () => jsonResponse(404, { error: "session_not_found" }))

    await withSession(async () => {
      const missing = { status: 404, body: { error: "session_not_found" } }
      await expect(other.getHistory(SESSION_ID)).rejects.toMatchObject(missing)
      await expect(other.submitExecution(SESSION_ID, EXECUTION_INPUT)).rejects.toMatchObject(missing)
    })

    const path = `${BASE_URL}/orchestrator_agents/${OTHER_AGENT_ID}/sessions/${SESSION_ID}`
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [path, "GET"], [`${path}/executions`, "POST"]
    ])
  })

  it("rejects a missing create key before fetching", async () => {
    await expect(withSession(() => client.createSession({ idempotencyKey: "" }))).rejects.toMatchObject({ status: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([0, -1, 51, 1.5, NaN])("rejects invalid page size %s", async limit => {
    await withSession(async () => {
      await expect(client.listSessions({ limit })).rejects.toMatchObject({ status: 400 })
      await expect(client.getHistory(SESSION_ID, { limit })).rejects.toMatchObject({ status: 400 })
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(["", "custom-name", "00000000-0000-0000-0000-000000000000", SESSION_ID + "/close"])(
    "rejects malformed session IDs and cursors (%#)", async sessionId => {
      await withSession(async () => {
        await expect(client.listSessions({ after: sessionId })).rejects.toMatchObject({ status: 400 })
        await expect(client.submitExecution(sessionId, EXECUTION_INPUT)).rejects.toMatchObject({ status: 400 })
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
      expect(await client.submitExecution(SESSION_ID, EXECUTION_INPUT)).toEqual(receipt)
      expect(await client.submitExecution(SESSION_ID, EXECUTION_INPUT)).toEqual(receipt)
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
      const receipt = await client.uploadAttachment(SESSION_ID, {
        attachmentId: ATTACHMENT_ID.toUpperCase(), bytes, filename: attachment.name, contentType: attachment.content_type
      })
      expect(receipt).toEqual(attachment)
      await client.submitExecution(SESSION_ID, { ...EXECUTION_INPUT, attachmentIds: [receipt.id] })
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

  it("posts only the intended attachment metadata and validates the returned upload ticket", async () => {
    const ticket = {
      id: ATTACHMENT_ID, ready: false,
      upload_url: "https://storage.example.test/blob?signature=test", expires_at: "2037-01-01T00:00:00Z"
    }
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: ticket }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { id: ATTACHMENT_ID, ready: true } }))
    const record = { ...FILE_INPUT, attachmentId: ATTACHMENT_ID.toUpperCase(), contentType: "TEXT/CSV", privateNote: "internal" }
    const prepare = () => client.prepareAttachment(SESSION_ID.toUpperCase(), record)

    expect(await withSession(prepare)).toEqual(ticket)
    expect(await withSession(prepare)).toEqual({ id: ATTACHMENT_ID, ready: true })
    expect(fetchMock.mock.calls[0]).toEqual(fetchMock.mock.calls[1])
    expectRequest(`${SESSION_PATH}/attachments`, "POST", {
      id: ATTACHMENT_ID, name: FILE_INPUT.filename, content_type: "text/csv", size_bytes: 1024, sha256: FILE_INPUT.sha256
    })
  })

  it("completes using a fresh user request and only the session and attachment UUIDs", async () => {
    const data = { id: ATTACHMENT_ID, name: FILE_INPUT.filename, content_type: "text/csv", size_bytes: 1024 }
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data }))
    const receipt = await withSession(() => client.completeAttachment(SESSION_ID, ATTACHMENT_ID.toUpperCase()))
    expect(receipt).toEqual(data)
    expectRequest(`${SESSION_PATH}/attachments/${ATTACHMENT_ID}/complete`, "POST", {})
  })

  it("propagates permission loss on completion without fetching the object", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(403, { error: "invalid_grant" }))
    await expect(withSession(() => client.completeAttachment(SESSION_ID, ATTACHMENT_ID)))
      .rejects.toMatchObject({ status: 403, body: { error: "invalid_grant" } })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("rejects incorrect checksums and enforces both attachment and app limits before contacting Rails", async () => {
    const prepare = (changes: Partial<typeof FILE_INPUT>) =>
      withSession(() => client.prepareAttachment(SESSION_ID, { ...FILE_INPUT, ...changes }))
    for (const changes of [{ sha256: "bad" }, { sizeBytes: 0 }, { sizeBytes: 10 * 1024 * 1024 + 1 }]) {
      await expect(prepare(changes)).rejects.toMatchObject({ status: 400 })
    }
    vi.stubEnv("TRELLIS_APP_UPLOADS_MAX_BYTES", "1023")
    await expect(prepare({})).rejects.toMatchObject({ status: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects an attachment ticket issued for another file", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { id: INPUT_ID, ready: true } }))
    await expect(withSession(() => client.prepareAttachment(SESSION_ID, FILE_INPUT)))
      .rejects.toMatchObject({ status: 502, body: { error: "invalid_attachment_ticket" } })
  })

  it("redacts malformed attachment tickets and transport failures, including the cause", async () => {
    const url = "https://storage.example.test/object?X-Amz-Signature=SENTINEL"
    fetchMock.mockResolvedValueOnce(new Response(`{"data":{"upload_url":"${url}"`))
      .mockResolvedValueOnce(jsonResponse(200, null))
      .mockResolvedValueOnce(jsonResponse(200, { data: { id: ATTACHMENT_ID, ready: false, upload_url: url } }))
      .mockRejectedValueOnce(new TypeError(url, { cause: new Error(url) }))

    for (let i = 0; i < 4; i++) {
      const failure = withSession(() => client.prepareAttachment(SESSION_ID, FILE_INPUT))
      await expect(failure).rejects.toMatchObject({
        name: "TrellisAppApiError", message: "Invalid attachment ticket", status: 502
      })
      const error = await failure.catch(error => error)
      expect(error.body).toEqual({ error: "invalid_attachment_ticket" })
      expect(error.cause).toBeUndefined()
      expect(JSON.stringify(error)).not.toContain("SENTINEL")
    }
  })

  it("keeps only the status, known code and numeric retry hint on failed attachment requests", async () => {
    const url = "https://storage.example.test/object?X-Amz-Signature=SENTINEL"
    fetchMock.mockResolvedValueOnce(jsonResponse(503, {
      error: "temporarily_unavailable", message: url, details: { upload_url: url }
    }, { "Retry-After": "12" }))
      .mockResolvedValueOnce(jsonResponse(409, { error: url }, { "Retry-After": url }))
      .mockResolvedValueOnce(new Response(url, { status: 403 }))

    for (const [status, body, retryAfter] of [
      [503, { error: "temporarily_unavailable" }, "12"],
      [409, null, undefined],
      [403, null, undefined]
    ] as const) {
      const failure = withSession(() => client.prepareAttachment(SESSION_ID, FILE_INPUT))
      await expect(failure).rejects.toMatchObject({
        name: "TrellisAppApiError", message: "Attachment request failed", status, retryAfter
      })
      const error = await failure.catch(error => error)
      expect(error.body).toEqual(body)
      expect(error.cause).toBeUndefined()
      expect(JSON.stringify(error)).not.toContain("SENTINEL")
    }
  })

  it("keeps attachment order and the exact idempotency key while normalizing UUIDs", async () => {
    const attachmentIds = [ATTACHMENT_ID.toUpperCase(), INPUT_ID.replace("d1", "D1")] as const
    const idempotencyKey = SESSION_ID.toUpperCase()
    fetchMock.mockResolvedValue(jsonResponse(202, { data: { id: EXECUTION_ID } }))

    await withSession(() => client.submitExecution(SESSION_ID.toUpperCase(), {
      text: EXECUTION_INPUT.text, attachmentIds, idempotencyKey
    }))

    expectRequest(`${SESSION_PATH}/executions`, "POST", {
      input: { text: EXECUTION_INPUT.text, attachment_ids: [ATTACHMENT_ID, INPUT_ID] }
    })
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get("Idempotency-Key")).toBe(idempotencyKey)
    expect(attachmentIds[0]).toBe(ATTACHMENT_ID.toUpperCase())
  })

  it.each([ATTACHMENT_ID, ATTACHMENT_ID.toUpperCase()])("rejects duplicate attachments regardless of case (%#)", async id => {
    await expect(withSession(() => client.submitExecution(SESSION_ID, {
      ...EXECUTION_INPUT, attachmentIds: [ATTACHMENT_ID, id]
    }))).rejects.toMatchObject({ status: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(["!", "~".repeat(128)])("preserves visible ASCII idempotency keys at the length boundaries", async (idempotencyKey) => {
    fetchMock.mockResolvedValue(jsonResponse(202, { data: { id: EXECUTION_ID } }))

    await withSession(() => client.submitExecution(SESSION_ID, { ...EXECUTION_INPUT, idempotencyKey }))

    const headers = new Headers(fetchMock.mock.calls[0]![1]?.headers)
    expect(headers.get("Idempotency-Key")).toBe(idempotencyKey)
  })

  it.each(["", " turn-1", "turn-1 ", "turn 1", "turn-1\n", "turn-1\r", "turn-1\t", "café", "\x7f", "a".repeat(129)])(
    "rejects invalid idempotency key %j before Fetch can normalize it",
    async (idempotencyKey) => {
      await expect(withSession(() => client.submitExecution(SESSION_ID, { ...EXECUTION_INPUT, idempotencyKey })))
        .rejects.toMatchObject({ name: "TrellisAppApiError", status: 400, body: { error: "invalid_request" } })

      expect(fetchMock).not.toHaveBeenCalled()
    }
  )

  it("preserves Retry-After so the caller can retry without submitting again automatically", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(429, { error: "execution_capacity" }, { "Retry-After": "5" })
    )

    await expect(withSession(() => client.submitExecution(SESSION_ID, EXECUTION_INPUT)))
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

    expect(await withSession(() => client.getExecution(SESSION_ID, EXECUTION_ID)))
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
      expect(await client.getHistory(SESSION_ID)).toEqual(page)
      expect(await client.getHistory(SESSION_ID, {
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
  const headers = { "Content-Type": "application/octet-stream", "Content-Disposition": disposition }
  const invalidDownload = { status: 502, body: { error: "invalid_artifact_download" } }

  it("returns a private binary attachment under the user's selected history", async () => {
    const body = new Uint8Array([0, 128, 255])
    fetchMock.mockResolvedValue(new Response(body, {
      headers: {
        ...headers,
        "Content-Length": "3",
        "X-Internal-Object-Key": "private-key",
        "Set-Cookie": "internal=never-forward",
      }
    }))

    const result = await withSession(() => client.downloadArtifact(SESSION_ID, INPUT_ID))

    expectRequest(path, "GET", undefined, "application/octet-stream")
    expect(fetchMock.mock.calls[0]?.[1]?.redirect).toBe("error")
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).has("Accept-Encoding")).toBe(false)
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
    fetchMock.mockResolvedValue(new Response("abc", { headers: { ...headers, ...wireHeaders } }))

    const result = await withSession(() => client.downloadArtifact(SESSION_ID, INPUT_ID))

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
    fetchMock.mockResolvedValue(new Response(body, { headers }))

    await expect(withSession(() => client.downloadArtifact(SESSION_ID, INPUT_ID)))
      .rejects.toMatchObject(invalidDownload)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each(["2", "5", "3.0", "3e0", "-3", "3, 3", ""])("rejects length %j before returning a response", async (declaredLength) => {
    fetchMock.mockResolvedValue(new Response("abc", {
      headers: { ...headers, "Content-Length": declaredLength }
    }))

    await expect(withSession(() => client.downloadArtifact(SESSION_ID, INPUT_ID)))
      .rejects.toMatchObject(invalidDownload)
  })

  it("cancels an oversized declared attachment before reading it", async () => {
    const cancel = vi.fn()
    const body = new ReadableStream({ pull(controller) { controller.close() }, cancel }, { highWaterMark: 0 })
    fetchMock.mockResolvedValue(new Response(body, {
      headers: { ...headers, "Content-Length": String(10 * 1024 * 1024 + 1) }
    }))

    await expect(withSession(() => client.downloadArtifact(SESSION_ID, INPUT_ID)))
      .rejects.toMatchObject(invalidDownload)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("accepts exactly 10 MiB across multiple chunks", async () => {
    const limit = 10 * 1024 * 1024
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(limit - 1))
        controller.enqueue(new Uint8Array([255]))
        controller.close()
      }
    })
    fetchMock.mockResolvedValue(new Response(body, { headers: { ...headers, "Content-Length": String(limit) } }))

    const result = await withSession(() => client.downloadArtifact(SESSION_ID, INPUT_ID))

    expect(result.headers.get("Content-Length")).toBe(String(limit))
    const bytes = new Uint8Array(await result.arrayBuffer())
    expect(bytes.byteLength).toBe(limit)
    expect(bytes.at(-1)).toBe(255)
  })

  it("preserves caller cancellation while reading the attachment", async () => {
    const abort = new AbortController()
    const body = new ReadableStream({
      pull(controller) {
        abort.abort()
        controller.close()
      }
    }, { highWaterMark: 0 })
    fetchMock.mockResolvedValue(new Response(body, { headers }))

    await expect(withSession(() => client.downloadArtifact(SESSION_ID, INPUT_ID, { signal: abort.signal })))
      .rejects.toMatchObject({ name: "AbortError" })
    expect(fetchMock.mock.calls[0]![1]?.signal).toBe(abort.signal)
  })

  it("rejects inline content and preserves authorization errors", async () => {
    fetchMock.mockResolvedValueOnce(new Response("<script>bad</script>", {
      headers: { "Content-Type": "text/html", "Content-Disposition": 'inline; filename="bad.html"' }
    })).mockResolvedValueOnce(jsonResponse(404, { error: "not_found" }))

    await expect(withSession(() => client.downloadArtifact(SESSION_ID, INPUT_ID)))
      .rejects.toMatchObject(invalidDownload)
    await expect(withSession(() => client.downloadArtifact(SESSION_ID, INPUT_ID)))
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

    await expect(withSession(() => client.createExecutionStreamGrant(SESSION_ID, EXECUTION_ID, { signal })))
      .resolves.toEqual(grant)

    expectRequest(`${EXECUTION_PATH}/stream-grant`, "POST")
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: "error", signal })
  })

  it("preserves denied access and retry hints", async () => {
    fetchMock.mockResolvedValue(jsonResponse(429, { error: "stream_capacity" }, { "Retry-After": "5" }))

    await expect(withSession(() => client.createExecutionStreamGrant(SESSION_ID, EXECUTION_ID)))
      .rejects.toMatchObject({ status: 429, body: { error: "stream_capacity" }, retryAfter: "5" })
  })

  it.each([
    { token: "bad\r\nheader" },
    { url: "http://orchestrator.example.com/stream" },
    { url: "https://orchestrator.example.com/stream?token=leak" },
    { expires_at: "bad date" }
  ])("rejects invalid grants from the API", async invalid => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { ...grant, ...invalid } }))

    await expect(withSession(() => client.createExecutionStreamGrant(SESSION_ID, EXECUTION_ID)))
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

    expect(await withSession(() => client.listInputRequests(SESSION_ID, EXECUTION_ID)))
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

    const [request] = await withSession(() => client.listInputRequests(SESSION_ID, EXECUTION_ID))
    expect(request).toEqual(recorded)
    expect(request?.kind === "tool_approval" && request.tool_effect?.status).toBe("ambiguous")
  })

  it("uses PUT for question answers, preserving question IDs and the continuation handle", async () => {
    const response = { outcome: "answered" as const, answers: { campus_code: "North" } }
    const answered = { ...question, status: "resolved", response, continuation_execution_id: CONTINUATION_ID }
    fetchMock.mockResolvedValue(jsonResponse(202, { data: answered }))

    expect(await withSession(() => client.respondToInputRequest(
      SESSION_ID, EXECUTION_ID, INPUT_ID, response
    ))).toEqual(answered)
    expectRequest(`${INPUT_PATH}/${INPUT_ID}/response`, "PUT", { response })
  })

  it("normalizes path UUIDs without rewriting question keys or answer text", async () => {
    const response = { outcome: "answered" as const, answers: { CampusID: "North" } }
    fetchMock.mockResolvedValue(jsonResponse(202, { data: { ...question, status: "resolved", response } }))

    await withSession(() => client.respondToInputRequest(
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

    await expect(withSession(() => client.respondToInputRequest(
      SESSION_ID, EXECUTION_ID, INPUT_ID, response
    ))).rejects.toMatchObject({ status: 409, body: { error: "execution_conflict" } })
    expect(fetchMock).toHaveBeenCalledOnce()

    expect(await withSession(() => client.listInputRequests(SESSION_ID, EXECUTION_ID)))
      .toEqual([recorded])
    expect(fetchMock).toHaveBeenLastCalledWith(`${BASE_URL}/${INPUT_PATH}`,
      expect.objectContaining({ method: "GET" }))

    const receipt = { id: CONTINUATION_ID, session_id: SESSION_ID, accepted_at: ACCEPTED_AT }
    fetchMock.mockResolvedValueOnce(jsonResponse(202, { data: receipt }))
    expect(await withSession(() => client.submitExecution(SESSION_ID, EXECUTION_INPUT))).toEqual(receipt)
  })

  it("sends a typed approval denial with an optional reason and no answers", async () => {
    const response = { outcome: "denied" as const, reason: "Outside the task's scope" }
    const denied = { ...approval, status: "resolved", response }
    fetchMock.mockResolvedValue(jsonResponse(202, { data: denied }))

    expect(await withSession(() => client.respondToInputRequest(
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

    expect(await withSession(() => client.respondToInputRequest(
      SESSION_ID, EXECUTION_ID, INPUT_ID, response
    ))).toEqual(request)
    expectRequest(`${INPUT_PATH}/${INPUT_ID}/response`, "PUT", { response })
  })

  it.each([
    [`${EXECUTION_PATH}/cancel`, () => client.cancelExecution(SESSION_ID, EXECUTION_ID)],
    [`${SESSION_PATH}/close`, () => client.closeConversation(SESSION_ID)]
  ])("treats an empty 204 from %s as success", async (path, run) => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))

    await expect(withSession(run)).resolves.toBeUndefined()
    expectRequest(path, "POST")
  })

  it("resets a selected sandbox with a stable idempotency key", async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }))

    const reset = () => client.resetConversationSandbox(SESSION_ID, { idempotencyKey: "reset-1" })
    await expect(withSession(reset)).resolves.toBeUndefined()
    await expect(withSession(reset)).resolves.toBeUndefined()

    expect(fetchMock.mock.calls[0]).toEqual(fetchMock.mock.calls[1])
    expectRequest(`${SESSION_PATH}/sandbox/reset`, "POST")
    expect(fetchMock.mock.calls[0]![1]?.headers).toMatchObject({ "Idempotency-Key": "reset-1" })
  })

  it("requires a valid reset key", async () => {
    await expect(withSession(() => client.resetConversationSandbox(SESSION_ID, { idempotencyKey: "" })))
      .rejects.toMatchObject({ status: 400, body: { error: "invalid_request" } })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("keeps the normal typed API error for an unsuccessful control request", async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "execution_not_found" }))

    const failure = withSession(() => client.cancelExecution(SESSION_ID, EXECUTION_ID))
    await expect(failure).rejects.toBeInstanceOf(TrellisAppApiError)
    await expect(failure).rejects.toMatchObject({ status: 404, body: { error: "execution_not_found" } })
  })

  it("rejects an unexpected 200 HTML response instead of reporting a successful close", async () => {
    fetchMock.mockResolvedValue(new Response("<html>Sign in</html>", { status: 200 }))

    await expect(withSession(() => client.closeConversation(SESSION_ID)))
      .rejects.toMatchObject({ name: "TrellisAppApiError", status: 200 })
  })
})

function agentActions() {
  return [
    client.createSession({ idempotencyKey: "open-1" }),
    client.prepareAttachment(SESSION_ID, FILE_INPUT),
    client.completeAttachment(SESSION_ID, ATTACHMENT_ID),
    client.uploadAttachment(SESSION_ID, {
      attachmentId: ATTACHMENT_ID, filename: "note.txt", bytes: new Uint8Array([1]), contentType: "text/plain"
    }),
    client.submitExecution(SESSION_ID, EXECUTION_INPUT),
    client.resubmitExecution(SESSION_ID, EXECUTION_ID, { mode: "resend", idempotencyKey: "resend-1" }),
    client.createExecutionStreamGrant(SESSION_ID, EXECUTION_ID),
    client.respondToInputRequest(SESSION_ID, EXECUTION_ID, INPUT_ID, { outcome: "approved" }),
    client.cancelExecution(SESSION_ID, EXECUTION_ID),
    client.closeConversation(SESSION_ID),
    client.resetConversationSandbox(SESSION_ID, { idempotencyKey: "reset-1" })
  ]
}

function allOperations() {
  return [
    ...agentActions(),
    client.listSessions(),
    client.getExecution(SESSION_ID, EXECUTION_ID),
    client.getHistory(SESSION_ID),
    client.downloadArtifact(SESSION_ID, INPUT_ID),
    client.listInputRequests(SESSION_ID, EXECUTION_ID)
  ]
}

describe("agent access", () => {
  it.each([
    undefined, null, "", AGENT_ID.toUpperCase() + " ", "00000000-0000-0000-0000-000000000000",
    "private-value/../" + AGENT_ID, AGENT_ID + "\n", [AGENT_ID]
  ])("rejects a malformed agent ID synchronously before fetching (%#)", id => {
    expect(() => agent(id as string)).toThrow(expect.objectContaining({
      name: "TrellisAppApiError", status: 400, body: { error: "invalid_request" },
      message: "The agent ID must be a nonzero UUID"
    }))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("requires a live user on each operation even after an authenticated request", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { sessions: [] } }))
    await withSession(() => client.listSessions())
    fetchMock.mockClear()
    const request = new Request("http://localhost/", {
      method: "POST", headers: { Origin: "http://localhost" }
    })
    const calls = runWithRequest({ request }, allOperations)
    await Promise.all(calls.map(call => expect(call).rejects.toMatchObject({ status: 401 })))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects anonymous deployments for every operation before sending credentials", async () => {
    vi.stubEnv("TRELLIS_APP_AUTH_MODE", "anonymous")
    await Promise.all(allOperations().map(call => expect(call).rejects.toMatchObject({
      status: 403, body: { error: "forbidden" }
    })))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(["00000000-0000-0000-0000-000000000000", "not-a-uuid", ATTACHMENT_ID + "\n"])(
    "rejects invalid execution, request and file UUIDs before fetching (%#)", async id => {
      await withSession(async () => {
        await expect(client.getExecution(SESSION_ID, id)).rejects.toMatchObject({ status: 400 })
        await expect(client.respondToInputRequest(SESSION_ID, EXECUTION_ID, id, { outcome: "denied" }))
          .rejects.toMatchObject({ status: 400 })
        await expect(client.downloadArtifact(SESSION_ID, id)).rejects.toMatchObject({ status: 400 })
        await expect(client.prepareAttachment(SESSION_ID, { ...FILE_INPUT, attachmentId: id }))
          .rejects.toMatchObject({ status: 400 })
        await expect(client.completeAttachment(SESSION_ID, id))
          .rejects.toMatchObject({ status: 400 })
        await expect(client.uploadAttachment(SESSION_ID, {
          attachmentId: id, filename: "note.txt", bytes: new Uint8Array([1]), contentType: "text/plain"
        })).rejects.toMatchObject({ status: 400 })
        await expect(client.submitExecution(SESSION_ID, { ...EXECUTION_INPUT, attachmentIds: [id] }))
          .rejects.toMatchObject({ status: 400 })
      })
      expect(fetchMock).not.toHaveBeenCalled()
    }
  )

  it("does not allow a path ID to resolve to another API route", async () => {
    await withSession(async () => {
      await expect(client.getHistory("..")).rejects.toMatchObject({ status: 400 })
      await expect(client.getExecution(SESSION_ID, "..")).rejects.toMatchObject({ status: 400 })
      await expect(client.respondToInputRequest(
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

    await expect(withSession(() => client.submitExecution(SESSION_ID, EXECUTION_INPUT), {
      method,
      ...(site && { site }),
      ...(origin && { origin })
    })).rejects.toMatchObject({ status: 403, body: { error: "invalid_request_origin" } })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("applies the origin check to every agent action", async () => {
    const actions = withSession(agentActions, { method: "POST", site: "same-site" })
    await Promise.all(actions.map(call => expect(call).rejects.toMatchObject({
      status: 403, body: { error: "invalid_request_origin" }
    })))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("allows the matching Origin when Fetch Metadata is absent", async () => {
    fetchMock.mockResolvedValue(jsonResponse(202, { data: { id: EXECUTION_ID } }))

    await expect(withSession(() => client.submitExecution(SESSION_ID, EXECUTION_INPUT), {
      method: "POST", origin: "http://localhost"
    })).resolves.toEqual({ id: EXECUTION_ID })
  })

  it("keeps safe reads available on ordinary navigations", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { id: EXECUTION_ID } }))

    await expect(withSession(() => client.getExecution(SESSION_ID, EXECUTION_ID), {
      method: "GET", site: "cross-site"
    })).resolves.toEqual({ id: EXECUTION_ID })
  })
})

function withSession<T>(
  run: () => T,
  { method, site, origin, accessToken = OPERATOR_TOKEN }: {
    method: string; site?: string; origin?: string; accessToken?: string
  } = { method: "POST", site: "same-origin" }
): T {
  const session: SessionCookie = {
    accessToken,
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
    const resend = () => client.resubmitExecution(SESSION_ID, EXECUTION_ID, {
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

    expect(await withSession(() => client.resubmitExecution(SESSION_ID, EXECUTION_ID, {
      mode: "edit", text: "A revised message.", idempotencyKey: "edit-1"
    }))).toEqual({ id: CONTINUATION_ID })
    expectRequest(`${EXECUTION_PATH}/resubmissions`, "POST", {
      mode: "edit", text: "A revised message."
    })
  })

  it("rejects an invalid edit or retry key before making the request", async () => {
    await expect(withSession(() => client.resubmitExecution(SESSION_ID, EXECUTION_ID, {
      mode: "edit", text: " ", idempotencyKey: "edit-1"
    }))).rejects.toMatchObject({ status: 400, body: { error: "invalid_request" } })
    await expect(withSession(() => client.resubmitExecution(SESSION_ID, EXECUTION_ID, {
      mode: "resend", idempotencyKey: ""
    }))).rejects.toMatchObject({ status: 400, body: { error: "invalid_request" } })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
