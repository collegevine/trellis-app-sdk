import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SESSION_COOKIE, type SessionCookie } from "./auth/cookies.js"
import { signedCookieHeader } from "./cookies.js"
import { runWithRequest } from "./context.js"
import { Logger } from "./logging.js"
import { logRequestEnd, logRequestStart } from "./request-log.js"

describe("request logging", () => {
  let logged: unknown[][]

  beforeEach(() => {
    process.env.TRELLIS_APP_AUTH_MODE = "authenticated"
    logged = []
    vi.spyOn(Logger, "info").mockImplementation((...args: unknown[]) => {
      logged.push(args)
    })
  })

  afterEach(() => {
    delete process.env.TRELLIS_APP_AUTH_MODE
    vi.restoreAllMocks()
  })

  const leia: SessionCookie["user"] = {
    name: "Leia Organa",
    emailHashes: ["a1b2c3", "d4e5f6"],
    subjectType: "school_user"
  }

  function signedInCookie(user: SessionCookie["user"]): string {
    const session: SessionCookie = {
      accessToken: "tau_secret",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      signedInAt: Date.now(),
      user
    }
    return signedCookieHeader({ name: SESSION_COOKIE, value: session, maxAgeSeconds: 3600 }).split(";")[0]!
  }

  it("logs path, query, client ip, and the signed-in user's identity on start", () => {
    const request = new Request(
      "https://x-wing.dagobah.apps.collegevine.ai/dashboard?tab=orders&page=2",
      {
        headers: {
          cookie: signedInCookie(leia),
          "x-forwarded-client-ip": "203.0.113.7"
        }
      }
    )

    runWithRequest({ request }, () => logRequestStart(request))

    expect(logged[0]).toEqual([
      "request start",
      {
        path: "/dashboard",
        query: "tab=orders&page=2",
        clientIp: "203.0.113.7",
        user: {
          type: "school_user",
          name: "Leia Organa",
          emailHashes: ["a1b2c3", "d4e5f6"]
        }
      }
    ])
  })

  it("omits query, client ip, and user fields when the request carries none", () => {
    const request = new Request("https://x-wing.dagobah.apps.collegevine.ai/")

    runWithRequest({ request }, () => logRequestStart(request))

    expect(logged[0]).toEqual(["request start", { path: "/" }])
  })

  it("logs path, status, and the elapsed duration on end", () => {
    const request = new Request("https://x-wing.dagobah.apps.collegevine.ai/checkout")

    logRequestEnd({ request, status: 201, durationMs: 42 })

    expect(logged[0]).toEqual([
      "request end",
      { path: "/checkout", status: 201, durationMs: 42 }
    ])
  })
})
