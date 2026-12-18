import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { queryTinybirdPipe, TrellisAppApiError } from "./index.js"
import { loggedApiFetch } from "./api-log.js"
import { Logger } from "./logging.js"
import { withAuth } from "./auth/rrv7-middleware.js"
import { CALLBACK_PATH, STATE_COOKIE, type StateCookie } from "./auth/cookies.js"
import { signedCookieHeader } from "./cookies.js"

const BASE_URL = "https://api.example.com/trellis/api/v1/"
const SECRET = "tas_speak-friend-and-enter"
const PIPE = "agents__count"

const fetchMock = vi.fn()

describe("API call logging", () => {
  let logged: unknown[][]

  beforeEach(() => {
    logged = []
    vi.spyOn(Logger, "debug").mockImplementation((...args: unknown[]) => {
      logged.push(args)
    })
    vi.stubGlobal("fetch", fetchMock)
    vi.stubEnv("TRELLIS_API_URL", BASE_URL)
    vi.stubEnv("TRELLIS_APP_API_SECRET", SECRET)
    fetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it("logs the endpoint, method, query string, and status of a call", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { data: { data: [], meta: [], rows: 0 } })
    )

    await queryTinybirdPipe(PIPE, { realm: "middle-earth" })

    expect(logged).toEqual([
      [
        "API call",
        {
          path: "/trellis/api/v1/apps-runtime/tinybird/agents__count",
          method: "GET",
          query: "realm=middle-earth",
          status: 200,
          durationMs: expect.any(Number)
        }
      ]
    ])
  })

  it("logs the status of a call the API refused, which the SDK throws on", async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, { error: "school_not_provisioned" }))

    await expect(queryTinybirdPipe(PIPE)).rejects.toBeInstanceOf(TrellisAppApiError)

    expect(logged[0]).toEqual([
      "API call",
      {
        path: "/trellis/api/v1/apps-runtime/tinybird/agents__count",
        method: "GET",
        status: 409,
        durationMs: expect.any(Number)
      }
    ])
  })

  it("logs why a call never reached the API, truncating a long failure", async () => {
    const detail = "socket hang up ".repeat(100)
    fetchMock.mockRejectedValue(new Error(detail))

    await expect(queryTinybirdPipe(PIPE)).rejects.toThrow(detail)

    const fields = logged[0]![1] as Record<string, unknown>
    expect(fields.status).toBeUndefined()
    expect(fields.error).toBe(`${detail.slice(0, 500)}…`)
  })

  it.each([
    "orchestrator_agents/private-agent/sessions",
    "orchestrator_agents/private-agent/sessions?after=private-session",
    "orchestrator_agents/private-agent/sessions/private-session/executions/private-execution",
    "orchestrator_agents/private-agent/sessions/private-session/attachments/private-file?filename=private-name"
  ])("keeps session identifiers out of success and failure logs (%#)", async (path) => {
    const url = `https://api.example.com/trellis/api/v1/${path}`
    fetchMock.mockResolvedValueOnce(jsonResponse(200, {})).mockRejectedValueOnce(new Error(url))
    await loggedApiFetch(url, {})
    await expect(loggedApiFetch(url, {})).rejects.toThrow()
    expect(logged).toHaveLength(2)
    expect(JSON.stringify(logged)).not.toContain("private-")
  })

  it("logs the OAuth token exchange the auth middleware makes", async () => {
    vi.stubEnv("TRELLIS_APP_AUTH_MODE", "authenticated")
    vi.stubEnv("TRELLIS_APP_AUTHORIZE_URL", "https://collegevine.com/oauth/authorize")
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        data: {
          access_token: "tau_kessel-run",
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          user: { name: "Han Solo", email_hashes: [], subject_type: "constituent" }
        }
      })
    )
    const state: StateCookie = {
      state: "round-trip-state",
      codeVerifier: "verifier-secret",
      next: "/dashboard",
      expiresAt: Math.floor(Date.now() / 1000) + 600
    }

    await withAuth(async () => new Response("unreached"))(
      new Request(
        `https://falcon.tatooine.apps.collegevine.ai${CALLBACK_PATH}?code=one-time-code&state=round-trip-state`,
        {
          headers: {
            cookie: signedCookieHeader({
              name: STATE_COOKIE,
              value: state,
              maxAgeSeconds: 600
            }).split(";")[0]!
          }
        }
      )
    )

    expect(logged[0]).toEqual([
      "API call",
      {
        path: "/trellis/api/v1/apps-runtime/oauth/token",
        method: "POST",
        status: 200,
        durationMs: expect.any(Number)
      }
    ])
  })
})

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  })
}
