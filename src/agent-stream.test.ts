import { afterEach, describe, expect, it, vi } from "vitest"
import { AgentExecutionStreamProtocolError, openAgentExecutionStream, readAgentExecutionEvents } from "./client.js"
import type { AgentExecutionStreamEvent } from "./client.js"

const encode = (value: string) => new TextEncoder().encode(value)

describe("direct agent execution stream", () => {
  const grant = {
    url: "https://orchestrator.example.com/api/v2/browser/executions/turn/stream",
    token: "browser-stream.token",
    expires_at: "2026-12-02T20:00:30Z"
  }

  afterEach(() => vi.unstubAllGlobals())

  it("sends only the scoped grant and resume cursor and returns the unread body", async () => {
    const upstream = new Response("event: output\n\n", { headers: { "Content-Type": "text/event-stream; charset=utf-8" } })
    const fetch = vi.fn().mockResolvedValue(upstream)
    const { signal } = new AbortController()
    vi.stubGlobal("fetch", fetch)

    expect(await openAgentExecutionStream(grant, { lastEventId: "c1-0.d0", signal })).toBe(upstream)
    expect(upstream.bodyUsed).toBe(false)
    expect(fetch).toHaveBeenCalledWith(grant.url, {
      headers: { Accept: "text/event-stream", Authorization: `Bearer ${grant.token}`, "Last-Event-ID": "c1-0.d0" },
      signal, credentials: "omit", redirect: "error", cache: "no-store"
    })
  })

  it.each([204, 401, 410, 429])("returns HTTP %d and its headers for the caller to handle", async status => {
    const upstream = new Response(null, { status, headers: { "Retry-After": "5" } })
    const fetch = vi.fn().mockResolvedValue(upstream)
    vi.stubGlobal("fetch", fetch)

    expect(await openAgentExecutionStream(grant)).toBe(upstream)
    expect(fetch.mock.calls[0]?.[1]?.headers).not.toHaveProperty("Last-Event-ID")
  })

  it("rejects an unsafe grant or cursor before making a request", async () => {
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)

    await expect(openAgentExecutionStream({ ...grant, url: `${grant.url}?token=secret` }))
      .rejects.toBeInstanceOf(AgentExecutionStreamProtocolError)
    await expect(openAgentExecutionStream(grant, { lastEventId: "unsafe\r\n" }))
      .rejects.toBeInstanceOf(AgentExecutionStreamProtocolError)
    expect(fetch).not.toHaveBeenCalled()
  })

  it("cancels an unexpected successful response", async () => {
    const cancel = vi.fn()
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new ReadableStream({ cancel }), {
      headers: { "Content-Type": "text/html" }
    })))

    await expect(openAgentExecutionStream(grant)).rejects.toBeInstanceOf(AgentExecutionStreamProtocolError)
    expect(cancel).toHaveBeenCalledOnce()
  })
})

function bytes(chunks: Iterable<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = chunks[Symbol.iterator]()
  return new ReadableStream({
    pull(controller) {
      const chunk = iterator.next()
      if (chunk.done) controller.close()
      else controller.enqueue(chunk.value)
    }
  })
}

async function collect(body: ReadableStream<Uint8Array>): Promise<AgentExecutionStreamEvent[]> {
  const events: AgentExecutionStreamEvent[] = []
  for await (const event of readAgentExecutionEvents(body)) events.push(event)
  return events
}

