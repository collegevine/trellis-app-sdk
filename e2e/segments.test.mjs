// `createSegmentFromEmails` against a running Rails, called through the SDK as
// a deployed authenticated App would call it.
//
// Required environment:
//   TRELLIS_E2E_ACCESS_TOKEN       a staff `tau_` token. The staff member holds
//                                  the `user` role at the App's school, and
//                                  both they and the App may read every email
//                                  property of constituents.
//   TRELLIS_E2E_DEPLOYMENT_SECRET  the `tas_` secret of that token's App.
//
// Optional environment (the tests that need one skip without it):
//   TRELLIS_E2E_API_URL            falls back to TRELLIS_APP_API_URL, then to
//                                  http://localhost:3000/trellis/apps/api/v1/
//   TRELLIS_E2E_KNOWN_EMAILS       comma-separated addresses that constituents
//                                  of the school hold.
//   TRELLIS_E2E_KNOWN_EMAIL_COUNT  how many constituents hold them. Without it
//                                  the count must be >= 1.
//   TRELLIS_E2E_UNKNOWN_EMAIL      a well-formed address that no constituent
//                                  holds. Without it one is generated.
//   TRELLIS_E2E_MAX_EMAILS         the API's limit on addresses. Default 7500.
//   TRELLIS_E2E_UNGRANTED_ACCESS_TOKEN       a staff token with the `user`
//                                  role, where the staff member or the App may
//                                  not read email addresses.
//   TRELLIS_E2E_UNGRANTED_DEPLOYMENT_SECRET  its App's secret, when it is
//                                  another App.
//   TRELLIS_E2E_NO_ROLE_ACCESS_TOKEN       a staff token without the `user` role.
//   TRELLIS_E2E_NO_ROLE_DEPLOYMENT_SECRET  its App's secret, when it is another App.
//   TRELLIS_E2E_MISSION_TEAM_ID    a team the App may assign, to launch a
//                                  mission against a new segment.
//   TRELLIS_E2E_MISSION_SENDER_ID  the email sender of that mission. Without it
//                                  the first sender at a .invalid domain is used.
//   TRELLIS_E2E_MISSION_SENDER_DOMAIN  that sender's domain, checked when set.
//   TRELLIS_E2E_KEEP_MISSION       when set, the launched mission is left live
//                                  instead of paused and deleted, to look at
//                                  it in the UI. Someone must delete it later.
//
// The API has no operation to delete a segment, so every run leaves its
// segments behind. The suite therefore refuses to run against anything but
// http://localhost.
//
// Every request, response, refusal and read-back is logged as `label=<json>`.
// A segment cannot be read back on its own: the API has no operation for it.
// It is read back through the mission that uses it, and through the 409 that
// a second segment of the same name gets.

import assert from "node:assert/strict"
import { test } from "node:test"
import { SESSION_COOKIE } from "../dist/auth/cookies.js"
import { runWithRequest } from "../dist/context.js"
import {
  assertApiError,
  isoDateFromToday,
  pollUntil,
  sdk,
  uniqueName,
  withCleanup
} from "./support.mjs"

const API_URL =
  process.env.TRELLIS_E2E_API_URL ??
  process.env.TRELLIS_APP_API_URL ??
  "http://localhost:3000/trellis/apps/api/v1/"
const MAX_EMAILS = Number(process.env.TRELLIS_E2E_MAX_EMAILS ?? 7500)
const UNKNOWN_EMAIL = process.env.TRELLIS_E2E_UNKNOWN_EMAIL?.trim()

const KNOWN_EMAILS = (process.env.TRELLIS_E2E_KNOWN_EMAILS ?? "")
  .split(",")
  .map((email) => email.trim())
  .filter(Boolean)
const KNOWN_COUNT = process.env.TRELLIS_E2E_KNOWN_EMAIL_COUNT
const TEAM_ID = process.env.TRELLIS_E2E_MISSION_TEAM_ID
const SENDER_ID = process.env.TRELLIS_E2E_MISSION_SENDER_ID?.trim()
const SENDER_DOMAIN = process.env.TRELLIS_E2E_MISSION_SENDER_DOMAIN?.trim()
const KEEP_MISSION = Boolean(process.env.TRELLIS_E2E_KEEP_MISSION)
const MISSION_LIVE_TIMEOUT_MS = 30_000
// Domains that cannot receive mail (RFC 2606 and RFC 6761).
const UNDELIVERABLE = /(^|\.)(example\.(com|net|org|edu)|example|invalid|test)$/i

