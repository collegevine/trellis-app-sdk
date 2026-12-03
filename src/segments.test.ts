import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createSegmentFromEmails,
  TrellisAppApiError,
  type CreateSegmentFromEmailsInput
} from "../src/index.js"
import { SESSION_COOKIE, type SessionCookie } from "./auth/cookies.js"
import { runWithRequest } from "./context.js"
import { signedCookieHeader } from "./cookies.js"

const BASE_URL = "https://api.example.com/trellis/apps/api/v1/"
const SECRET = "tas_speak-friend-and-enter"
const ACCESS_TOKEN = "tau_signed-in-operator"
const EMAILS = ["paul@arrakis.example", "chani@arrakis.example"]

const fetchMock = vi.fn()

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock)
  process.env.TRELLIS_APP_API_URL = BASE_URL
  process.env.TRELLIS_APP_API_SECRET = SECRET
  process.env.TRELLIS_APP_AUTH_MODE = "authenticated"
  fetchMock.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.TRELLIS_APP_API_URL
  delete process.env.TRELLIS_APP_API_SECRET
  delete process.env.TRELLIS_APP_AUTH_MODE
})

describe("createSegmentFromEmails", () => {
  it("POSTs the name and emails with the user token and deployment secret, and returns the segment", async () => {
    const segment = createdSegment()
    fetchMock.mockResolvedValue(jsonResponse(201, { data: segment }))

    const result = await withSession(() =>
      createSegmentFromEmails({ name: "Deposit outreach", emails: EMAILS })
    )

    expect(result).toEqual(segment)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`${BASE_URL}segments/from-emails`)
    expect(init.method).toBe("POST")
    expect(init.headers.Authorization).toBe(`Bearer ${ACCESS_TOKEN}`)
    expect(init.headers["X-Deployment-Secret"]).toBe(SECRET)
    expect(init.headers["Content-Type"]).toBe("application/json")
    expect(JSON.parse(init.body as string)).toEqual({
      name: "Deposit outreach",
      emails: EMAILS
    })
  })

  it("sends only the name and emails, not other keys the input happens to carry", async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { data: createdSegment() }))
    const input = {
      name: "Deposit outreach",
      emails: EMAILS,
      filter: { id: "all" }
    } as CreateSegmentFromEmailsInput

    await withSession(() => createSegmentFromEmails(input))

    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string)).toEqual({
      name: "Deposit outreach",
      emails: EMAILS
    })
  })

  it("rejects an anonymous deployment without sending its deployment secret", async () => {
    process.env.TRELLIS_APP_AUTH_MODE = "anonymous"

    const error = await captureError(() =>
      withSession(() => createSegmentFromEmails({ name: "n", emails: EMAILS }))
    )

    expect(error).toBeInstanceOf(TrellisAppApiError)
    expect(error).toMatchObject({ status: 401, body: { error: "unauthorized" } })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("throws 401 without calling the API when there is no session cookie", async () => {
    const error = await captureError(() =>
      runWithRequest({ request: new Request("https://app.example.com/") }, () =>
        createSegmentFromEmails({ name: "n", emails: EMAILS })
      )
    )

    expect(error).toBeInstanceOf(TrellisAppApiError)
    expect((error as TrellisAppApiError).status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    [409, { error: "conflict", message: "A segment with this name already exists" }],
    [
      422,
      {
        error: "unprocessable_entity",
        message: "Some entries are not email addresses. Nothing was saved.",
        details: { invalid_emails: { count: 1, examples: ["nope"] } }
      }
    ],
    [403, { error: "insufficient_platform_role", message: "This needs the user role at this school" }]
  ])("surfaces a %i as TrellisAppApiError with the parsed body", async (status, body) => {
    fetchMock.mockResolvedValue(jsonResponse(status, body))

    const error = await captureError(() =>
      withSession(() => createSegmentFromEmails({ name: "Deposit outreach", emails: EMAILS }))
    )

    expect(error).toBeInstanceOf(TrellisAppApiError)
    expect(error).toMatchObject({ status, body })
  })
})

function createdSegment(): Record<string, unknown> {
  return {
    uid: "seg_deposit_outreach",
    name: "Deposit outreach",
    created_at: "2026-12-03T16:00:00Z",
    constituent_count: 2
  }
}

function withSession<T>(fn: () => T): T {
  const session: SessionCookie = {
    accessToken: ACCESS_TOKEN,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    user: { name: "Test operator", emailHashes: [], subjectType: "school_user" }
  }
  const request = new Request("https://app.example.com/", {
    headers: {
      cookie: signedCookieHeader({
        name: SESSION_COOKIE,
        value: session,
        maxAgeSeconds: 600
      }).split(";")[0]!
    }
  })
  return runWithRequest({ request }, fn)
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  })
}

async function captureError(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn()
  } catch (err) {
    return err
  }
  throw new Error("Expected function to throw, but it did not")
}
