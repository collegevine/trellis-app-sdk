// Mock Trellis App API for app tests. Mocks `fetch` and returns fake HTTP
// responses. This way, the app's calls run through the real SDK functions.

import { createHash } from "node:crypto"
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  type SessionCookie,
  type SubjectType
} from "./auth/cookies.js"
import { forgetAppConfig } from "./config.js"
import { runWithRequest } from "./context.js"
import { signedCookieHeader } from "./cookies.js"
import {
  AUTH_MODE_ANONYMOUS,
  AUTH_MODE_AUTHENTICATED,
  ENV_AUTH_MODE,
  ENV_AUTHORIZE_URL,
  ENV_COOKIE_NAME_PREFIX,
  ENV_COOKIE_SIGNING_KEY,
  ENV_TRELLIS_API_URL,
  ENV_TRELLIS_APP_API_SECRET,
  type AuthMode
} from "./env.js"
import { setBrowserSession } from "./testing/app-server.js"
import { setEnv } from "./testing/env.js"
import type { FakeOperation, OperationSpec } from "./testing/http.js"
import {
  findOperation,
  OPERATIONS,
  type FakeOperationName,
  type FakeOperations
} from "./testing/operations.js"

export type { FakeOperation } from "./testing/http.js"
export type { FakeOperationName, FakeOperations } from "./testing/operations.js"
export { startAppServer, type AppServer } from "./testing/app-server.js"
export { launchBrowser } from "./testing/browser.js"
export { startTestDatabase, type TestDatabase } from "./testing/test-database.js"

// The `.invalid` TLD is explicitly defined as nonexistent in RFC 6761. We
// define the URL this way so that, even if it does somehow come to the real
// Node `fetch`, it won't actually resolve and make a call.
const FAKE_API_URL = "https://trellis-api.invalid/trellis/api/v1/"
const FAKE_API_PATH = new URL(FAKE_API_URL).pathname
const FAKE_AUTHORIZE_URL = "https://trellis-api.invalid/trellis/apps/oauth/authorize"
const FAKE_APP_URL = "https://app.test/"
const FAKE_DEPLOYMENT_SECRET = "tas_fake-deployment-secret"
const FAKE_ACCESS_TOKEN = "tau_fake-access-token"
const FAKE_COOKIE_SIGNING_KEY = "fa4e".repeat(16)
const FAKE_COOKIE_NAME_PREFIX = "fake-app"

// The failures that any SDK function can get, so the functions' own specs
// leave them out.
const COMMON_ERRORS: Record<CommonErrorCode, number> = { unauthorized: 401, internal_error: 500 }

// The status with which the relay refuses a request body over limit.
const BODY_TOO_LARGE_HTTP_STATUS = 413

// The platform hashes emails into SHA-256 digests in lowercase hex.
const EMAIL_HASH_FORMAT = /^[0-9a-f]{64}$/

// The relay in front of the Trellis API is a stock nginx, which sometimes
// returns built-in error pages.
const GATEWAY_REASONS: Record<GatewayStatus, string> = {
  413: "Request Entity Too Large",
  502: "Bad Gateway",
  503: "Service Temporarily Unavailable",
  504: "Gateway Time-out"
}

/** A user to sign in as with {@link FakeTrellisApi.runAs}. */
export interface FakeUser {
  /** Which kind of subject is signed in. */
  subjectType: SubjectType

  /** The display name. Defaults to `null`, as when the platform does not know it. */
  name?: string | null

  /**
   * The user's email addresses. `getTrellisUser()` returns their hashes in
   * `emailHashes`, computed the way the platform computes them.
   */
  emails?: string[]

  /**
   * Hashes of more of the user's email addresses, for an app that recognizes
   * particular people by the hashes of their addresses, so that the test
   * doesn't need the addresses themselves. `getTrellisUser()` returns them in
   * `emailHashes` after the hashes of `emails`. Each one has to be a SHA-256
   * digest in lowercase hex, the way the platform hashes emails.
   */
  emailHashes?: string[]

  /**
   * Time when the user signed in. When not specified, defaults to the time
   * `runAs` is called. A session lasts 14 days (like a real one), so if this
   * parameter is more than 14 days in the past, `getTrellisUser()` will return
   * `null`, like the session expired.
   */
  signedInAt?: Date
}

/** A failed response, made by {@link failure}. */
export interface FakeFailure<Code extends string> {
  readonly code: Code
  readonly status?: number
  readonly message: string
  readonly details?: unknown
}

