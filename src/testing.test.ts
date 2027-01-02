import { createHash } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getTrellisUser } from "./auth/server.js"
import * as sdk from "./index.js"
import type { ActionReceipt, CreatedSegment, ExecuteActionRequest, LlmMessage } from "./index.js"
import {
  failure,
  fakeTrellisApi,
  gatewayFailure,
  type FakeOperationName,
  type FakeTrellisApi
} from "./testing.js"
import { ROUNDTRIP_EXAMPLES } from "./testing/operations.js"

const SCHOOL_USER = { subjectType: "school_user" } as const
const MCGONAGALL_EMAIL_HASH = "379a4214053a9d3d892618f8317089122a56679e927c5c269258de476f5874cb"
const MESSAGES: LlmMessage[] = [{ role: "user", content: "Who carries the Ring?" }]

const RECEIPT: ActionReceipt = {
  invocation: "inv_1",
  action: "app_contract_post_note",
  rev: 3,
  state: "succeeded",
  complete_at: "accepted",
  complete: true,
  succeeded: true,
  deduped: false,
  guarantee: "at_most_once"
}

const ACTION: ExecuteActionRequest = {
  action: { dataSchema: "ontology_v1", key: "app_contract_post_note" },
  arguments: { subject: "person-1", params: { note: "Mischief managed" } }
}

const SEGMENT: CreatedSegment = {
  uid: "seg_dumbledores_army",
  name: "Dumbledore's Army",
  created_at: "2026-11-01T12:00:00Z",
  constituent_count: 2
}

function examples<Name extends FakeOperationName>(name: Name) {
  return ROUNDTRIP_EXAMPLES[name].map((example) => ({
    label: example.label ? `${name} ${example.label}` : name,
    name,
    example,
    respond: (fake: FakeTrellisApi) => fake.respond(name, example.apiResponse)
  }))
}

const EXAMPLES = (Object.keys(ROUNDTRIP_EXAMPLES) as FakeOperationName[]).flatMap((name) => examples(name))

let trellis: FakeTrellisApi

beforeEach(() => {
  trellis = fakeTrellisApi()
})

afterEach(() => trellis.uninstall())

describe("each SDK function", () => {
  it.each(EXAMPLES)("$label resolves to its response and records the call", async ({ name, example, respond }) => {
    respond(trellis)

    await expect(trellis.runAs(SCHOOL_USER, () => example.run())).resolves.toStrictEqual(example.apiResponse)
    expect(trellis.calls(name)).toStrictEqual([example.expectedApiCall])
  })
})