function log(label, value) {
  console.info(`${label}=${JSON.stringify(value)}`)
}

function credentials() {
  const token = process.env.TRELLIS_E2E_ACCESS_TOKEN
  assert.ok(token, "Set TRELLIS_E2E_ACCESS_TOKEN to a valid staff tau_ token")
  const secret = process.env.TRELLIS_E2E_DEPLOYMENT_SECRET
  assert.ok(secret, "Set TRELLIS_E2E_DEPLOYMENT_SECRET to the token's App's tas_ secret")
  return { token, secret }
}

function assertLocal() {
  let url
  try {
    url = new URL(API_URL)
  } catch {
    url = undefined
  }
  const local =
    url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  assert.ok(local, "Segment e2e tests leave segments behind and run only against http://localhost")
}

/**
 * Runs `fn` signed in to an authenticated App deployment. `token` and
 * `secret` default to the required credentials.
 */
function asStaff(fn, overrides = {}) {
  assertLocal()
  const { token, secret } = { ...credentials(), ...withoutUndefined(overrides) }
  process.env.TRELLIS_APP_API_URL = API_URL
  process.env.TRELLIS_APP_AUTH_MODE = "authenticated"
  process.env.TRELLIS_APP_API_SECRET = secret
  // One SDK log line per API call: method, path, status and duration.
  process.env.TRELLIS_APP_LOG_LEVEL = "debug"
  process.env.TRELLIS_APP_COOKIE_SIGNING_KEY ??= "ab".repeat(32)
  process.env.TRELLIS_APP_COOKIE_NAME_PREFIX ??= "e2e"
  const session = {
    accessToken: token,
    expiresAt: Math.floor(Date.now() / 1000) + 300,
    user: { name: "SDK e2e operator", emailHashes: [], subjectType: "school_user" }
  }
  const request = new Request("http://localhost/", {
    headers: {
      cookie: sdk
        .signedCookieHeader({ name: SESSION_COOKIE, value: session, maxAgeSeconds: 300 })
        .split(";")[0]
    }
  })
  return runWithRequest({ request }, fn)
}

function withoutUndefined(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
}

/** `count` addresses that are well-formed and that no constituent holds. */
function unheldAddresses(count) {
  const run = crypto.randomUUID().replaceAll("-", "").slice(0, 12)
  return Array.from({ length: count }, (_, i) => `nobody-${run}-${i}@sdk-e2e.example`)
}

async function create(name, emails, overrides) {
  log("segment_request", {
    name,
    emails: emails.length > 6 ? [...emails.slice(0, 3), `... ${emails.length} in all`] : emails,
    ...(overrides ? { as: "another actor or credential" } : {})
  })
  const segment = await asStaff(() => sdk.createSegmentFromEmails({ name, emails }), overrides)
  log("segment_created", segment)
  return segment
}

/** `assertApiError`, logging the refusal. */
async function refused(promise, status, code) {
  const error = await assertApiError(promise, status, code)
  log("refused", { status: error.status, body: error.body })
  return error
}

function assertCreatedSegment(segment, name) {
  assert.equal(typeof segment.uid, "string")
  assert.ok(segment.uid.length > 0, "uid is empty")
  assert.equal(segment.name, name)
  assert.ok(!Number.isNaN(Date.parse(segment.created_at)), `created_at: ${segment.created_at}`)
  assert.ok(Number.isInteger(segment.constituent_count) && segment.constituent_count >= 0)
}

test("creates a segment, with constituent_count 0 when nobody holds the addresses", {
  timeout: 60_000
}, async () => {
  const name = uniqueName("SDK e2e unheld")

  const segment = await create(name, unheldAddresses(2))

  assertCreatedSegment(segment, name)
  assert.equal(segment.constituent_count, 0)
})

