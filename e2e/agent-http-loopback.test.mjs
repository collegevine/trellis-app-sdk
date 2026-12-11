import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { test } from "node:test"
import { gzipSync } from "node:zlib"

import { downloadAgentArtifact, submitAgentExecution, uploadAgentAttachment } from "../dist/agents.js"
import { SESSION_COOKIE } from "../dist/auth/cookies.js"
import { runWithRequest } from "../dist/context.js"
import { signedCookieHeader } from "../dist/cookies.js"

test("agent HTTP transport bounds artifact downloads and checks action origins", { timeout: 10_000 }, async (t) => {
  const bytes = Buffer.from("synthetic report with exact bytes")
  const compressed = gzipSync(bytes)
  const oversized = gzipSync(Buffer.alloc(10 * 1024 * 1024 + 1, 0x78))
  let submissions = 0
  let redirectResponses = 0
  let redirectTargetRequests = 0
  const encodings = []
  const redirectTarget = createServer((request, response) => {
    redirectTargetRequests++
    request.resume()
    response.writeHead(204).end()
  })
  redirectTarget.listen(0, "127.0.0.1")
  await once(redirectTarget, "listening")
  t.after(() => closeServer(redirectTarget))
  const server = createServer((request, response) => {
    if (request.url.split("/").includes("redirect-test")) {
      redirectResponses++
      request.resume()
      response.writeHead(307, { Location: "http://127.0.0.1:" + redirectTarget.address().port }).end()
      return
    }
    if (request.method === "POST") {
      submissions++
      request.resume()
      response.writeHead(202, { "Content-Type": "application/json" }).end('{"data":{"id":"execution"}}')
      return
    }
    encodings.push(request.headers["accept-encoding"])
    const headers = {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": 'attachment; filename="report.txt"',
      "Content-Encoding": "gzip"
    }
    const { pathname } = new URL(request.url, "http://127.0.0.1")
    if (pathname.endsWith("/oversized")) {
      response.writeHead(200, { ...headers, "Content-Length": oversized.length }).end(oversized)
    } else if (pathname.endsWith("/chunked")) {
      response.writeHead(200, headers)
      response.write(compressed.subarray(0, 12))
      response.end(compressed.subarray(12))
    } else {
      response.writeHead(200, { ...headers, "Content-Length": compressed.length }).end(compressed)
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => closeServer(server))

  process.env.TRELLIS_APP_AUTH_MODE = "authenticated"
  process.env.TRELLIS_APP_COOKIE_SIGNING_KEY = "ab".repeat(32)
  process.env.TRELLIS_APP_COOKIE_NAME_PREFIX = "sdk-loopback"
  process.env.TRELLIS_APP_API_SECRET = "tas_synthetic"
  process.env.TRELLIS_APP_API_URL = "http://127.0.0.1:" + server.address().port + "/"
  const cookie = signedCookieHeader({
    name: SESSION_COOKIE,
    value: {
      accessToken: "tau_synthetic",
      expiresAt: Math.floor(Date.now() / 1000) + 60,
      user: { name: "Synthetic operator", emailHashes: [], subjectType: "hq_user" }
    },
    maxAgeSeconds: 60
  }).split(";")[0]
  const app = "https://demo.apps.example.test"

  await t.test("handles fixed-length and chunked gzip using the decoded size", async () => {
    const context = { request: new Request(app, { headers: { cookie } }) }
    const download = (id) => runWithRequest(context, () => downloadAgentArtifact(
      "synthetic-chat", id, { historyId: "synthetic-history" }
    ))
    for (const id of ["compressed", "chunked"]) {
      const response = await download(id)
      assert.equal(response.headers.get("content-length"), String(bytes.length))
      assert.equal(response.headers.get("content-encoding"), null)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
    }
    await assert.rejects(download("oversized"), { status: 502, body: { error: "invalid_artifact_download" } })
    assert.deepEqual(encodings, ["identity", "identity", "identity"])
  })

  await t.test("rejects a same-site sibling and forwards a same-origin submit", async () => {
    const submit = (origin, site) => runWithRequest({
      request: new Request(app, { method: "POST", headers: { cookie, origin, "sec-fetch-site": site } })
    }, () => submitAgentExecution("synthetic-chat", { text: "synthetic prompt", idempotencyKey: "loopback" }))
    await assert.rejects(submit("https://sibling.apps.example.test", "same-site"), {
      status: 403, body: { error: "invalid_request_origin" }
    })
    assert.equal(submissions, 0)
    assert.equal((await submit(app, "same-origin")).id, "execution")
    assert.equal(submissions, 1)
  })

  await t.test("refuses redirects from credential-bearing JSON and raw upload calls", async () => {
    const action = () => ({
      request: new Request(app, {
        method: "POST",
        headers: { cookie, origin: app, "sec-fetch-site": "same-origin" }
      })
    })
    await assert.rejects(runWithRequest(action(), () => submitAgentExecution(
      "redirect-test", { text: "synthetic message", idempotencyKey: "redirect" }
    )), TypeError)
    await assert.rejects(runWithRequest(action(), () => uploadAgentAttachment(
      "redirect-test", {
        attachmentId: "f5a562c3-cf57-497e-87c2-9ca6752af591", filename: "report.txt",
        contentType: "text/plain", bytes
      }
    )), TypeError)
    assert.equal(redirectResponses, 2)
    assert.equal(redirectTargetRequests, 0)
  })
})

function closeServer(server) {
  server.closeAllConnections()
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
}
