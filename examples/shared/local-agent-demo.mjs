import { randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { basename, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { build } from "esbuild"
import {
  cancelAgentExecution,
  closeAgentConversation,
  createAgentExecutionStreamGrant,
  downloadAgentArtifact,
  getAgentConversationHistory,
  getAgentExecution,
  listAgentInputRequests,
  respondToAgentInputRequest,
  resubmitAgentExecution,
  signedCookieHeader,
  submitAgentExecution,
  uploadAgentAttachment,
  TrellisAppApiError
} from "@collegevine/trellis-app-sdk"
import { SESSION_COOKIE } from "../../dist/auth/cookies.js"
import { runWithRequest } from "../../dist/context.js"

const SYNTHETIC_SCHOOL = "20000000-0000-4000-8000-000000000007"
const MAX_BODY_BYTES = 128 * 1024
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
const SESSION_SECONDS = 300
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"])

export async function buildAgentDemoClient(entry, bundle) {
  const outfile = fileURLToPath(bundle)
  await build({
    entryPoints: [fileURLToPath(entry)],
    outfile,
    bundle: true,
    format: "esm",
    platform: "browser",
    jsx: "automatic",
    minify: true
  })
  return [
    [`/${basename(outfile)}`, [bundle, "text/javascript; charset=utf-8"]],
    ["/agent-ui.css", [import.meta.resolve("@collegevine/trellis-app-sdk/agent-ui.css"), "text/css; charset=utf-8"]]
  ]
}

export class DemoError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function readFixture() {
  const path = process.env.AGENTS_DEMO_FIXTURE
  if (!path) throw new Error("Set AGENTS_DEMO_FIXTURE to the local pilot fixture-public.json.")

  const fixture = JSON.parse(await readFile(path, "utf8"))
  if (typeof fixture.mcp_enabled !== "boolean") {
    throw new Error("The local fixture must declare whether MCP is enabled.")
  }
  const rails = new URL(fixture.rails_base_url)
  if (fixture.school_id !== SYNTHETIC_SCHOOL || rails.protocol !== "http:" ||
      !LOOPBACK_HOSTS.has(rails.hostname) || rails.pathname !== "/" ||
      rails.username || rails.password || rails.search || rails.hash) {
    throw new Error("The demo needs the synthetic pilot school and a loopback Rails origin.")
  }
  const streamOrigin = new URL(process.env.AGENTS_DEMO_STREAM_ORIGIN ?? "http://127.0.0.1:35925")
  if (streamOrigin.protocol !== "http:" || !LOOPBACK_HOSTS.has(streamOrigin.hostname) ||
      streamOrigin.pathname !== "/" || streamOrigin.username || streamOrigin.password || streamOrigin.search || streamOrigin.hash) {
    throw new Error("AGENTS_DEMO_STREAM_ORIGIN must be a loopback HTTP origin.")
  }

  const credentials = JSON.parse(await readFile(resolve(dirname(path), "fixture-credentials.json"), "utf8"))
  if (!/^tau_[\w-]+$/.test(credentials.operator_bearer ?? "") ||
      !/^tas_[\w-]+$/.test(credentials.deployment_secret ?? "")) {
    throw new Error("The local fixture needs operator and deployment credentials.")
  }
  return {
    rails, streamOrigin: streamOrigin.origin, mcpEnabled: fixture.mcp_enabled,
    operatorBearer: credentials.operator_bearer, deploymentSecret: credentials.deployment_secret
  }
}

function field(input, name) {
  const value = input[name]
  if (typeof value !== "string" || value.length === 0) {
    throw new DemoError(400, "invalid_request", `Supply ${name}.`)
  }
  return value
}

function selection(input) {
  return { historyId: field(input, "historyId") }
}

function pageSize(value) {
  if (value === undefined) return undefined
  if (!/^\d{1,2}$/.test(value) || Number(value) < 1 || Number(value) > 50) {
    throw new DemoError(400, "invalid_request", "History page size must be between 1 and 50.")
  }
  return Number(value)
}

function object(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new DemoError(400, "invalid_request", "Send a JSON object.")
  }
  return value
}

async function readBody(req) {
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new DemoError(415, "invalid_content_type", "Use application/json.")
  }
  const bytes = await readBodyBytes(req, MAX_BODY_BYTES)
  let body
  try {
    body = JSON.parse(bytes.toString("utf8"))
  } catch {
    throw new DemoError(400, "invalid_request", "The request body is invalid JSON.")
  }
  return object(body)
}