describe("respond", () => {
  it("answers a failure with the status documented for its code", async () => {
    trellis.respond("querySlate", failure("slate_timeout"))

    const error = await sdk.querySlate("SELECT 1").catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(sdk.TrellisAppApiError)
    expect(error).toMatchObject({
      status: 504,
      body: { error: "slate_timeout", message: "slate_timeout from the fake Trellis API" }
    })
  })

  it("answers a failure with the status, message, and details the test picked", async () => {
    trellis.respond(
      "evaluateFunction",
      failure("functions_error", {
        status: 404,
        message: "These aren't the droids you're looking for",
        details: { code: "SUBJECT_NOT_FOUND" }
      })
    )

    const evaluation = trellis.runAs(SCHOOL_USER, () =>
      sdk.evaluateFunction({
        function: { dataSchema: "ontology_v2", key: "person_label" },
        arguments: { subject: "r2d2" },
        constituentId: 1
      })
    )

    await expect(evaluation).rejects.toMatchObject({
      status: 404,
      body: {
        error: "functions_error",
        message: "These aren't the droids you're looking for",
        details: { code: "SUBJECT_NOT_FOUND" }
      }
    })
  })

  it("refuses a code or status the function does not document", () => {
    // @ts-expect-error ontology_timeout is not one of Slate's error codes
    expect(() => trellis.respond("querySlate", failure("ontology_timeout"))).toThrow(
      "Invalid failure mock: querySlate does not have a documented error ontology_timeout. Possible errors: unauthorized, internal_error, bad_request, slate_sql_error, forbidden, slate_not_configured, slate_unsupported_cluster, slate_connection_error, service_unavailable, slate_timeout."
    )
    expect(() => trellis.respond("querySlate", failure("slate_timeout", { status: 500 }))).toThrow(
      "Invalid failure mock: querySlate may respond slate_timeout with any of 504, but here you provided 500."
    )
    expect(() => trellis.respond("evaluateFunction", failure("functions_error"))).toThrow(
      'Ambiguous failure mock: evaluateFunction may respond functions_error with any of 400, 403, 404, 409, 422, so you have to provide a status with failure("functions_error", { status }).'
    )
  })

  it("responds to any function with the failures that any call can get", async () => {
    trellis.respond("getAppConfig", failure("internal_error"))

    await expect(sdk.getAppConfig()).rejects.toMatchObject({ status: 500, body: { error: "internal_error" } })
  })

  it("responds with gateway failure with the proxy's error page, which has no error code", async () => {
    trellis.respond("queryTinybirdPipe", gatewayFailure(504))

    const error = await sdk.queryTinybirdPipe("agents__activity").catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(sdk.TrellisAppApiError)
    expect(error).toMatchObject({ status: 504, body: expect.stringContaining("<h1>504 Gateway Time-out</h1>") })
  })

  it("responds 413 only for functions that send a file", async () => {
    expect(() => trellis.respond("querySlate", gatewayFailure(413))).toThrow(
      "Invalid failure mock: querySlate sends no file, so the proxy never refuses its request as too large (413)."
    )

    trellis.respond("writeExport", gatewayFailure(413))

    await expect(sdk.writeExport("/reports/mordor.csv", "one,does,not,simply", "text/csv")).rejects.toMatchObject({
      status: 413
    })
  })

  it("answers with what a function given the call returns, from one call to the next", async () => {
    let attempts = 0
    trellis.respond("runLlmInference", (call) =>
      ++attempts === 1 ? failure("llm_rate_limited") : { text: `Answered ${call.messages.length} message` }
    )

    await expect(sdk.runLlmInference(MESSAGES)).rejects.toMatchObject({ status: 429 })
    await expect(sdk.runLlmInference(MESSAGES)).resolves.toEqual({ text: "Answered 1 message" })
  })

  it("makes a call with no response throw an error that names the function, and records the call", async () => {
    await expect(sdk.querySlate("SELECT 1")).rejects.toThrow(
      'The fake Trellis API has no response for querySlate. Give it one with respond("querySlate", …).'
    )
    expect(trellis.calls("querySlate")).toEqual([{ query: "SELECT 1" }])
  })

  it("serves config values set after the app read earlier ones", async () => {
    trellis.respond("getAppConfig", { HOUSE: "Hufflepuff" })
    expect(await sdk.getAppConfig()).toEqual({ HOUSE: "Hufflepuff" })

    trellis.respond("getAppConfig", { HOUSE: "Slytherin" })
    expect(await sdk.getAppConfig()).toEqual({ HOUSE: "Slytherin" })
  })

  it("refuses an SDK function it does not serve", () => {
    // @ts-expect-error summonPatronus is not an SDK function
    expect(() => trellis.respond("summonPatronus", {})).toThrow(
      "The fake Trellis API has no SDK function named summonPatronus."
    )
  })
})

