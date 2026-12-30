// Serves the app under test to a browser. The server runs inside the test
// process, so the fake Trellis API and the test database apply to the requests
// it serves.
//
// Vite builds the app from its source, same as `react-router dev`, and serves
// the app's browser code.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import type { ReadableStream as NodeReadableStream } from "node:stream/web"
import type { ServerBuild } from "react-router"
import type { ViteDevServer } from "vite"
import { appRequestHandler } from "../app-request-handler.js"
import { runWithRequest } from "../context.js"
import type { FetchHandler } from "../lambda.js"

const SERVER_BUILD_ID = "virtual:react-router/server-build"
const REACT_ROUTER_PLUGIN = "react-router"
const SDK_PACKAGE = "@collegevine/trellis-app-sdk"
const HOST = "localhost"
const APP_SOURCE = "app/**/*.{js,jsx,ts,tsx}"
const TEST_FILES = "!app/**/*.{test,spec}.*"

/** The app's server, started by {@link startAppServer}. */
export interface AppServer {
  /** The server's origin, such as `http://localhost:41521`. */
  readonly url: string

  /** Stop the server and close its connections. */
  stop(): Promise<void>
}

/**
 * Start the app's server inside the test process, for tests that drive the app
 * in a browser with Playwright. The web server runs in the same process and
 * worker as the test, so all mocks and fakes work as expected. Use
 * {@link FakeTrellisApi.runAs} to simulate signed-in user.
 *
 * Start one server per test file, before the file's tests, and stop it after
 * them. Start the test database before the server: the server loads the app's
 * server code when it starts, and code that runs when a module loads sees only
 * the environment that exists at that time.
 *
 * A browser test takes about a second, so test most behavior by calling loaders
 * and actions directly, and keep browser tests for what needs a browser: the
 * page running in it, forms, navigation, and what users see after they act.
 *
 * Write at least one integration browser "smoke test" - a test that loads the
 * app and pokes around a little to make sure nothing major is broken, without
 * testing every single feature and edge case.
 *
 * @example
 * ```ts
 * import { chromium, type Browser } from "playwright-core"
 * import { afterAll, afterEach, beforeAll, beforeEach, it } from "vitest"
 * import {
 *   browserExecutablePath,
 *   fakeTrellisApi,
 *   startAppServer,
 *   type AppServer,
 *   type FakeTrellisApi
 * } from "@collegevine/trellis-app-sdk/testing"
 *
 * let app: AppServer
 * let browser: Browser
 * beforeAll(async () => {
 *   app = await startAppServer()
 *   browser = await chromium.launch({ executablePath: browserExecutablePath() })
 * }, 60_000)
 * afterAll(async () => {
 *   await browser?.close()
 *   await app?.stop()
 * })
 *
 * let trellis: FakeTrellisApi
 * beforeEach(() => {
 *   trellis = fakeTrellisApi()
 * })
 * afterEach(() => trellis.uninstall())
 *
 * it("lists the students for a signed-in counselor", { timeout: 30_000 }, async () => {
 *   trellis.respond("queryOntology", {
 *     columns: [{ name: "name", type: "STRING" }],
 *     rows: [["Paul Atreides"]],
 *     truncated: false
 *   })
 *   await trellis.runAs({ subjectType: "school_user" }, async () => {
 *     const page = await browser.newPage()
 *
 *     await page.goto(app.url)
 *
 *     await page.getByRole("listitem").filter({ hasText: "Paul Atreides" }).waitFor()
 *     await page.close()
 *   })
 * })
 * ```
 */