async function readBodyBytes(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) {
      req.resume()
      throw new DemoError(413, "body_too_large", "This request is too large.")
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(body))
}

function writeError(res, error) {
  if (error instanceof DemoError) {
    json(res, error.status, { error: error.code, message: error.message })
    return
  }
  if (error instanceof TrellisAppApiError && error.status >= 400 && error.status <= 599) {
    const code = error.body?.error
    if (/^\d{1,5}$/.test(error.retryAfter ?? "")) res.setHeader("Retry-After", error.retryAfter)
    const message = {
      400: "Rails rejected the request.",
      401: "The demo operator session expired or is invalid. Restart the synthetic backend and demo.",
      403: "The demo operator is not authorized for this action.",
      404: "This conversation or execution is unavailable.",
      409: "The request conflicts with the saved conversation state. Refresh the conversation and retry.",
      429: "The agent is at capacity. Try again shortly.",
      503: "Rails could not reach the agent runtime."
    }[error.status] ?? "The agent request failed."
    json(res, error.status, {
      error: typeof code === "string" && /^[a-z0-9_]{1,80}$/.test(code) ? code : "agent_request_failed",
      message
    })
    return
  }
  json(res, 502, { error: "backend_unavailable", message: "The local Rails backend is unavailable." })
}

export async function serveLocalAgentDemo({
  entrypoint, assets, defaultPort, name,
  prepareText = text => text, presentHistory = history => history
}) {
  const port = Number(process.env.AGENTS_DEMO_PORT ?? defaultPort)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("AGENTS_DEMO_PORT must be a valid TCP port.")
  }

  const origin = `http://127.0.0.1:${port}`
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`])
  const allowedOrigins = new Set([...allowedHosts].map(host => `http://${host}`))
  const { rails, streamOrigin, mcpEnabled, operatorBearer, deploymentSecret } = await readFixture()

  process.env.TRELLIS_APP_API_URL = new URL("/trellis/apps/api/v1/", rails).href
  process.env.TRELLIS_APP_API_SECRET = deploymentSecret
  process.env.TRELLIS_APP_AUTH_MODE = "authenticated"
  process.env.TRELLIS_APP_COOKIE_SIGNING_KEY = randomBytes(32).toString("hex")
  process.env.TRELLIS_APP_COOKIE_NAME_PREFIX = "local-agent-demo"

  const staticFiles = new Map(assets)

  const api = new Map([
    ["GET /api/health", probeRails],
    ["POST /api/submit", input => submitAgentExecution(field(input, "conversationId"), {
      text: prepareText(field(input, "text"), input),
      idempotencyKey: field(input, "idempotencyKey"),
      attachmentIds: input.attachmentIds,
      tier: input.tier
    })],
    ["POST /api/resubmit", input => resubmitAgentExecution(
      field(input, "conversationId"), field(input, "executionId"), {
        ...selection(input),
        mode: field(input, "mode"),
        idempotencyKey: field(input, "idempotencyKey"),
        ...(input.mode === "edit" && { text: prepareText(field(input, "text"), input) })
      }
    )],
    ["PUT /api/attachment", input => uploadAgentAttachment(field(input, "conversationId"), {
      attachmentId: field(input, "attachmentId"), filename: field(input, "filename"),
      contentType: field(input, "contentType"), bytes: input.bytes
    })],
    ["GET /api/execution", input => getAgentExecution(
      field(input, "conversationId"), field(input, "executionId"), selection(input)
    )],
    ["POST /api/stream-grant", async input => {
      const grant = await createAgentExecutionStreamGrant(
        field(input, "conversationId"), field(input, "executionId"), selection(input)
      )
      if (new URL(grant.url).origin !== streamOrigin) {
        throw new DemoError(502, "unexpected_stream_origin", "The agent stream did not use the configured local Orchestrator origin.")
      }
      return grant
    }],
    ["GET /api/artifact", input => downloadAgentArtifact(
      field(input, "conversationId"), field(input, "artifactId"), selection(input)
    )],
    ["GET /api/history", async input => {
      const history = await getAgentConversationHistory(field(input, "conversationId"), {
        historyId: input.historyId,
        before: input.before,
        limit: pageSize(input.limit)
      })
      return presentHistory(history)
    }],
    ["GET /api/input", input => listAgentInputRequests(
      field(input, "conversationId"), field(input, "executionId"), selection(input)
    )],
    ["POST /api/respond", input => respondToAgentInputRequest(
      field(input, "conversationId"),
      field(input, "executionId"),
      field(input, "requestId"),
      object(input.response),
      selection(input)
    )],
    ["POST /api/cancel", input => cancelAgentExecution(
      field(input, "conversationId"), field(input, "executionId"), selection(input)
    )],
    ["POST /api/close", input => closeAgentConversation(field(input, "conversationId"), selection(input))]
  ])

  function asOperator(callback) {
    // The synthetic fixture issues an operator token. The SDK reads it through its normal session path.
    const cookie = signedCookieHeader({
      name: SESSION_COOKIE,
      value: {
        accessToken: operatorBearer,
        expiresAt: Math.floor(Date.now() / 1000) + SESSION_SECONDS,
        user: { name: "Demo operator", emailHashes: [], subjectType: "hq_user" }
      },
      maxAgeSeconds: SESSION_SECONDS
    }).split(";")[0]
    const request = new Request(origin, { headers: { cookie } })
    return runWithRequest({ request }, callback)
  }

  async function probeRails() {
    try {
      await getAgentConversationHistory("local-agent-demo-health")
    } catch (error) {
      if (!(error instanceof TrellisAppApiError) || error.status !== 404 ||
          error.body?.error !== "conversation_not_found") throw error
    }
    return { ok: true, mode: "synthetic", mcp_enabled: mcpEnabled }
  }

  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Content-Security-Policy",
      `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' ${streamOrigin}; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`)

    try {
      if (!allowedHosts.has(req.headers.host) ||
          (req.headers.origin && !allowedOrigins.has(req.headers.origin))) {
        throw new DemoError(403, "invalid_origin", "Open this demo through its local address.")
      }
      if (!req.url?.startsWith("/") || req.url.startsWith("//") || req.url.includes("\\")) {
        throw new DemoError(400, "invalid_request", "Use a local request path.")
      }
      const url = new URL(req.url, origin)
      if (req.method === "GET" && url.pathname === "/favicon.ico") {
        res.writeHead(204).end()
        return
      }
      const asset = req.method === "GET" && staticFiles.get(url.pathname)
      if (asset) {
        const [file, type] = asset
        const content = await readFile(new URL(file, entrypoint))
        res.writeHead(200, { "Content-Type": type })
        res.end(content)
        return
      }
      const call = api.get(`${req.method} ${url.pathname}`)
      if (!call) throw new DemoError(404, "not_found", "This page or route does not exist.")
      const input = req.method === "POST" ? await readBody(req) : Object.fromEntries(url.searchParams)
      if (req.method === "PUT" && url.pathname === "/api/attachment") {
        if (req.headers["content-type"] !== "application/octet-stream") {
          throw new DemoError(415, "invalid_content_type", "Use application/octet-stream.")
        }
        input.bytes = await readBodyBytes(req, MAX_ATTACHMENT_BYTES)
      }
      const result = await asOperator(() => call(input))
      if (url.pathname === "/api/cancel" || url.pathname === "/api/close") {
        res.writeHead(204).end()
        return
      }
      if (result instanceof Response) {
        res.writeHead(result.status, Object.fromEntries(result.headers))
        if (result.body) await pipeline(Readable.fromWeb(result.body), res)
        else res.end()
        return
      }
      if (result === undefined) {
        throw new DemoError(502, "missing_agent_data", "Rails returned an empty agent response.")
      }
      json(res, 200, result)
    } catch (error) {
      if (res.headersSent) res.destroy()
      else if (!res.destroyed) writeError(res, error)
    }
  })

  server.listen(port, "127.0.0.1", () => console.log(`${name} ready at ${origin}`))
}
