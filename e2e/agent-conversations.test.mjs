import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { test } from "node:test"

import { SESSION_COOKIE } from "../dist/auth/cookies.js"
import { runWithRequest } from "../dist/context.js"
import { assertApiError, pollUntil, sdk } from "./support.mjs"

const LOCAL_PILOT_SCHOOL = "20000000-0000-4000-8000-000000000007"
const TERMINAL_STATES = new Set(["completed", "failed", "canceled"])
const TURN_TIMEOUT_MS = 45_000

function operatorFixture() {
  const path = process.env.APP_AGENT_CONVERSATION_FIXTURE
  assert.ok(path, "Set APP_AGENT_CONVERSATION_FIXTURE to the local pilot fixture-public.json")
  const fixture = JSON.parse(readFileSync(path, "utf8"))
  const origin = new URL(fixture.rails_base_url)
  assert.ok(
    fixture.school_id === LOCAL_PILOT_SCHOOL &&
      origin.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) &&
      origin.pathname === "/" &&
      !origin.username &&
      !origin.password &&
      !origin.search &&
      !origin.hash,
    "Agent conversation tests require the synthetic pilot school and loopback Rails"
  )

  const credentials = JSON.parse(
    readFileSync(resolve(dirname(path), "fixture-credentials.json"), "utf8")
  )
  assert.ok(
    /^tau_[\w-]+$/.test(credentials.operator_bearer) &&
      /^tas_[\w-]+$/.test(credentials.deployment_secret),
    "The local fixture needs operator and deployment credentials"
  )

  process.env.TRELLIS_APP_API_URL = new URL("/trellis/apps/api/v1/", origin).href
  process.env.TRELLIS_APP_AUTH_MODE = "authenticated"
  process.env.TRELLIS_APP_COOKIE_SIGNING_KEY = randomBytes(32).toString("hex")
  process.env.TRELLIS_APP_COOKIE_NAME_PREFIX = "agent-e2e"
  process.env.TRELLIS_APP_API_SECRET = credentials.deployment_secret

  const session = {
    accessToken: credentials.operator_bearer,
    expiresAt: Math.floor(Date.now() / 1000) + 300,
    user: { name: "SDK e2e operator", emailHashes: [], subjectType: "hq_user" }
  }
  const cookie = sdk
    .signedCookieHeader({ name: SESSION_COOKIE, value: session, maxAgeSeconds: 300 })
    .split(";")[0]

  return async (fn) => {
    const request = new Request("http://localhost/", {
      method: "POST",
      headers: { cookie, Origin: "http://localhost" }
    })
    return runWithRequest({ request }, fn)
  }
}

function waitForTerminal(asOperator, conversationId, executionId, binding, expectedStatus) {
  return pollUntil(
    () => asOperator(() => sdk.getAgentExecution(conversationId, executionId, binding)),
    (execution) => {
      if (!TERMINAL_STATES.has(execution.status)) return false
      assert.equal(execution.id, executionId)
      assert.equal(execution.status, expectedStatus)
      return true
    },
    { timeoutMs: TURN_TIMEOUT_MS, message: "Expected execution to finish" }
  )
}

async function checkTypedQuestion(asOperator, conversationId, questionExecution, binding) {
  const listRequests = () => asOperator(
    () => sdk.listAgentInputRequests(conversationId, questionExecution, binding)
  )
  const [request] = await pollUntil(
    listRequests,
    (requests) => requests.length === 1,
    { timeoutMs: TURN_TIMEOUT_MS, message: "Expected a durable Harness question" }
  )
  assert.equal(request.kind, "question")
  assert.equal(request.status, "pending")
  const [question] = request.question.questions
  assert.ok(question.id)
  assert.ok(question.options.some(({ label }) => label === "Yes"))

  await waitForTerminal(asOperator, conversationId, questionExecution, binding, "completed")
  const waiting = await asOperator(() => sdk.getAgentConversationHistory(conversationId, binding))
  assert.deepEqual(waiting.pending_input_requests.map(({ id }) => id), [request.id])

  const respond = (response) => asOperator(() => sdk.respondToAgentInputRequest(
    conversationId, questionExecution, request.id, response, binding
  ))
  const answer = { outcome: "answered", answers: { [question.id]: "Yes" } }
  const accepted = await respond(answer)
  assert.equal(accepted.id, request.id)
  assert.equal(accepted.status, "resolved")
  assert.deepEqual(accepted.response, answer)
  assert.ok(accepted.continuation_execution_id)
  assert.notEqual(accepted.continuation_execution_id, questionExecution)
  assert.deepEqual(await respond(answer), accepted)
  await assertApiError(respond({ outcome: "dismissed" }), 409)
  assert.deepEqual(await listRequests(), [accepted])

  const continued = await waitForTerminal(
    asOperator, conversationId, accepted.continuation_execution_id, binding, "completed"
  )
  assert.equal(continued.result.text, "The answer resumed Phase 2.")
  return accepted
}