/**
 * The codes of the failures common to all SDK functions: `unauthorized` (401)
 * when the signed-in user's token or the app's credentials are invalid or
 * expired, and `internal_error` (500) when the platform fails unexpectedly.
 */
export type CommonErrorCode = "unauthorized" | "internal_error"

/** The statuses of a {@link gatewayFailure}. */
export type GatewayStatus = 413 | 502 | 503 | 504

/** A response from the proxy in front of the Trellis API, made by {@link gatewayFailure}. */
export interface FakeGatewayFailure {
  readonly status: GatewayStatus
}

/** A result of calling the SDK function `Name`: its return value, or a
 * {@link failure} or {@link gatewayFailure} for it to throw.
 */
export type FakeOutcome<Name extends FakeOperationName> =
  | FakeOperations[Name]["result"]
  | FakeFailure<FakeOperations[Name]["code"] | CommonErrorCode>
  | FakeGatewayFailure

/**
 * Ways to mock an operation: either provide a constant result or provide a
 * function from parameters to result, where result can be a promise.
 */
export type FakeResponse<Name extends FakeOperationName> =
  | FakeOutcome<Name>
  | ((call: FakeOperations[Name]["call"]) => FakeOutcome<Name> | Promise<FakeOutcome<Name>>)

/** A fake Trellis App API, installed by {@link fakeTrellisApi}. */
export interface FakeTrellisApi {
  /**
   * Mock result of calling the SDK function `name` from now on. Calling
   * `respond` again for the same SDK function replaces the previous one.
   *
   * @example
   * ```ts
   * trellis.respond("runLlmInference", { text: "Frodo carries the Ring." })
   * trellis.respond("querySlate", failure("slate_timeout"))
   *
   * let attempts = 0
   * trellis.respond("runLlmInference", () =>
   *   ++attempts === 1 ? failure("llm_rate_limited") : { text: "Sam follows." }
   * )
   * ```
   */
  respond<Name extends FakeOperationName>(name: Name, response: FakeResponse<Name>): void

  /**
   * Log of the calls that the app made to the SDK function `name` so far,
   * oldest first, each recorded as an object defined in {@link FakeOperations}.
   * Only calls that actually went out on the wire will be present here. Some
   * SDK functions validate parameters and decide not to call the API in some
   * cases - in those cases the call will not be recorded.
   *
   * @example
   * ```ts
   * expect(trellis.calls("queryOntology")).toEqual([
   *   { dataSchema: "ontology_v2", sql: "SELECT name FROM core_person" }
   * ])
   * ```
   */
  calls<Name extends FakeOperationName>(name: Name): FakeOperations[Name]["call"][]

  /**
   * Runs `fn` with `user` signed in to an authenticated deployment. Inside the
   * call, `getTrellisUser()` will return `user`, SDK calls go to the API
   * authenticated as `user`, and every browser that opens the app served by
   * {@link startAppServer} is signed in as `user`.
   *
   * It sets `TRELLIS_APP_AUTH_MODE` to `authenticated` until `fn` returns, or
   * until the promise it returns settles, so don't run code as different users
   * at the same time. A browser's requests after that are no longer signed in,
   * so do everything that needs `user` inside `fn`.
   *
   * @example
   * ```ts
   * const data = await trellis.runAs(
   *   { subjectType: "constituent", name: "Hermione Granger", emails: ["hermione@hogwarts.example"] },
   *   () => loader({ request: new Request("https://app.test/"), params: {}, context: {} })
   * )
   * ```
   */
  runAs<T>(user: FakeUser, fn: () => T): T

  /**
   * Run `fn` in an anonymous deployment. Inside the call, `getTrellisUser()`
   * will return `null`, and SDK functions that need a signed-in user will throw
   * 403 `forbidden` without calling the API.
   *
   * It sets `TRELLIS_APP_AUTH_MODE` to `anonymous` until `fn` returns, or until
   * the promise it returns settles.
   */
  runAnonymously<T>(fn: () => T): T

  /**
   * Restore everything that was mocked - e.g. the global `fetch` function, the
   * env vars. Repeated calls are no-op.
   */
  uninstall(): void
}

/** Options for {@link failure}. These options go with failure code (such as
 * "forbidden" or "not_found") and may clarify it. Not all codes need
 * clarification, which is why all fields are optional. */
export interface FailureOptions {
  /** HTTP status - for a code that may come with multiple statuses. */
  status?: number
  /** `body.message`. Defaults to the code. */
  message?: string
  /** `body.details`, such as `{ code: "SUBJECT_NOT_FOUND" }`. */
  details?: unknown
}