test("counts the holders of the addresses, whatever their case, padding or repetition", {
  timeout: 60_000
}, async (t) => {
  if (KNOWN_EMAILS.length === 0) return t.skip("TRELLIS_E2E_KNOWN_EMAILS is not set")

  const plainName = uniqueName("SDK e2e held")
  const plain = await create(plainName, KNOWN_EMAILS)
  assertCreatedSegment(plain, plainName)
  if (KNOWN_COUNT === undefined) {
    assert.ok(plain.constituent_count >= 1, "no constituent holds TRELLIS_E2E_KNOWN_EMAILS")
  } else {
    assert.equal(plain.constituent_count, Number(KNOWN_COUNT))
  }

  const variants = [
    ...KNOWN_EMAILS.map((email) => `  ${email.toUpperCase()} `),
    ...KNOWN_EMAILS,
    UNKNOWN_EMAIL || unheldAddresses(1)[0]
  ]
  const variantName = uniqueName("SDK e2e held variants")
  const varied = await create(variantName, variants)
  assert.equal(varied.constituent_count, plain.constituent_count)
})

test(`accepts ${MAX_EMAILS} addresses in one request`, { timeout: 180_000 }, async () => {
  const name = uniqueName("SDK e2e limit")

  const segment = await create(name, unheldAddresses(MAX_EMAILS))

  assertCreatedSegment(segment, name)
})

test("a taken name is refused with 409 conflict, even when the addresses are invalid too", {
  timeout: 60_000
}, async () => {
  const name = uniqueName("SDK e2e taken")
  await create(name, unheldAddresses(1))

  await refused(create(name, unheldAddresses(1)), 409, "conflict")
  await refused(create(name, ["not an address"]), 409, "conflict")
})

test("invalid addresses are refused with 422, reported normalized, and nothing is saved", {
  timeout: 60_000
}, async () => {
  const name = uniqueName("SDK e2e invalid")
  const [valid] = unheldAddresses(1)

  const error = await refused(
    create(name, [valid, "Sam@localhost", "  Not An Address "]),
    422,
    "unprocessable_entity"
  )

  const invalid = error.body.details?.invalid_emails
  assert.equal(invalid?.count, 2, JSON.stringify(error.body))
  assert.deepEqual([...invalid.examples].sort(), ["not an address", "sam@localhost"])

  // The name is still free, so the refused request saved nothing.
  assertCreatedSegment(await create(name, [valid]), name)
})

test("a body that does not fit the schema is refused with 400 bad_request", {
  timeout: 60_000
}, async () => {
  const name = uniqueName("SDK e2e bad request")

  await refused(create(name, []), 400, "bad_request")
  await refused(create("", unheldAddresses(1)), 400, "bad_request")
  await refused(create(name, unheldAddresses(MAX_EMAILS + 1)), 400, "bad_request")

  // The name is still free, so none of the refused requests saved anything.
  assertCreatedSegment(await create(name, unheldAddresses(1)), name)
})

test("credentials Rails does not know are refused with 401", { timeout: 60_000 }, async () => {
  const emails = unheldAddresses(1)

  await refused(
    create(uniqueName("SDK e2e bad token"), emails, { token: "tau_not-a-real-token" }),
    401,
    "unauthorized"
  )
  await refused(
    create(uniqueName("SDK e2e bad secret"), emails, { secret: "tas_not-a-real-secret" }),
    401,
    "unauthorized"
  )
})

test("a staff member without the user role is refused with 403 insufficient_platform_role", {
  timeout: 60_000
}, async (t) => {
  const token = process.env.TRELLIS_E2E_NO_ROLE_ACCESS_TOKEN
  if (!token) return t.skip("TRELLIS_E2E_NO_ROLE_ACCESS_TOKEN is not set")
  const secret = process.env.TRELLIS_E2E_NO_ROLE_DEPLOYMENT_SECRET

  await refused(
    create(uniqueName("SDK e2e no role"), unheldAddresses(1), { token, secret }),
    403,
    "insufficient_platform_role"
  )
})

test("without read access to email addresses the request is refused with 403 forbidden", {
  timeout: 60_000
}, async (t) => {
  const token = process.env.TRELLIS_E2E_UNGRANTED_ACCESS_TOKEN
  if (!token) return t.skip("TRELLIS_E2E_UNGRANTED_ACCESS_TOKEN is not set")
  const secret = process.env.TRELLIS_E2E_UNGRANTED_DEPLOYMENT_SECRET
  const name = uniqueName("SDK e2e no email access")

  await refused(create(name, unheldAddresses(1), { token, secret }), 403, "forbidden")

  // The permission check runs before the name check, so a taken name is not revealed.
  await create(name, unheldAddresses(1))
  await refused(create(name, unheldAddresses(1), { token, secret }), 403, "forbidden")
})

