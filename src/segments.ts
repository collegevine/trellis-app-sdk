import { request, requireAuthenticatedMode } from "./http.js"

/** Arguments to {@link createSegmentFromEmails}. */
export interface CreateSegmentFromEmailsInput {
  /** The segment's name, unique within the school. Not empty. */
  name: string
  /**
   * The addresses whose holders the segment selects, under any of a
   * constituent's email tags. 1–7500 entries.
   */
  emails: string[]
}

/** A segment as returned by {@link createSegmentFromEmails}. */
export interface CreatedSegment {
  /** Pass it as `segmentUid` to create a mission. */
  uid: string
  name: string
  /** ISO 8601 date-time. */
  created_at: string
  /** How many of the school's constituents the segment held when it was created. */
  constituent_count: number
}

const OPERATION = "Segments"

/**
 * Create a segment that selects every constituent who holds one of `emails`.
 * Server-only. The segment's membership is fixed to these addresses.
 *
 * Requires an authenticated deployment and a signed-in operator (not a
 * constituent) with the platform role `user`. The operator and the App must
 * both be allowed to read every email property of constituents.
 *
 * The input is sent as given: the API, not the SDK, validates it, and trims,
 * lowercases and de-duplicates the addresses. An address that no constituent
 * holds is not an error; compare `constituent_count` with the number of
 * addresses sent to tell whether some matched nobody.
 *
 * The call is not retried. Creation is not idempotent: repeating a request
 * that did save fails with 409 `conflict`.
 *
 * @throws {@link TrellisAppApiError} with status:
 * - 400 `bad_request`: `name` is empty, or `emails` is empty or holds more
 *   than 7500 entries.
 * - 403 `forbidden`: not a signed-in operator, below the `user` role, or no
 *   read access to email addresses.
 * - 409 `conflict`: the school already has a segment with this name.
 * - 422 `unprocessable_entity`: some entries are not email addresses and
 *   nothing was saved. `body.details.invalid_emails` holds their `count` and
 *   up to 20 `examples`, trimmed and lowercased.
 * - 422 `validation_error`: `name` is only whitespace.
 * - 503 `service_unavailable`: the platform can't check permissions right now,
 *   and nothing was saved.
 *
 * @example
 * ```ts
 * const segment = await createSegmentFromEmails({
 *   name: "Deposit outreach",
 *   emails: ["frodo@shire.example", "sam@shire.example"]
 * })
 * await createWorkflowMission({ ..., segmentUid: segment.uid })
 * ```
 */
export async function createSegmentFromEmails(
  input: CreateSegmentFromEmailsInput
): Promise<CreatedSegment> {
  requireAuthenticatedMode(OPERATION)
  return request<CreatedSegment>("segments/from-emails", {
    method: "POST",
    body: { name: input.name, emails: input.emails }
  })
}