class Failure<Code extends string> implements FakeFailure<Code> {
  constructor(
    readonly code: Code,
    readonly status: number | undefined,
    readonly message: string,
    readonly details: unknown
  ) {}
}

class GatewayFailure implements FakeGatewayFailure {
  constructor(readonly status: GatewayStatus) {}
}

type Handler = (call: unknown) => unknown

interface RecordedCall {
  name: FakeOperationName
  call: unknown
}

let installed: FakeTrellisApi | undefined

/**
 * Install a fake Trellis App API for an app's tests, and return it. For test
 * code only.
 *
 * The fake answers the HTTP requests that the SDK functions make, so the app's
 * calls run through the real SDK code. It replaces the global `fetch`, and
 * passes requests for non-API URLs on to the real one. It sets the env vars for
 * the SDK: `TRELLIS_API_URL`, `TRELLIS_APP_API_SECRET`,
 * `TRELLIS_APP_AUTHORIZE_URL`, and `TRELLIS_APP_AUTH_MODE` (`anonymous`), plus
 * `TRELLIS_APP_COOKIE_SIGNING_KEY` and `TRELLIS_APP_COOKIE_NAME_PREFIX` when
 * they're unset.
 *
 * {@link FakeTrellisApi.uninstall} restores everything. Only one fake can be
 * installed at a time, so install one before each test and uninstall it after.
 * Repeated calls to `install` without uninstalling first will throw.
 *
 * SDK functions may be mocked with {@link FakeTrellisApi.respond}. A call with
 * no mocked response throws an error. Code calling `getTrellisUser` or authed
 * SDK functions in {@link FakeTrellisApi.runAs} or
 * {@link FakeTrellisApi.runAnonymously}. Without `runAs` or `runAnonymously`,
 * the app runs as an anonymous deployment outside request context, so
 * `getTrellisUser` will throw.
 *
 * Only the Trellis App API is faked. `client/uploadFile` is not. For a mock
 * database, use {@link startTestDatabase}.
 *
 * @example
 * ```ts
 * import { afterEach, beforeEach, expect, it } from "vitest"
 * import { failure, fakeTrellisApi, type FakeTrellisApi } from "@collegevine/trellis-app-sdk/testing"
 * import { loader } from "./students"
 *
 * let trellis: FakeTrellisApi
 * beforeEach(() => {
 *   trellis = fakeTrellisApi()
 * })
 * afterEach(() => trellis.uninstall())
 *
 * const args = { request: new Request("https://app.test/students"), params: {}, context: {} }
 *
 * it("lists the students the ontology returns", async () => {
 *   trellis.respond("queryOntology", {
 *     columns: [{ name: "name", type: "STRING" }],
 *     rows: [["Paul Atreides"]],
 *     truncated: false
 *   })
 *
 *   const data = await trellis.runAs({ subjectType: "school_user" }, () => loader(args))
 *
 *   expect(data.students).toEqual(["Paul Atreides"])
 *   expect(trellis.calls("queryOntology")).toEqual([
 *     { dataSchema: "ontology_v2", sql: "SELECT name FROM core_person" }
 *   ])
 * })
 *
 * it("when the ontology is still being built, says so without crashing", async () => {
 *   trellis.respond("queryOntology", failure("ontology_provisioning"))
 *
 *   const data = await trellis.runAs({ subjectType: "school_user" }, () => loader(args))
 *
 *   expect(data.notice).toBe("Your data is still loading.")
 * })
 * ```
 */