test("a segment is created, then a workflow mission is launched against it", {
  timeout: 180_000
}, async (t) => {
  if (!TEAM_ID) return t.skip("TRELLIS_E2E_MISSION_TEAM_ID is not set")

  // The mission goes live, so neither end of it may be able to carry mail.
  const emails = KNOWN_EMAILS.length > 0 ? KNOWN_EMAILS : unheldAddresses(2)
  for (const email of emails) {
    assert.match(email.split("@")[1] ?? "", UNDELIVERABLE, `${email} could receive mail`)
  }
  const options = await asStaff(() => sdk.getMissionOptions())
  log("mission_options", options)
  const sender = (options.senders.email ?? []).find((candidate) =>
    SENDER_ID ? String(candidate.id) === SENDER_ID : /\.invalid>?$/.test(candidate.label)
  )
  assert.ok(sender, `The App has no email sender ${SENDER_ID ?? "at a .invalid domain"}`)
  assert.match(sender.label, /\.invalid>?$/, `Sender ${sender.label} could send mail`)
  if (SENDER_DOMAIN) assert.ok(sender.label.replace(/>$/, "").endsWith(`@${SENDER_DOMAIN}`))

  const name = uniqueName("SDK e2e launch")
  const segment = await create(name, emails)
  assertCreatedSegment(segment, name)
  if (KNOWN_EMAILS.length > 0) assert.ok(segment.constituent_count >= 1)

  const mission = await asStaff(() =>
    sdk.createWorkflowMission({
      channel: "email",
      name,
      instructions: "Remind the synthetic audience to review its checklist.",
      segmentUid: segment.uid,
      senderId: sender.id,
      permissionGroupId: TEAM_ID,
      endsAt: isoDateFromToday(45)
    })
  ).catch((error) => {
    log("mission_create_failed", { status: error.status, body: error.body })
    throw error
  })
  log("mission_created", mission)
  const id = mission.id
  const read = async (label) => {
    const detail = await asStaff(() => sdk.getWorkflowMission(id))
    log(label, detail)
    return detail
  }

  await withCleanup(
    async () => {
      assert.equal(mission.status, "draft")
      assert.deepEqual(mission.segment, { uid: segment.uid, name })

      const draft = await read("mission_read_back_draft")
      assert.equal(draft.status, "draft")
      assert.deepEqual(draft.segment, { uid: segment.uid, name })

      const check = await asStaff(() => sdk.checkWorkflowMissionLaunch(id))
      log("launch_check", check)
      assert.deepEqual(check.problems, [])

      const launched = await asStaff(() => sdk.launchWorkflowMission(id))
      log("mission_launched", launched)
      assert.equal(launched.launch, "started")
      assert.ok(["launching", "live"].includes(launched.mission.status))

      await pollUntil(
        () => asStaff(() => sdk.getWorkflowMission(id)),
        (detail) => detail.status === "live",
        { timeoutMs: MISSION_LIVE_TIMEOUT_MS, message: `Mission ${id} did not become live` }
      )
      const live = await read("mission_read_back_live")
      assert.deepEqual(live.segment, { uid: segment.uid, name })

      const active = await asStaff(() =>
        sdk.listMissions({ tab: "active", kind: "workflow", query: name })
      )
      log("missions_listed_active", active)
      assert.ok(active.items.map((item) => item.id).includes(id))
    },
    async () => {
      if (KEEP_MISSION) return log("mission_kept_live", { id, name })
      const paused = await asStaff(() => sdk.pauseWorkflowMission(id))
      log("mission_paused", paused)
      assert.equal(paused.mission.status, "paused")
      const deleted = await asStaff(() => sdk.deleteWorkflowMission(id))
      log("mission_deleted", deleted)
      assert.equal(deleted.mission.id, id)
    }
  )

  if (KEEP_MISSION) {
    assert.equal((await read("mission_read_back_kept")).status, "live")
  } else {
    await refused(asStaff(() => sdk.getWorkflowMission(id)), 404)
  }
})
