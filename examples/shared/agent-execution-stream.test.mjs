import assert from "node:assert/strict"
import test from "node:test"
import { followAgentExecution, inputRequestSummary } from "./agent-execution-stream.mjs"

const query = { conversationId: "conversation", historyId: "history", executionId: "execution" }
const grant = {
  url: "https://orchestrator.example.test/api/v2/browser/executions/turn/stream",
  token: "browser-stream.token",
  expires_at: new Date(Date.now() + 60_000).toISOString()
}

test("uses the saved execution when requesting the stream grant fails", async t => {
  const grantRequest = t.mock.method(globalThis, "fetch", async () => Response.json({}, { status: 503 }))
  const readHistory = t.mock.fn()
  const onResult = t.mock.fn()

  await followAgentExecution({
    query, signal: new AbortController().signal, readHistory, onResult,
    readExecution: async () => ({ status: "completed", result: { text: "Saved reply" } })
  })

  assert.equal(grantRequest.mock.callCount(), 1)
  assert.equal(readHistory.mock.callCount(), 0)
  assert.equal(onResult.mock.callCount(), 1)
  assert.equal(onResult.mock.calls[0].arguments[0].text, "Saved reply")
})

test("uses the saved history entry when the direct connection and execution lookup both fail", async t => {
  const urls = []
  t.mock.method(globalThis, "fetch", async url => {
    urls.push(url)
    if (url === "/api/stream-grant") return Response.json(grant)
    throw new TypeError("Connection interrupted")
  })
  const output = { status: "completed", text: "Saved reply", artifacts: [{ id: "published" }] }
  const onResult = t.mock.fn()

  await followAgentExecution({
    query, signal: new AbortController().signal, onResult,
    readExecution: async () => { throw new Error("Execution lookup unavailable") },
    readHistory: async () => ({ id: query.executionId, output })
  })

  assert.deepEqual(urls, ["/api/stream-grant", grant.url])
  assert.equal(onResult.mock.callCount(), 1)
  assert.equal(onResult.mock.calls[0].arguments[0], output)
})

test("stops on a definitive authorization refusal", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({}, { status: 403 }))
  const readExecution = t.mock.fn()
  const readHistory = t.mock.fn()
  await assert.rejects(followAgentExecution({
    query, signal: new AbortController().signal, readExecution, readHistory
  }), { status: 403 })
  assert.equal(readExecution.mock.callCount(), 0)
  assert.equal(readHistory.mock.callCount(), 0)
})

test("projects the returned decision and tool effect without copying private tool arguments", () => {
  const effect = { id: "effect", status: "queued" }
  const approval = inputRequestSummary({
    id: "approval", status: "resolved", kind: "tool_approval", response: { outcome: "approved", reason: "private" },
    tool_approval: { arguments: { staffOnly: "private" } }, tool_effect: effect, continuation_execution_id: "continuation"
  })
  assert.deepEqual(approval, {
    id: "approval", status: "resolved", kind: "tool_approval", outcome: "approved",
    tool_effect: effect, continuation_execution_id: "continuation"
  })
  const dismissed = inputRequestSummary({
    id: "question", status: "resolved", kind: "question", response: { outcome: "dismissed" }
  })
  assert.equal(dismissed.outcome, "dismissed")
})