export function fakeTrellisApi(): FakeTrellisApi {
  if (installed) {
    throw new Error("A fake Trellis API is already installed. Uninstall it before installing another.")
  }

  const restoreEnv = setEnv({
    [ENV_TRELLIS_API_URL]: FAKE_API_URL,
    [ENV_TRELLIS_APP_API_SECRET]: FAKE_DEPLOYMENT_SECRET,
    [ENV_AUTHORIZE_URL]: FAKE_AUTHORIZE_URL,
    [ENV_AUTH_MODE]: AUTH_MODE_ANONYMOUS,
    [ENV_COOKIE_SIGNING_KEY]: process.env[ENV_COOKIE_SIGNING_KEY] ?? FAKE_COOKIE_SIGNING_KEY,
    [ENV_COOKIE_NAME_PREFIX]: process.env[ENV_COOKIE_NAME_PREFIX] ?? FAKE_COOKIE_NAME_PREFIX
  })
  const realFetch = globalThis.fetch
  const responses = new Map<FakeOperationName, unknown>()
  const recorded: RecordedCall[] = []

  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.startsWith(FAKE_API_URL)) return realFetch(input, init)
    return answer(new Request(input, init), responses, recorded)
  }
  forgetAppConfig()

  const fake: FakeTrellisApi = {
    respond(name, response) {
      operation(name) // Just for operation name validation side-effect.
      if (response instanceof Failure) statusOf(name, response) // Just for failure status validation side-effect.
      if (response instanceof GatewayFailure) checkGatewayFailure(name, response)

      // Special case: `getAppConfig` caches API return, so subsequent calls
      // will keep returning the same thing if we didn't clear the cache.
      if (name === "getAppConfig") forgetAppConfig()

      responses.set(name, response)
    },

    calls(name) {
      operation(name) // Just for operation name validation side-effect.
      return recorded
        .filter((entry) => entry.name === name)
        .map((entry) => entry.call) as FakeOperations[typeof name]["call"][]
    },

    runAs(user, fn) {
      return runInDeployment(AUTH_MODE_AUTHENTICATED, sessionCookie(user), fn)
    },

    runAnonymously(fn) {
      return runInDeployment(AUTH_MODE_ANONYMOUS, undefined, fn)
    },

    uninstall() {
      if (installed !== fake) return
      globalThis.fetch = realFetch
      restoreEnv()
      forgetAppConfig()
      installed = undefined
    }
  }

  installed = fake
  return fake
}

/**
 * A failed response for {@link FakeTrellisApi.respond}. The SDK function
 * throws it as a `TrellisAppApiError` whose `body` is
 * `{ error: code, message, details }`, and whose `status` is the one the
 * function documents for `code`. `respond` takes only the codes that the
 * function documents, and the {@link CommonErrorCode}s common to all functions.
 * For a code documented with several statuses, such as `functions_error`, pick
 * one with `status`.
 *
 * @example
 * ```ts
 * trellis.respond("querySlate", failure("slate_timeout"))
 * trellis.respond(
 *   "evaluateFunction",
 *   failure("functions_error", { status: 404, details: { code: "SUBJECT_NOT_FOUND" } })
 * )
 * ```
 */
export function failure<Code extends string>(
  code: Code,
  options: FailureOptions = {}
): FakeFailure<Code> {
  const { status, message = `${code} from the fake Trellis API`, details } = options
  return new Failure(code, status, message, details)
}

/**
 * A response for {@link FakeTrellisApi.respond} that the proxy in front of the
 * Trellis API sends when API is unreachable for some reason: 502 or 503 when
 * the platform is down, and 504 when it takes too long to answer. Any SDK
 * function can get those. The functions that send a file, such as
 * `writeExport`, can also get 413 for a file over 25MB.
 *
 * @example
 * ```ts
 * trellis.respond("queryTinybirdPipe", gatewayFailure(504))
 * ```
 */
export function gatewayFailure(status: GatewayStatus): FakeGatewayFailure {
  return new GatewayFailure(status)
}

async function answer(
  request: Request,
  responses: Map<FakeOperationName, unknown>,
  recorded: RecordedCall[]
): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname.slice(FAKE_API_PATH.length)
  const bytes = new Uint8Array(await request.arrayBuffer())

  const found = findOperation(request.method, path, {
    query: Object.fromEntries(url.searchParams),
    body: () => JSON.parse(new TextDecoder().decode(bytes)),
    bytes,
    contentType: request.headers.get("content-type") ?? ""
  })
  if (!found) throw new Error(`The fake Trellis API does not serve ${request.method} ${path}.`)

  const spec = operation(found.name)
  const call = spec.decode(found.request)
  recorded.push({ name: found.name, call })

  const response = responses.get(found.name)
  if (response === undefined) {
    throw new Error(
      `The fake Trellis API has no response for ${found.name}. ` +
        `Give it one with respond("${found.name}", …).`
    )
  }

  const outcome = typeof response === "function" ? await (response as Handler)(call) : response
  if (outcome instanceof Failure) return failureResponse(found.name, outcome)
  if (outcome instanceof GatewayFailure) return gatewayResponse(found.name, outcome)
  return Response.json(spec.encode ? spec.encode(outcome) : { data: outcome })
}