async function checkPagedHistory(asOperator, conversationId, binding, expectedOrder) {
  const read = (options) => asOperator(
    () => sdk.getAgentConversationHistory(conversationId, options)
  )
  const overview = await read(binding)
  assert.deepEqual(overview.pending_input_requests, [])
  assert.deepEqual(overview.entries.map(({ id }) => id), expectedOrder)
  assert.equal(overview.entries[0].event.kind, "user-input-response")
  assert.equal(overview.entries[1].output.input_requests[0].outcome, "answered")

  let before
  for (const [index, expectedId] of expectedOrder.entries()) {
    const page = await read({ ...binding, limit: 1, before })
    assert.deepEqual(page.entries.map(({ id }) => id), [expectedId])
    before = page.next_before
    assert.equal(Boolean(before), index < expectedOrder.length - 1)
  }
}

async function checkApprovalDecisions(asOperator, conversationId, executionId, binding, seeder) {
  execFileSync(seeder, [executionId], { timeout: 9_000, stdio: "pipe" })

  const requests = await asOperator(
    () => sdk.listAgentInputRequests(conversationId, executionId, binding)
  )
  const names = new Map(requests.map((request) => [request.tool_approval.tool_name, request]))
  assert.equal(names.size, 2)
  const continuationIds = []
  for (const [toolName, outcome] of [
    ["qa_fixture_approval_yes", "approved"],
    ["qa_fixture_approval_no", "denied"]
  ]) {
    const request = names.get(toolName)
    assert.equal(request.kind, "tool_approval")
    assert.equal(request.status, "pending")
    assert.deepEqual(request.tool_approval.arguments, { source: "local test fixture" })
    const decision = { outcome, reason: "synthetic fixture decision" }
    const respond = () => asOperator(() => sdk.respondToAgentInputRequest(
      conversationId, executionId, request.id, decision, binding
    ))
    const accepted = await respond()
    assert.equal(accepted.id, request.id)
    assert.equal(accepted.status, "resolved")
    assert.deepEqual(accepted.response, decision)
    const continuationId = accepted.continuation_execution_id
    assert.ok(continuationId)
    assert.notEqual(continuationId, executionId)
    continuationIds.push(continuationId)
    assert.deepEqual(await respond(), accepted)
  }
  assert.equal(new Set(continuationIds).size, 2)
  return continuationIds
}

async function checkActiveCancellation(t, asOperator, conversationId, submit, binding) {
  const readyPath = process.env.APP_AGENT_CONVERSATION_CANCEL_READY
  const startedAt = Date.now()
  const receipt = await submit("QA_CANCEL_TURN")
  const executionId = receipt.id
  assert.equal(receipt.history_id, binding.historyId)
  await pollUntil(
    () => asOperator(() => sdk.getAgentExecution(conversationId, executionId, binding)),
    (execution) => {
      assert.ok(!TERMINAL_STATES.has(execution.status), "Model finished before cancellation")
      return execution.status === "running" &&
        (!readyPath || statSync(readyPath, { throwIfNoEntry: false })?.mtimeMs >= startedAt)
    },
    { timeoutMs: TURN_TIMEOUT_MS, message: "Expected a running agent to cancel" }
  )

  const seeder = process.env.APP_AGENT_CONVERSATION_APPROVAL_SEEDER
  let approvalContinuationIds = []
  await t.test("accepts and rejects tool approval requests", {
    skip: seeder ? false : "Set APP_AGENT_CONVERSATION_APPROVAL_SEEDER to exercise approval decisions"
  }, async () => {
    approvalContinuationIds = await checkApprovalDecisions(asOperator, conversationId, executionId, binding, seeder)
  })
  const cancel = () => asOperator(() => sdk.cancelAgentExecution(conversationId, executionId, binding))
  assert.equal(await cancel(), undefined)
  assert.equal(await cancel(), undefined)
  await waitForTerminal(asOperator, conversationId, executionId, binding, "canceled")
  return { canceledId: executionId, approvalContinuationIds }
}