export async function startAppServer(): Promise<AppServer> {
  const vite = await import("vite")
  const server = createServer()
  const devServer = await vite.createServer({
    appType: "custom",
    clearScreen: false,
    logLevel: "warn",
    server: { middlewareMode: true, hmr: { server }, watch: null },
    optimizeDeps: { entries: [APP_SOURCE, TEST_FILES] },
    ssr: { external: [SDK_PACKAGE] },

    // Separate cache dir for every Vitest pool. Test pools (one per file) run
    // in parallel, and parallel servers must not bundle the browser
    // dependencies into the same directory.
    cacheDir: join("node_modules", ".vite", "trellis-app-server", process.env.VITEST_POOL_ID ?? "0")
  })

  try {
    if (!devServer.config.plugins.some((plugin) => plugin.name === REACT_ROUTER_PLUGIN)) {
      throw new Error(
        "startAppServer needs the reactRouter() plugin, and the app's vite.config does not register it " +
          "while Vitest runs. Register it in vite.config.ts unconditionally, " +
          "and put the settings for Vitest in vitest.config.ts."
      )
    }

    await serverBuild(devServer)
  } catch (error) {
    await devServer.close()
    throw error
  }

  const handler = appRequestHandler(() => serverBuild(devServer), "development")
  let url = ""
  server.on("request", (req: IncomingMessage, res: ServerResponse) => {
    devServer.middlewares(req, res, (error?: unknown) => {
      if (error) fail(res, error)
      else void serve(handler, url, req, res)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, HOST, () => {
      server.off("error", reject)
      resolve()
    })
  })
  url = `http://${HOST}:${(server.address() as AddressInfo).port}`

  return {
    url,
    async stop() {
      await devServer.close()
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      )
    }
  }
}

async function serverBuild(devServer: ViteDevServer): Promise<ServerBuild> {
  return (await devServer.ssrLoadModule(SERVER_BUILD_ID)) as ServerBuild
}

// The session cookie. Set and cleared by `FakeTrellisApi.runAs`. The server
// adds it to every request, so each browser is signed in as that user.
let browserSession: string | undefined

// Signs every browser in with `session`, or out with `undefined`. Returns a
// function that puts back the session from before.
export function setBrowserSession(session: string | undefined): () => void {
  const previous = browserSession
  browserSession = session
  return () => {
    browserSession = previous
  }
}

async function serve(
  handler: FetchHandler,
  origin: string,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const aborted = new AbortController()
  res.once("close", () => {
    if (!res.writableFinished) aborted.abort()
  })
  const request = nodeRequestToFetch(req, origin, aborted.signal)
  addBrowserSession(request.headers)

  let response: Response
  try {
    response = await runWithRequest({ request }, () => handler(request))
  } catch (error) {
    fail(res, error)
    return
  }

  await fetchResponseToNode(response, res).catch((error: unknown) => {
    if (!aborted.signal.aborted) fail(res, error)
  })
}

function addBrowserSession(headers: Headers): void {
  if (!browserSession) return
  const existingCookies = headers.get("cookie")
  headers.set("cookie", existingCookies ? `${existingCookies}; ${browserSession}` : browserSession)
}

// An error that neither the app's request handler nor Vite turned into a
// response. Lambda logs such an error and responds with a 500, so this server
// does too.
function fail(res: ServerResponse, error: unknown): void {
  console.error(error)
  if (res.headersSent) {
    res.destroy()
    return
  }
  res.statusCode = 500
  res.end("Internal Server Error")
}

function nodeRequestToFetch(req: IncomingMessage, origin: string, signal: AbortSignal): Request {
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    for (const item of [value ?? []].flat()) headers.append(name, item)
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD"
  return new Request(new URL(req.url ?? "/", origin), {
    method: req.method,
    headers,
    signal,
    ...(hasBody && { body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: "half" })
  })
}

async function fetchResponseToNode(response: Response, res: ServerResponse): Promise<void> {
  res.statusCode = response.status
  for (const [name, value] of response.headers) {
    if (name !== "set-cookie") res.setHeader(name, value)
  }
  const cookies = response.headers.getSetCookie()
  if (cookies.length > 0) res.setHeader("set-cookie", cookies)

  if (!response.body) {
    res.end()
    return
  }
  await pipeline(Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>), res)
}
