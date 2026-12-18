import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { test } from "node:test"
import { gzipSync } from "node:zlib"

import { agent } from "../dist/index.js"
import { SESSION_COOKIE } from "../dist/auth/cookies.js"
import { runWithRequest } from "../dist/context.js"
import { signedCookieHeader } from "../dist/cookies.js"

test("agent HTTP transport bounds artifact downloads and checks action origins", { timeout: 10_000 }, async (t) => {
  const bytes = Buffer.from("synthetic report with exact bytes")
  const compressed = gzipSync(bytes)
  const oversized = gzipSync(Buffer.alloc(10 * 1024 * 1024 + 1, 0x78))
  const agentId = "ceaa61f2-db7c-494e-97f7-81faccc6d93d"
  const api = "/trellis/api/v1"
  const sessionsPath = `${api}/orchestrator_agents/${agentId}/sessions`
  const otherId = "5256b79a-3b97-468b-a7ed-88a79699aa62"
  const otherPath = `${api}/orchestrator_agents/${otherId}/sessions`
  const chat = agent(agentId.toUpperCase())
  const other = agent(otherId)
  const sessionId = "6f230a1c-e5c2-4b78-9f1b-e885531c2c52"
  const redirectId = "35b7cf1c-f44a-47fc-9bbc-fd5df7df8bb9"
  const plainArtifactId = "cc8cdd34-6f2d-44f3-9fe7-a9d6bc35083e"
  const fixedArtifactId = "49e336cf-8fa0-4ee4-ae42-a6c90bd4041c"
  const chunkedArtifactId = "d667f310-7c3b-4c15-a326-cb7a6be71f3f"
  const oversizedArtifactId = "209420c7-95ad-43db-ac93-b064cd857b19"
  const staged = {
    attachmentId: "f5a562c3-cf57-497e-87c2-9ca6752af591",
    s3Key: `test/school/app/sessions/${sessionId}/0df88c67-b7bf-46d4-849a-c66fa3ff530a/report.txt`,
    filename: "report.txt", contentType: "text/plain"
  }
  const adopted = { id: staged.attachmentId, name: staged.filename, content_type: staged.contentType, size_bytes: 10 * 1024 * 1024 }
  const created = { session_id: sessionId, created_at: "2026-12-01T00:00:00Z" }
  const submissions = []
  let redirectResponses = 0
  let redirectTargetRequests = 0
  const redirectTarget = createServer((request, response) => {
    redirectTargetRequests++
    request.resume()
    response.writeHead(204).end()
  })
  redirectTarget.listen(0, "127.0.0.1")
  await once(redirectTarget, "listening")
  t.after(() => closeServer(redirectTarget))
  const server = createServer((request, response) => {
    if (request.url === otherPath) {
      assert.equal(request.method, "GET")
      assert.equal(request.headers.authorization, "Bearer tau_second")
      assert.equal(request.headers["x-deployment-secret"], "tas_synthetic")
      response.writeHead(200).end(JSON.stringify({ data: { sessions: [] } }))
      return
    }
    if (request.url === `${otherPath}/${sessionId}`) {
      assert.equal(request.method, "GET")
      response.writeHead(404).end(JSON.stringify({ error: "session_not_found" }))
      return
    }
    if (request.url === sessionsPath) {
      assert.equal(request.method, "POST")
      assert.equal(request.headers.authorization, "Bearer tau_synthetic")
      assert.equal(request.headers["x-deployment-secret"], "tas_synthetic")
      assert.equal(request.headers["idempotency-key"], "open-1")
      assert.equal(request.headers["content-type"], undefined)
      assert.equal(request.headers["content-length"], "0")
      response.writeHead(201).end(JSON.stringify({ data: created }))
      return
    }
    if (request.url === sessionsPath + "?limit=1") {
      assert.equal(request.method, "GET")
      assert.equal(request.headers.authorization, "Bearer tau_renewed")
      assert.equal(request.headers["x-deployment-secret"], "tas_redeployed")
      response.writeHead(200).end(JSON.stringify({ data: { sessions: [created], next: sessionId } }))
      return
    }
    if (request.url.startsWith(`${sessionsPath}/${redirectId}/`)) {
      assert.equal(request.headers.authorization, "Bearer tau_synthetic")
      assert.equal(request.headers["x-deployment-secret"], "tas_synthetic")
      redirectResponses++
      request.resume()
      response.writeHead(307, { Location: "http://127.0.0.1:" + redirectTarget.address().port }).end()
      return
    }
    assert.ok(request.url.startsWith(`${sessionsPath}/${sessionId}/`))
    if (request.url === `${sessionsPath}/${sessionId}/attachments/${staged.attachmentId}/adopt`) {
      assert.equal(request.method, "POST")
      assert.equal(request.headers.authorization, "Bearer tau_synthetic")
      assert.equal(request.headers["x-deployment-secret"], "tas_synthetic")
      assert.equal(request.headers["content-type"], "application/json")
      let body = ""
      request.setEncoding("utf8").on("data", chunk => { body += chunk })
      request.on("end", () => {
        assert.deepEqual(JSON.parse(body), {
          s3_key: staged.s3Key, filename: staged.filename, content_type: staged.contentType
        })
        response.writeHead(200).end(JSON.stringify({ data: adopted }))
      })
      return
    }
    if (request.method === "POST") {
      submissions.push({
        key: request.headers["idempotency-key"],
        authorization: request.headers.authorization,
        deployment: request.headers["x-deployment-secret"]
      })
      request.resume()
      response.writeHead(202, { "Content-Type": "application/json" }).end(JSON.stringify({
        data: { id: "execution", session_id: sessionId, accepted_at: created.created_at }
      }))
      return
    }
    assert.equal(request.method, "GET")
    assert.equal(request.headers.authorization, "Bearer tau_synthetic")
    assert.equal(request.headers["x-deployment-secret"], "tas_synthetic")
    const headers = {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": 'attachment; filename="report.txt"'
    }
    const gzipHeaders = { ...headers, "Content-Encoding": "gzip" }
    const { pathname } = new URL(request.url, "http://127.0.0.1")
    if (pathname.endsWith(`/artifacts/${plainArtifactId}`)) {
      response.writeHead(200, { ...headers, "Content-Length": bytes.length }).end(bytes)
    } else if (pathname.endsWith(`/artifacts/${oversizedArtifactId}`)) {
      response.writeHead(200, { ...gzipHeaders, "Content-Length": oversized.length }).end(oversized)
    } else if (pathname.endsWith(`/artifacts/${chunkedArtifactId}`)) {
      response.writeHead(200, gzipHeaders)
      response.write(compressed.subarray(0, 12))
      response.end(compressed.subarray(12))
    } else {
      assert.equal(pathname, `${sessionsPath}/${sessionId}/artifacts/${fixedArtifactId}`)
      response.writeHead(200, { ...gzipHeaders, "Content-Length": compressed.length }).end(compressed)
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => closeServer(server))

  process.env.TRELLIS_APP_AUTH_MODE = "authenticated"
  process.env.TRELLIS_APP_COOKIE_SIGNING_KEY = "ab".repeat(32)
  process.env.TRELLIS_APP_COOKIE_NAME_PREFIX = "sdk-loopback"
  process.env.TRELLIS_APP_API_SECRET = "tas_synthetic"
  process.env.TRELLIS_API_URL = "http://127.0.0.1:" + server.address().port + api + "/"
  function session(accessToken, expiresIn = 60) {
    return signedCookieHeader({
      name: SESSION_COOKIE,
      value: {
        accessToken,
        expiresAt: Math.floor(Date.now() / 1000) + expiresIn,
        user: { name: "Synthetic operator", emailHashes: [], subjectType: "hq_user" }
      },
      maxAgeSeconds: 60
    }).split(";")[0]
  }
  const cookie = session("tau_synthetic")
  const app = "https://demo.apps.example.test"

  await t.test("reuses an agent client without reusing credentials across signed-in users", async () => {
    const submit = (cookie, key) => runWithRequest({
      request: new Request(app, { method: "POST", headers: { cookie, origin: app } })
    }, () => chat.submitExecution(sessionId, { text: "synthetic prompt", idempotencyKey: key }))
    await assert.rejects(submit("", "missing"), { status: 401 })
    await assert.rejects(submit(session("tau_expired", -1), "expired"), { status: 401 })
    assert.equal(submissions.length, 0)
    await Promise.all([submit(session("tau_first"), "first"), submit(session("tau_second"), "second")])
    assert.deepEqual(submissions.sort((a, b) => a.key.localeCompare(b.key)), [
      { key: "first", authorization: "Bearer tau_first", deployment: "tas_synthetic" },
      { key: "second", authorization: "Bearer tau_second", deployment: "tas_synthetic" }
    ])
  })

  await t.test("keeps concurrent agent paths separate and never retries a missing session on another agent", async () => {
    const context = { request: new Request(app, {
      method: "POST", headers: { cookie: session("tau_second"), origin: app }
    }) }
    const [turn, page] = await runWithRequest(context, () => Promise.all([
      chat.submitExecution(sessionId, { text: "synthetic prompt", idempotencyKey: "parallel" }),
      other.listSessions()
    ]))
    assert.equal(turn.session_id, sessionId)
    assert.deepEqual(page.sessions, [])
    await assert.rejects(runWithRequest(context, () => other.getHistory(sessionId)), {
      status: 404, body: { error: "session_not_found" }
    })
  })

  await t.test("creates without a body and lists the same session with renewed credentials", async () => {
    const request = new Request(app, { method: "POST", headers: { cookie, origin: app } })
    const create = () => runWithRequest({ request }, () => chat.createSession({ idempotencyKey: "open-1" }))
    assert.deepEqual(await create(), created)
    assert.deepEqual(await create(), created)
    const renewed = new Request(app, { headers: { cookie: session("tau_renewed") } })
    process.env.TRELLIS_APP_API_SECRET = "tas_redeployed"
    try {
      const page = await runWithRequest({ request: renewed }, () => chat.listSessions({ limit: 1 }))
      assert.deepEqual(page, { sessions: [created], next: sessionId })
    } finally {
      process.env.TRELLIS_APP_API_SECRET = "tas_synthetic"
    }
  })

  await t.test("posts only the staged key and metadata and reads a 10 MiB attachment receipt", async () => {
    const request = new Request(app, { method: "POST", headers: { cookie, origin: app } })
    const receipt = await runWithRequest({ request }, () => chat.adoptAttachment(sessionId, staged))
    assert.deepEqual(receipt, adopted)
  })

  await t.test("bounds plain and gzip downloads by decoded size, including chunked gzip", async () => {
    const context = { request: new Request(app, { headers: { cookie } }) }
    const download = (id) => runWithRequest(context, () => chat.downloadArtifact(sessionId.toUpperCase(), id.toUpperCase()))
    for (const id of [plainArtifactId, fixedArtifactId, chunkedArtifactId]) {
      const response = await download(id)
      assert.equal(response.headers.get("content-length"), String(bytes.length))
      assert.equal(response.headers.get("content-encoding"), null)
      assert.equal(response.headers.get("cache-control"), "private, no-store, no-transform")
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
    }
    await assert.rejects(download(oversizedArtifactId), { status: 502, body: { error: "invalid_artifact_download" } })
  })

  await t.test("rejects a same-site sibling and forwards a same-origin submit", async () => {
    const start = submissions.length
    const submit = (origin, site) => runWithRequest({
      request: new Request(app, { method: "POST", headers: { cookie, origin, "sec-fetch-site": site } })
    }, () => chat.submitExecution(sessionId, { text: "synthetic prompt", idempotencyKey: "loopback" }))
    await assert.rejects(submit("https://sibling.apps.example.test", "same-site"), {
      status: 403, body: { error: "invalid_request_origin" }
    })
    assert.equal(submissions.length, start)
    assert.equal((await submit(app, "same-origin")).id, "execution")
    assert.equal(submissions.length, start + 1)
  })

  await t.test("refuses redirects from credential-bearing JSON and raw upload calls", async () => {
    const action = () => ({
      request: new Request(app, {
        method: "POST",
        headers: { cookie, origin: app, "sec-fetch-site": "same-origin" }
      })
    })
    await assert.rejects(runWithRequest(action(), () => chat.submitExecution(
      redirectId, { text: "synthetic message", idempotencyKey: "redirect" }
    )), TypeError)
    await assert.rejects(runWithRequest(action(), () => chat.uploadAttachment(
      redirectId, {
        attachmentId: "f5a562c3-cf57-497e-87c2-9ca6752af591", filename: "report.txt",
        contentType: "text/plain", bytes
      }
    )), TypeError)
    await assert.rejects(runWithRequest(action(), () => chat.adoptAttachment(redirectId, staged)), TypeError)
    assert.equal(redirectResponses, 3)
    assert.equal(redirectTargetRequests, 0)
  })
})

function closeServer(server) {
  server.closeAllConnections()
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
}
