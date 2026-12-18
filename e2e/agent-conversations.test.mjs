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

async function operatorFixture() {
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

  process.env.TRELLIS_API_URL = new URL("/trellis/api/v1/", origin).href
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

  const { CHAT_AGENT_ID } = await sdk.getAppConfig()
  const chat = sdk.agent(CHAT_AGENT_ID)
  return async (fn) => {
    const request = new Request("http://localhost/", {
      method: "POST",
      headers: { cookie, Origin: "http://localhost" }
    })
    return runWithRequest({ request }, () => fn(chat))
  }
}

function waitForTerminal(asOperator, sessionId, executionId, expectedStatus) {
  return pollUntil(
    () => asOperator(chat => chat.getExecution(sessionId, executionId)),
    (execution) => {
      if (!TERMINAL_STATES.has(execution.status)) return false
      assert.equal(execution.id, executionId)
      assert.equal(execution.status, expectedStatus)
      return true
    },
    { timeoutMs: TURN_TIMEOUT_MS, message: "Expected execution to finish" }
  )
}

async function checkTypedQuestion(asOperator, sessionId, questionExecution) {
  const listRequests = () => asOperator(
    chat => chat.listInputRequests(sessionId, questionExecution)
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

  await waitForTerminal(asOperator, sessionId, questionExecution, "completed")
  const waiting = await asOperator(chat => chat.getHistory(sessionId))
  assert.deepEqual(waiting.pending_input_requests.map(({ id }) => id), [request.id])

  const respond = (response) => asOperator(chat => chat.respondToInputRequest(
    sessionId, questionExecution, request.id, response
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
    asOperator, sessionId, accepted.continuation_execution_id, "completed"
  )
  assert.equal(continued.result.text, "The answer resumed Phase 2.")
  return accepted
}

async function checkPagedHistory(asOperator, sessionId, expectedOrder) {
  const read = (options) => asOperator(
    chat => chat.getHistory(sessionId, options)
  )
  const overview = await read()
  assert.equal(overview.session_id, sessionId)
  assert.deepEqual(overview.pending_input_requests, [])
  assert.deepEqual(overview.entries.map(({ id }) => id), expectedOrder)
  assert.equal(overview.entries[0].event.kind, "user-input-response")
  assert.equal(overview.entries[1].output.input_requests[0].outcome, "answered")

  let before
  for (const [index, expectedId] of expectedOrder.entries()) {
    const page = await read({ limit: 1, before })
    assert.equal(page.session_id, sessionId)
    assert.deepEqual(page.entries.map(({ id }) => id), [expectedId])
    before = page.next_before
    assert.equal(Boolean(before), index < expectedOrder.length - 1)
  }
}

async function checkApprovalDecisions(asOperator, sessionId, executionId, seeder) {
  execFileSync(seeder, [executionId], { timeout: 9_000, stdio: "pipe" })

  const requests = await asOperator(
    chat => chat.listInputRequests(sessionId, executionId)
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
    const respond = () => asOperator(chat => chat.respondToInputRequest(
      sessionId, executionId, request.id, decision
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

async function checkActiveCancellation(t, asOperator, sessionId, submit) {
  const readyPath = process.env.APP_AGENT_CONVERSATION_CANCEL_READY
  const startedAt = Date.now()
  const receipt = await submit("QA_CANCEL_TURN")
  const executionId = receipt.id
  assert.equal(receipt.session_id, sessionId)
  await pollUntil(
    () => asOperator(chat => chat.getExecution(sessionId, executionId)),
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
    approvalContinuationIds = await checkApprovalDecisions(asOperator, sessionId, executionId, seeder)
  })
  const cancel = () => asOperator(chat => chat.cancelExecution(sessionId, executionId))
  assert.equal(await cancel(), undefined)
  assert.equal(await cancel(), undefined)
  await waitForTerminal(asOperator, sessionId, executionId, "canceled")
  return { canceledId: executionId, approvalContinuationIds }
}

test("an app signs in and drives a protected agent conversation end to end", {
  timeout: 180_000
}, async (t) => {
  const asOperator = await operatorFixture()
  const createKey = randomUUID()
  const create = () => asOperator(chat => chat.createSession({ idempotencyKey: createKey }))
  const session = await create()
  const sessionId = session.session_id
  assert.match(sessionId, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
  assert.ok(session.created_at)
  assert.deepEqual(await create(), session)
  const history = (options) => asOperator(chat => chat.getHistory(sessionId, options))
  const submit = (text, idempotencyKey = randomUUID()) => asOperator(
    chat => chat.submitExecution(sessionId, { text, idempotencyKey })
  )
  await assertApiError(asOperator(chat => chat.getHistory(randomUUID())), 404)

  const idempotencyKey = randomUUID()
  const input = "AP2560 fixture initial"
  const first = await submit(input, idempotencyKey)
  assert.ok(first.id && first.accepted_at)
  assert.equal(first.session_id, sessionId)
  assert.deepEqual(await submit(input, idempotencyKey), first)
  await assertApiError(submit("Changed input", idempotencyKey), 409)

  const initial = await waitForTerminal(asOperator, sessionId, first.id, "completed")
  assert.equal(initial.result.text, "AP2560_QUERY_CONFIRMED_initial")
  const { sessions } = await asOperator(chat => chat.listSessions({ limit: 50 }))
  assert.ok(sessions.some(item => item.session_id === sessionId))
  const opening = await history()
  assert.equal(opening.session_id, first.session_id)
  assert.equal(opening.entries[0].event.text, input)
  assert.equal(opening.entries[0].output.text, initial.result.text)

  await assertApiError(
    asOperator(chat => chat.getExecution(randomUUID(), first.id)),
    404
  )
  await assertApiError(
    asOperator(chat => runWithRequest(
      { request: new Request("http://localhost/") },
      () => chat.getExecution(sessionId, first.id)
    )),
    401
  )
  const deploymentSecret = process.env.TRELLIS_APP_API_SECRET
  try {
    process.env.TRELLIS_APP_API_SECRET = `tas_${randomUUID()}`
    await assertApiError(asOperator(chat => chat.getExecution(sessionId, first.id)), 401)
  } finally {
    process.env.TRELLIS_APP_API_SECRET = deploymentSecret
  }

  const question = await submit("QA_QUESTION_TURN")
  assert.equal(question.session_id, first.session_id)
  const response = await checkTypedQuestion(asOperator, sessionId, question.id)
  const continuationId = response.continuation_execution_id
  await checkPagedHistory(asOperator, sessionId, [continuationId, question.id, first.id])

  const { canceledId, approvalContinuationIds } = await checkActiveCancellation(
    t, asOperator, sessionId, submit
  )
  const close = () => asOperator(chat => chat.closeConversation(sessionId))
  assert.equal(await close(), undefined)
  assert.equal(await close(), undefined)
  const closed = await history()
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