test("an app signs in and drives a protected agent conversation end to end", {
  timeout: 180_000
}, async (t) => {
  const asOperator = operatorFixture()
  const conversationId = `sdk-agent-${randomUUID()}`
  const history = (options) => asOperator(() => sdk.getAgentConversationHistory(conversationId, options))
  const submit = (text, idempotencyKey = randomUUID()) => asOperator(
    () => sdk.submitAgentExecution(conversationId, { text, idempotencyKey })
  )
  await assertApiError(history(), 404)

  const idempotencyKey = randomUUID()
  const input = "AP2560 fixture initial"
  const first = await submit(input, idempotencyKey)
  assert.ok(first.id && first.history_id && first.accepted_at)
  assert.deepEqual(await submit(input, idempotencyKey), first)
  await assertApiError(submit("Changed input", idempotencyKey), 409)

  const binding = { historyId: first.history_id }
  const initial = await waitForTerminal(asOperator, conversationId, first.id, binding, "completed")
  assert.equal(initial.result.text, "AP2560_QUERY_CONFIRMED_initial")
  const opening = await history()
  assert.equal(opening.history_id, first.history_id)
  assert.equal(opening.entries[0].event.text, input)
  assert.equal(opening.entries[0].output.text, initial.result.text)

  await assertApiError(
    asOperator(() => sdk.getAgentExecution(`other-${randomUUID()}`, first.id, binding)),
    404
  )
  await assertApiError(
    Promise.resolve().then(() => runWithRequest(
      { request: new Request("http://localhost/") },
      () => sdk.getAgentExecution(conversationId, first.id, binding)
    )),
    401
  )
  const deploymentSecret = process.env.TRELLIS_APP_API_SECRET
  try {
    process.env.TRELLIS_APP_API_SECRET = `tas_${randomUUID()}`
    await assertApiError(asOperator(() => sdk.getAgentExecution(conversationId, first.id, binding)), 401)
  } finally {
    process.env.TRELLIS_APP_API_SECRET = deploymentSecret
  }

  const question = await submit("QA_QUESTION_TURN")
  assert.equal(question.history_id, first.history_id)
  const response = await checkTypedQuestion(asOperator, conversationId, question.id, binding)
  const continuationId = response.continuation_execution_id
  await checkPagedHistory(asOperator, conversationId, binding, [continuationId, question.id, first.id])

  const { canceledId, approvalContinuationIds } = await checkActiveCancellation(
    t, asOperator, conversationId, submit, binding
  )
  const close = () => asOperator(() => sdk.closeAgentConversation(conversationId, binding))
  assert.equal(await close(), undefined)
  assert.equal(await close(), undefined)
  const closed = await history(binding)
  assert.ok(closed.closed_at)
  const resumed = closed.entries.slice(0, approvalContinuationIds.length)
  assert.deepEqual(resumed.map(({ id }) => id), [...approvalContinuationIds].reverse())
  for (const entry of resumed) {
    assert.equal(entry.event.kind, "user-input-response")
    assert.ok(TERMINAL_STATES.has(entry.output.status))
  }
  assert.deepEqual(closed.entries.slice(resumed.length).map(({ id, output }) => [id, output.status]), [
    [canceledId, "canceled"],
    [continuationId, "completed"],
    [question.id, "completed"],
    [first.id, "completed"]
  ])
  await assertApiError(submit("QA_AFTER_CLOSE"), 409, "execution_conflict")
})
