// Specification for `createSegmentFromEmails`, the SDK surface for
// `POST /trellis/apps/api/v1/segments/from-emails` (segments_openapi.json,
// operation `createSegmentFromEmails`).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createSegmentFromEmails, TrellisAppApiError } from "./index.js"
import type { CreatedSegment, CreateSegmentFromEmailsInput } from "./index.js"
import {
  SESSION_COOKIE,
  type SessionCookie,
  type SubjectType
} from "./auth/cookies.js"
import { runWithRequest } from "./context.js"
import { signedCookieHeader } from "./cookies.js"

const BASE_URL = "https://api.example.com/trellis/apps/api/v1/"
const SECRET = "tas_speak-friend-and-enter"
const ACCESS_TOKEN = "tau_signed-in-operator"
const MAX_EMAILS = 7500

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
  it("POSTs the name and emails to segments/from-emails and returns the created segment", async () => {
    const segment = createdSegment()
    fetchMock.mockResolvedValue(jsonResponse(201, { data: segment }))

    const result = await withSession("school_user", () =>
      createSegmentFromEmails({
        name: "Deposit outreach",
        emails: ["frodo@shire.example", "sam@shire.example"]
      })
    )

    expect(result).toEqual(segment)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`${BASE_URL}segments/from-emails`)
    expect(init.method).toBe("POST")
    expect(init.headers["Content-Type"]).toBe("application/json")
    expect(JSON.parse(init.body as string)).toEqual({
      name: "Deposit outreach",
      emails: ["frodo@shire.example", "sam@shire.example"]
    })
  })

  it("returns the API's snake_case fields unchanged, with uid usable as a mission's segmentUid", async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { data: createdSegment() }))

    const result: CreatedSegment = await withSession("school_user", () =>
      createSegmentFromEmails({ name: "Deposit outreach", emails: ["frodo@shire.example"] })
    )

    expect(result).toEqual({
      uid: "952852787e75",
      name: "Deposit outreach",
      created_at: "2026-12-03T14:59:05.396Z",
      constituent_count: 2
    })
  })

  it("sends the signed-in user's token together with the deployment secret, never the secret as the bearer", async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { data: createdSegment() }))

    await withSession("school_user", () =>
      createSegmentFromEmails({ name: "Deposit outreach", emails: ["frodo@shire.example"] })
    )

    const { headers } = fetchMock.mock.calls[0]![1]
    expect(headers.Authorization).toBe(`Bearer ${ACCESS_TOKEN}`)
    expect(headers["X-Deployment-Secret"]).toBe(SECRET)
  })

  it("resolves, rather than throws, when some addresses matched no constituent", async () => {
    const segment = createdSegment({ constituent_count: 1 })
    fetchMock.mockResolvedValue(jsonResponse(201, { data: segment }))

    const result = await withSession("school_user", () =>
      createSegmentFromEmails({
        name: "Deposit outreach",
        emails: ["frodo@shire.example", "nobody@mordor.example", "ghost@moria.example"]
      })
    )

    expect(result.constituent_count).toBe(1)
  })

  it("resolves with constituent_count 0 when no address matched anyone", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(201, { data: createdSegment({ constituent_count: 0 }) })
    )

    const result = await withSession("school_user", () =>
      createSegmentFromEmails({ name: "Nobody home", emails: ["nobody@mordor.example"] })
    )

    expect(result.constituent_count).toBe(0)
  })
})

describe("the request body is the caller's input, untouched", () => {
  it("sends addresses verbatim: no trimming, lowercasing or de-duplication (the API normalizes)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { data: createdSegment() }))
    const emails = ["  Frodo@Shire.Example ", "frodo@shire.example", "SAM@SHIRE.EXAMPLE"]

    await withSession("school_user", () =>
      createSegmentFromEmails({ name: "Deposit outreach", emails })
    )

    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string)
    expect(body.emails).toEqual([
      "  Frodo@Shire.Example ",
      "frodo@shire.example",
      "SAM@SHIRE.EXAMPLE"
    ])
  })

  it("sends the name verbatim", async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { data: createdSegment() }))

    await withSession("school_user", () =>
      createSegmentFromEmails({ name: "  Deposit outreach  ", emails: ["frodo@shire.example"] })
    )

    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string)
    expect(body.name).toBe("  Deposit outreach  ")
  })

  it("does not mutate the caller's emails array", async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { data: createdSegment() }))
    const emails = ["  Frodo@Shire.Example ", "frodo@shire.example"]
    const before = [...emails]

    await withSession("school_user", () =>
      createSegmentFromEmails({ name: "Deposit outreach", emails })
    )

    expect(emails).toEqual(before)
  })

  it("sends a list at the 7500-address limit in a single request", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(201, { data: createdSegment({ constituent_count: MAX_EMAILS }) })
    )
    const emails = addresses(MAX_EMAILS)

    await withSession("school_user", () =>
      createSegmentFromEmails({ name: "Whole class", emails })
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string)
    expect(body.emails).toHaveLength(MAX_EMAILS)
    expect(body.emails).toEqual(emails)
  })

  it("does not forward keys the input type does not declare (the API rejects unknown keys with 400)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { data: createdSegment() }))
    const smuggled = {
      name: "Smuggled",
      emails: ["frodo@shire.example"],
      schoolId: 999,
      school_id: 999,
      filters: { any: [] }
    } as unknown as CreateSegmentFromEmailsInput

    await withSession("school_user", () => createSegmentFromEmails(smuggled))

    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string)
    expect(Object.keys(body).sort()).toEqual(["emails", "name"])
  })
})

