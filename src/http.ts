import {
  AUTH_MODE_AUTHENTICATED,
  ENV_TRELLIS_APP_API_URL,
  ENV_TRELLIS_APP_API_SECRET,
  readAuthMode,
  readEnv
} from "./env.js"
import { readSession } from "./auth/cookies.js"
import { currentRequest } from "./context.js"
import { loggedApiFetch } from "./api-log.js"

/**
 * Thrown by SDK calls on validation failures, non-2xx responses, or unexpected success responses.
 * Inspect `status` and `body` to branch on the specific failure.
 * `body` is the parsed error payload, typically `{ error: "<code>" }`, whose
 * codes are documented per function.
 */
export class TrellisAppApiError extends Error {
  /** HTTP status code associated with the failure. */
  readonly status: number
  /** Parsed response body, typically `{ error: "<code>" }`. */
  readonly body: unknown
  /** Raw `Retry-After` header, when sent by the API. */
  readonly retryAfter?: string

  constructor(message: string, status: number, body: unknown, retryAfter?: string) {
    super(message)
    this.name = "TrellisAppApiError"
    this.status = status
    this.body = body
    this.retryAfter = retryAfter
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  // When set, JSON-encoded into the request body and Content-Type is set.
  body?: unknown
  idempotencyKey?: string
  signal?: AbortSignal
  // Authenticate as the deployment regardless of auth mode, for calls that
  // belong to the app rather than to the signed-in user.
  withDeploymentSecret?: boolean
}

// Calls the Trellis App API at `path`, parses the `{ data: ... }` envelope, and
// returns the unwrapped payload. Throws TrellisAppApiError on any non-2xx
// response or when a 2xx body fails to parse as JSON. The credentials depend on
// the deployment's auth mode:
//
//     - anonymous (default): TRELLIS_APP_API_SECRET from env.
//     - authenticated: per-user access token read from the session cookie
//       on the current request, so the API call is scoped to the signed-
//       in user, plus TRELLIS_APP_API_SECRET in the "X-Deployment-Secret"
//       header. The auth middleware is responsible for ensuring a valid
//       session before user code runs; the SDK throws 401 if the cookie
//       is missing or expired.
//
// `withDeploymentSecret` sends TRELLIS_APP_API_SECRET alone regardless of auth
// mode.
export async function request<T>(
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const { data } = await requestEnvelope<T, unknown>(path, options)
  return data
}

// Like `request`, but returns the whole `{ data, meta }` envelope, for list
// endpoints that carry pagination in `meta`. `meta` is `undefined` when the
// response has none.
export async function requestEnvelope<T, M>(
  path: string,
  options: RequestOptions = {}
): Promise<{ data: T; meta: M }> {
  return parseEnvelope<T, M>(await sendRequest(path, options))
}

export async function requestNoContent(
  path: string,
  options: RequestOptions
): Promise<void> {
  const response = await sendRequest(path, options)
  await requireSuccess(response)
  if (response.status !== 204) {
    await response.body?.cancel()
    throw new TrellisAppApiError(
      `Trellis App API returned ${response.status} where 204 was expected`,
      response.status,
      null
    )
  }
}

export async function requestAttachment(path: string, signal?: AbortSignal): Promise<Response> {
  const response = await sendRequest(path, { signal }, "application/octet-stream", "identity")
  await requireSuccess(response)
  return response
}

function sendRequest(
  path: string,
  options: RequestOptions,
  accept = "application/json",
  acceptEncoding?: "identity"
): Promise<Response> {
  const baseUrl = readEnv(ENV_TRELLIS_APP_API_URL)

  const headers: Record<string, string> = {
    ...authHeaders(options.withDeploymentSecret),
    Accept: accept
  }
  if (acceptEncoding !== undefined) headers["Accept-Encoding"] = acceptEncoding
  if (options.body !== undefined) headers["Content-Type"] = "application/json"
  if (options.idempotencyKey !== undefined) headers["Idempotency-Key"] = options.idempotencyKey

  return loggedApiFetch(joinUrl(baseUrl, path), {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    ...(options.signal && { signal: options.signal })
  })
}

// Throws the 401 the API would return, without calling it, for operations
// that accept only a signed-in user's token (`AppSession`). Sending the
// deployment secret of an anonymous deployment to them can only fail, so the
// secret is never sent.
export function requireAuthenticatedMode(operation: string): void {
  if (readAuthMode() === AUTH_MODE_AUTHENTICATED) return
  const message = `${operation} requires an authenticated Trellis App session`
  throw new TrellisAppApiError(message, 401, { error: "unauthorized", message })
}

// Session cookies also reach sibling app origins. Require proof of the
// exact app origin when a browser action uses one to authorize an agent write.
export function isSameOriginAction({ url, headers, method }: Request): boolean {
  const site = headers.get("Sec-Fetch-Site")
  const origin = headers.get("Origin")
  return ["POST", "PUT", "PATCH", "DELETE"].includes(method) &&
    (site === null || site === "same-origin") &&
    (origin === null ? site === "same-origin" : origin === new URL(url).origin)
}

export function requireSameOriginRequest(): void {
  if (!isSameOriginAction(currentRequest())) {
    throw new TrellisAppApiError("Agent actions require a same-origin request", 403, {
      error: "invalid_request_origin"
    })
  }
}

// Drops keys whose value is `undefined`, so optional fields the caller left
// out are not sent. `null` is kept: it is a meaningful value (e.g. "clear").
export function withoutUndefined(
  fields: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  )
}