describe("agent execution event decoding", () => {
  it("decodes only typed tool status and uses a separate cursor", async () => {
    const tool = { id: "439c1dc9-3167-4071-ada5-276252e339a7", name: "mcp__ontology__query", status: "running" }
    const wire = 'id: c1-0.d0\nevent: tool_progress\ndata: ' +
      JSON.stringify({ ...tool, arguments: { protected: true }, providerPayload: "private" }) + '\n\n'
    expect(await collect(bytes([encode(wire)]))).toEqual([
      { type: "tool_progress", id: "c1-0.d0", data: tool }
    ])
  })

  it("handles UTF-8, CRLF, LF, and CR when every byte is split across reads", async () => {
    const text = [
      "\uFEFF: initial comment\r\n\r\n",
      'id: c1-0.d0\r\nevent: output\r\ndata: {"text":\r\ndata: "Hi 💬"}\r\n\r\n',
      ": keepalive\n\n",
      'event: replay_unavailable\ndata: {"reason":"chunk_store_unavailable"}\n\n',
      'id: c1-0.d1\revent: terminal\rdata: {"status":"canceled","reason":"user_canceled"}\r\r'
    ].join("")

    const chunks = Array.from(encode(text), value => Uint8Array.of(value))

    expect(await collect(bytes(chunks))).toEqual([
      { type: "output", id: "c1-0.d0", data: { text: "Hi 💬" } },
      { type: "replay_unavailable", data: { reason: "chunk_store_unavailable" } },
      { type: "terminal", id: "c1-0.d1", data: { status: "canceled", reason: "user_canceled" } }
    ])
  })

  it("yields a complete frame before the upstream closes and cancels on early exit", async () => {
    let canceled = false
    const source = new ReadableStream({
      start(controller) {
        controller.enqueue(encode('id: c1-0.d0\nevent: output\ndata: {"text":"Partial"}\n\n'))
      },
      cancel() { canceled = true }
    })
    for await (const event of readAgentExecutionEvents(source)) {
      expect(event).toEqual({ type: "output", id: "c1-0.d0", data: { text: "Partial" } })
      break
    }
    expect(canceled).toBe(true)
    expect(source.locked).toBe(false)
  })

  it("decodes pending inputs without confusing the cursor with the input ID", async () => {
    const question = {
      id: "question-id", kind: "question", status: "pending",
      question: { questions: [{ id: "topic", text: "Pick a topic", options: [{ label: "Rates" }] }] }
    }
    const approval = {
      id: "approval-id", kind: "tool_approval", status: "pending",
      tool_approval: { tool_name: "read", arguments: { parameters: ["North", true] }, confirmation_required: true }
    }
    const text = [
      `id: c1-0.d1\nevent: user_input_request\ndata: ${JSON.stringify(question)}\n\n`,
      `id: c1-0.d2\nevent: user_input_request\ndata: ${JSON.stringify(approval)}\n\n`,
      'event: replay_expired\ndata: {"reason":"cursor_expired"}\n\n'
    ].join("")

    expect(await collect(bytes([encode(text)]))).toEqual([
      { type: "user_input_request", id: "c1-0.d1", data: question },
      { type: "user_input_request", id: "c1-0.d2", data: approval },
      { type: "replay_expired", data: { reason: "cursor_expired" } }
    ])
  })

  it("replays a request resolved on another device without forwarding a decision", async () => {
    const request = {
      id: "approval-id", kind: "tool_approval", status: "resolved",
      tool_approval: { tool_name: "read", arguments: {} }
    }
    const data = { ...request, response: { outcome: "approved" }, tool_effect: { id: "private" } }
    const frame = `id: c1-0.d1\nevent: user_input_request\ndata: ${JSON.stringify(data)}\n\n`

    expect(await collect(bytes([encode(frame)]))).toEqual([
      { type: "user_input_request", id: "c1-0.d1", data: request }
    ])
  })

  it("ignores future event types and discards a final frame without a blank separator", async () => {
    const text = "id: c1-0.d0\nevent: future_event\ndata: new-format\n\n" +
      'id: c1-0.d1\nevent: output\ndata: {"text":"Incomplete"}\n'

    expect(await collect(bytes([encode(text)]))).toEqual([])
  })

  it.each([
    'event: output\ndata: {"text":"Missing cursor"}\n\n',
    "id: c1-0.d0\nevent: output\ndata: {invalid}\n\n",
    'id: c1-0.d0\nevent: terminal\ndata: {"status":"running"}\n\n',
    'id: c1-0.d0\nevent: user_input_request\ndata: {"kind":"question","status":"pending"}\n\n'
  ])("reports malformed recognized events as protocol errors", async text => {
    await expect(collect(bytes([encode(text)])))
      .rejects.toBeInstanceOf(AgentExecutionStreamProtocolError)
  })

  it("propagates transport errors without converting them into protocol errors", async () => {
    const failure = new TypeError("Connection interrupted")
    const source = new ReadableStream<Uint8Array>({ pull(controller) { controller.error(failure) } })
    await expect(collect(source)).rejects.toBe(failure)
    expect(source.locked).toBe(false)
  })
})