describe("the API, not the SDK, validates the input", () => {
  const invalidInputs: [string, CreateSegmentFromEmailsInput][] = [
    ["an empty emails list", { name: "Empty", emails: [] }],
    ["more than 7500 addresses", { name: "Too many", emails: addresses(MAX_EMAILS + 1) }],
    ["an empty name", { name: "", emails: ["frodo@shire.example"] }],
    ["entries that are not addresses", { name: "Typos", emails: ["not an address"] }]
  ]

  it.each(invalidInputs)("sends %s to the API and surfaces its refusal", async (_label, input) => {
    fetchMock.mockResolvedValue(
      jsonResponse(400, { error: "bad_request", message: "does not fit the schema" })
    )

    const error = await captureError(() =>
      withSession("school_user", () => createSegmentFromEmails(input))
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string)).toEqual(input)
    expect(error).toBeInstanceOf(TrellisAppApiError)
    expect(error).toMatchObject({ status: 400, body: { error: "bad_request" } })
  })
})

describe("session requirements", () => {
  const call = () =>
    createSegmentFromEmails({ name: "Deposit outreach", emails: ["frodo@shire.example"] })

  it("rejects an anonymous deployment with 401 without sending its deployment secret", async () => {
    process.env.TRELLIS_APP_AUTH_MODE = "anonymous"

    const error = await captureError(() => withSession("school_user", call))

    expect(error).toBeInstanceOf(TrellisAppApiError)
    expect(error).toMatchObject({ status: 401, body: { error: "unauthorized" } })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("throws 401 without calling the API when there is no session cookie", async () => {
    const error = await captureError(() =>
      runWithRequest({ request: new Request("https://app.example.com/") }, call)
    )

    expect(error).toBeInstanceOf(TrellisAppApiError)
    expect((error as TrellisAppApiError).status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("API errors", () => {
  const call = () =>
    createSegmentFromEmails({ name: "Deposit outreach", emails: ["frodo@shire.example"] })

  const cases: [number, string, string][] = [
    [400, "bad_request", "object at root is missing required properties: name"],
    [401, "unauthorized", "Invalid or expired API secret"],
    [403, "forbidden", "This needs a signed-in operator"],
    [403, "insufficient_platform_role", "This needs the user role at this school"],
    [403, "forbidden", "This needs read access to constituents’ email addresses"],
    [409, "conflict", "A segment with this name already exists"],
    [503, "service_unavailable", "Couldn’t check permissions just now. Try again."]
  ]

  it.each(cases)(
    "surfaces a %i %s as TrellisAppApiError with the parsed body (%s)",
    async (status, code, message) => {
      fetchMock.mockResolvedValue(jsonResponse(status, { error: code, message }))

      const error = await captureError(() => withSession("school_user", call))

      expect(error).toBeInstanceOf(TrellisAppApiError)
      expect(error).toMatchObject({ status, body: { error: code, message } })
    }
  )

  it("surfaces a 422 with the invalid-address count and examples intact", async () => {
    const body = {
      error: "unprocessable_entity",
      message: "Some entries are not email addresses. Nothing was saved.",
      details: {
        invalid_emails: { count: 2, examples: ["sam@localhost", "not an address"] }
      }
    }
    fetchMock.mockResolvedValue(jsonResponse(422, body))

    const error = await captureError(() =>
      withSession("school_user", () =>
        createSegmentFromEmails({
          name: "Deposit outreach",
          emails: ["frodo@shire.example", "Sam@localhost", " not an address "]
        })
      )
    )

    expect(error).toBeInstanceOf(TrellisAppApiError)
    expect((error as TrellisAppApiError).status).toBe(422)
    expect((error as TrellisAppApiError).body).toEqual(body)
  })

  // Creation is not idempotent: a retry after a request that did save would
  // hit 409 `conflict` and hide the segment's uid from the caller.
  it.each([409, 503])("does not retry after a %i", async (status) => {
    fetchMock.mockResolvedValue(jsonResponse(status, { error: "nope", message: "nope" }))

    await captureError(() => withSession("school_user", call))

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("does not retry when the request fails before a response arrives", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"))

    const error = await captureError(() => withSession("school_user", call))

    expect(error).toBeInstanceOf(Error)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

function createdSegment(overrides: Partial<CreatedSegment> = {}): CreatedSegment {
  return {
    uid: "952852787e75",
    name: "Deposit outreach",
    created_at: "2026-12-03T14:59:05.396Z",
    constituent_count: 2,
    ...overrides
  }
}

function addresses(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `hobbit${i}@shire.example`)
}

function withSession<T>(subjectType: SubjectType, fn: () => T): T {
  const session: SessionCookie = {
    accessToken: ACCESS_TOKEN,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    user: { name: "Test operator", emailHashes: [], subjectType }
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