// `?key=value&...` for the defined entries of `params`, or "" when none are.
export function queryString(
  params: Record<string, string | number | undefined>
): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.append(key, String(value))
  }
  const encoded = search.toString()
  return encoded ? `?${encoded}` : ""
}

// Calls the Trellis App API at `path` with a raw file body (not JSON), used
// for file uploads and exports. Same auth, envelope unwrapping, and error
// handling as `request`; the caller supplies the Content-Type.
export async function requestRaw<T>(
  path: string,
  body: Uint8Array | string,
  contentType: string,
  method: "POST" | "PUT" = "POST"
): Promise<T> {
  const baseUrl = readEnv(ENV_TRELLIS_APP_API_URL)

  const response = await loggedApiFetch(joinUrl(baseUrl, path), {
    method,
    headers: {
      ...authHeaders(),
      Accept: "application/json",
      "Content-Type": contentType
    },
    // Node's fetch types permit a wider Uint8Array than DOM BodyInit.
    body: body as RequestInit["body"]
  })
  return unwrapResponse<T>(response)
}

async function unwrapResponse<T>(response: Response): Promise<T> {
  const { data } = await parseEnvelope<T, unknown>(response)
  return data
}

async function parseEnvelope<T, M>(
  response: Response
): Promise<{ data: T; meta: M }> {
  await requireSuccess(response)
  const text = await response.text()
  const body = parseJsonBody(text, response.status, { strict: true })
  const { data, meta } = body as { data: T; meta: M }
  return { data, meta }
}

async function requireSuccess(response: Response): Promise<void> {
  if (response.ok) return
  const text = await response.text()
  throw new TrellisAppApiError(
    `Trellis App API request failed (${response.status})`,
    response.status,
    parseJsonBody(text, response.status, { strict: false }),
    response.headers.get("Retry-After") ?? undefined
  )
}

function authHeaders(withDeploymentSecret = false): Record<string, string> {
  if (withDeploymentSecret || readAuthMode() !== AUTH_MODE_AUTHENTICATED) {
    return { Authorization: `Bearer ${readEnv(ENV_TRELLIS_APP_API_SECRET)}` }
  }

  // In authenticated mode, the user token identifies the user, but it must be
  // transmitted only together with the app secret, because the token can be
  // freely extracted by the user from their cookie, and we don't want them to
  // be able to call the API without going through the app.
  return {
    Authorization: `Bearer ${readUserAccessToken()}`,
    "X-Deployment-Secret": readEnv(ENV_TRELLIS_APP_API_SECRET)
  }
}

// Read the session cookie off the current request, which the Lambda
// adapter has parked in AsyncLocalStorage. The auth middleware is
// expected to redirect unauthenticated requests before they ever reach
// user code that calls this; the 401 here is a guard against misuse.
function readUserAccessToken(): string {
  const session = readSession(currentRequest())
  if (!session) {
    throw new TrellisAppApiError(
      "No active Trellis user session. The middleware should redirect unauthenticated requests to login.",
      401,
      null
    )
  }
  return session.accessToken
}

function joinUrl(baseUrl: string, path: string): string {
  // Rooted paths use the general API on the same Rails origin and mount.
  // Append the path so even a leading // cannot replace the configured host.
  if (path.startsWith("/")) {
    const { origin, pathname } = new URL(baseUrl)
    const mount = pathname.match(/^(.*)\/trellis\/apps\/api\/v1\/*$/)?.[1] ?? ""
    return origin + mount + path
  }
  return `${baseUrl.replace(/\/+$/, "")}/${path}`
}

function parseJsonBody(
  text: string,
  status: number,
  { strict }: { strict: boolean }
): unknown {
  try {
    return JSON.parse(text)
  } catch {
    if (strict) {
      throw new TrellisAppApiError(
        `Trellis App API returned a non-JSON ${status} response`,
        status,
        text
      )
    }
    return text || null
  }
}