// The session cookie that the SDK sets when `user` signs in.
function sessionCookie(user: FakeUser): string {
  const invalidHash = user.emailHashes?.find((hash) => !EMAIL_HASH_FORMAT.test(hash))
  if (invalidHash !== undefined) {
    throw new Error(
      `Invalid user: emailHashes has "${invalidHash}", but the platform's email hashes are SHA-256 digests in lowercase hex.`
    )
  }

  const signedInAt = (user.signedInAt ?? new Date()).getTime()
  const session: SessionCookie = {
    accessToken: FAKE_ACCESS_TOKEN,
    expiresAt: Math.floor(signedInAt / 1000) + SESSION_MAX_AGE_SECONDS,
    signedInAt,
    user: {
      name: user.name ?? null,
      emailHashes: [...(user.emails ?? []).map(emailHash), ...(user.emailHashes ?? [])],
      subjectType: user.subjectType
    }
  }
  const [cookie] = signedCookieHeader({
    name: SESSION_COOKIE,
    value: session,
    maxAgeSeconds: SESSION_MAX_AGE_SECONDS
  }).split(";")
  return cookie!
}

function operation(name: FakeOperationName): OperationSpec<FakeOperation<unknown, unknown, string>> {
  if (!Object.hasOwn(OPERATIONS, name)) {
    throw new Error(`The fake Trellis API has no SDK function named ${name}.`)
  }
  return OPERATIONS[name]
}

// The HTTP status for a mocked API failure. Validates that the failure matches
// one of the operation's documented failures.
function statusOf(name: FakeOperationName, failed: Failure<string>): number {
  const errors: Record<string, number | readonly number[] | undefined> = {
    ...COMMON_ERRORS,
    ...operation(name).errors
  }
  const documented = errors[failed.code]
  if (documented === undefined) {
    const codes = Object.keys(errors).join(", ") || "none"
    throw new Error(`Invalid failure mock: ${name} does not have a documented error ${failed.code}. Possible errors: ${codes}.`)
  }

  const statuses = [documented].flat()
  if (failed.status === undefined) {
    if (statuses.length === 1) return statuses[0]!
    throw new Error(
      `Ambiguous failure mock: ${name} may respond ${failed.code} with any of ` +
        `${statuses.join(", ")}, so you have to provide a status with failure("${failed.code}", { status }).`
    )
  }
  if (!statuses.includes(failed.status)) {
    throw new Error(
      `Invalid failure mock: ${name} may respond ${failed.code} with any of ` +
        `${statuses.join(", ")}, but here you provided ${failed.status}.`
    )
  }
  return failed.status
}

function failureResponse(name: FakeOperationName, failed: Failure<string>): Response {
  return Response.json(
    {
      error: failed.code,
      message: failed.message,
      ...(failed.details !== undefined && { details: failed.details })
    },
    { status: statusOf(name, failed) }
  )
}

function checkGatewayFailure(name: FakeOperationName, failed: GatewayFailure): void {
  if (failed.status === BODY_TOO_LARGE_HTTP_STATUS && !operation(name).sendsFile) {
    throw new Error(
      `Invalid failure mock: ${name} sends no file, so the proxy never refuses its request as too large (413).`
    )
  }
}

function gatewayResponse(name: FakeOperationName, failed: GatewayFailure): Response {
  checkGatewayFailure(name, failed)
  const { status } = failed
  const title = `${status} ${GATEWAY_REASONS[status]}`
  const page = [
    "<html>",
    `<head><title>${title}</title></head>`,
    "<body>",
    `<center><h1>${title}</h1></center>`,
    "<hr><center>nginx</center>",
    "</body>",
    "</html>",
    ""
  ].join("\r\n")
  return new Response(page, { status, headers: { "Content-Type": "text/html" } })
}

// Sets the deployment's auth mode while `fn` runs, and signs in with `session`,
// if any, both the request that the SDK sees as current inside `fn` and every
// browser that opens the app.
function runInDeployment<T>(mode: AuthMode, session: string | undefined, fn: () => T): T {
  const restoreEnv = setEnv({ [ENV_AUTH_MODE]: mode })
  const restoreBrowserSession = setBrowserSession(session)
  const restore = () => {
    restoreBrowserSession()
    restoreEnv()
  }
  const request = new Request(FAKE_APP_URL, { headers: session ? { cookie: session } : {} })
  let result: T
  try {
    result = runWithRequest({ request }, fn)
  } catch (error) {
    restore()
    throw error
  }
  if (result instanceof Promise) return result.finally(restore) as T
  restore()
  return result
}

// The email digest for `TrellisUser.emailHashes`.
function emailHash(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex")
}