describe("runAs", () => {
  it.each(["hq_user", "school_user", "constituent"] as const)("signs in a %s", (subjectType) => {
    const user = trellis.runAs(
      { subjectType, name: "Hermione Granger", emails: [" Hermione@Hogwarts.example "] },
      () => getTrellisUser()
    )

    expect(user).toEqual({
      name: "Hermione Granger",
      emailHashes: [createHash("sha256").update("hermione@hogwarts.example").digest("hex")],
      subjectType,
      signedInAt: expect.any(Date)
    })
  })

  it("returns the email hashes it is given after the hashes of the user's emails", () => {
    const user = trellis.runAs(
      { ...SCHOOL_USER, emails: ["hermione@hogwarts.example"], emailHashes: [MCGONAGALL_EMAIL_HASH] },
      () => getTrellisUser()
    )

    expect(user?.emailHashes).toEqual([
      createHash("sha256").update("hermione@hogwarts.example").digest("hex"),
      MCGONAGALL_EMAIL_HASH
    ])
  })

  it.each([
    ["an email address", "minerva.mcgonagall@hogwarts.example"],
    ["a digest in uppercase", MCGONAGALL_EMAIL_HASH.toUpperCase()]
  ])("refuses %s as an email hash", (_, emailHash) => {
    expect(() => trellis.runAs({ ...SCHOOL_USER, emailHashes: [emailHash] }, () => getTrellisUser())).toThrow(
      `Invalid user: emailHashes has "${emailHash}", but the platform's email hashes are SHA-256 digests in lowercase hex.`
    )
  })

  it("sign-in time is as explicitly specified, falling back to when runAs is called", () => {
    const calledAt = Date.now()
    const signedInNow = trellis.runAs(SCHOOL_USER, () => getTrellisUser()?.signedInAt.getTime())
    expect(signedInNow).toBeGreaterThanOrEqual(calledAt)
    expect(signedInNow).toBeLessThanOrEqual(Date.now())

    const twentyMinutesAgo = new Date(Date.now() - 20 * 60 * 1000)
    const signedInEarlier = trellis.runAs({ ...SCHOOL_USER, signedInAt: twentyMinutesAgo }, () =>
      getTrellisUser()?.signedInAt
    )
    expect(signedInEarlier).toEqual(twentyMinutesAgo)
  })

  it("leaves nobody signed in when the sign-in was longer ago than a session lasts", () => {
    const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000)

    expect(trellis.runAs({ ...SCHOOL_USER, signedInAt: fifteenDaysAgo }, () => getTrellisUser())).toBeNull()
  })

  it("runs SDK calls in an authenticated deployment, and an anonymous one again after", async () => {
    trellis.respond("createSegmentFromEmails", SEGMENT)
    const input = { name: "Dumbledore's Army", emails: ["harry@hogwarts.example"] }

    const created = trellis.runAs(SCHOOL_USER, async () => {
      await Promise.resolve()
      return sdk.createSegmentFromEmails(input)
    })

    await expect(created).resolves.toEqual(SEGMENT)

    expect(process.env.TRELLIS_APP_AUTH_MODE).toBe("anonymous")
    await expect(sdk.createSegmentFromEmails(input)).rejects.toMatchObject({ status: 403 })
    expect(trellis.calls("createSegmentFromEmails")).toHaveLength(1)
  })

  it("restores the anonymous deployment when the code throws or rejects", async () => {
    expect(() =>
      trellis.runAs(SCHOOL_USER, () => {
        throw new Error("It's a trap!")
      })
    ).toThrow("It's a trap!")
    expect(process.env.TRELLIS_APP_AUTH_MODE).toBe("anonymous")

    const rejected = trellis.runAs(SCHOOL_USER, async () => {
      throw new Error("It's a trap!")
    })

    await expect(rejected).rejects.toThrow("It's a trap!")
    expect(process.env.TRELLIS_APP_AUTH_MODE).toBe("anonymous")
  })
})

describe("runAnonymously", () => {
  it("runs with nobody signed in, where the SDK refuses calls that need a user without calling the API", async () => {
    trellis.respond("executeAction", RECEIPT)

    await trellis.runAnonymously(async () => {
      expect(getTrellisUser()).toBeNull()
      await expect(sdk.executeAction(ACTION)).rejects.toMatchObject({ status: 403, body: { error: "forbidden" } })
    })

    expect(trellis.calls("executeAction")).toEqual([])
  })
})

describe("fakeTrellisApi", () => {
  it("refuses a second fake while one is installed", () => {
    expect(() => fakeTrellisApi()).toThrow(
      "A fake Trellis API is already installed. Uninstall it before installing another."
    )
  })

  it("passes requests for other URLs to the real fetch", async () => {
    trellis.uninstall()
    const realFetch = vi.fn(async () => new Response("The Ministry has fallen"))
    vi.stubGlobal("fetch", realFetch)
    trellis = fakeTrellisApi()

    const response = await fetch("https://prophet.example/front-page")

    expect(await response.text()).toBe("The Ministry has fallen")
    expect(realFetch).toHaveBeenCalledWith("https://prophet.example/front-page", undefined)
    trellis.uninstall()
    vi.unstubAllGlobals()
  })

  it("puts back the environment and the fetch it replaced, and keeps a cookie key the tests set", () => {
    trellis.uninstall()
    vi.stubEnv("TRELLIS_API_URL", "https://hogwarts.example/api/")
    const fetchBefore = globalThis.fetch

    trellis = fakeTrellisApi()
    expect(process.env.TRELLIS_API_URL).toBe("https://trellis-api.invalid/trellis/api/v1/")
    expect(process.env.TRELLIS_APP_AUTH_MODE).toBe("anonymous")
    expect(process.env.TRELLIS_APP_COOKIE_SIGNING_KEY).toBe("ab".repeat(32))
    trellis.uninstall()

    expect(process.env.TRELLIS_API_URL).toBe("https://hogwarts.example/api/")
    expect(process.env).not.toHaveProperty("TRELLIS_APP_AUTH_MODE")
    expect(globalThis.fetch).toBe(fetchBefore)
    vi.unstubAllEnvs()
  })

  it("forgets the config values an earlier fake served", async () => {
    trellis.respond("getAppConfig", { HOUSE: "Hufflepuff" })
    await sdk.getAppConfig()
    trellis.uninstall()

    trellis = fakeTrellisApi()

    await expect(sdk.getAppConfig()).rejects.toThrow("The fake Trellis API has no response for getAppConfig.")
  })
})
