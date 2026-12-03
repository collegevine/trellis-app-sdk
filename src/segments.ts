import { request, requireAuthenticatedMode } from "./http.js"

/**
 * A segment's id, name, creation time and size. It leaves out the filter,
 * which for a segment built from emails is thousands of addresses.
 */
export interface SegmentSummary {
  uid: string
  name: string
  /** ISO-8601. */
  created_at: string
  /** How many of the school's constituents the segment held when it was created. */
  constituent_count: number
}

/** Arguments to {@link createSegmentFromEmails}. */
export interface CreateSegmentFromEmailsInput {
  /** The segment's name, unique within the school. */
  name: string
  /**
   * 1 to 7,500 addresses. Case and surrounding spaces are ignored, and a
   * repeated address is stored once.
   */
  emails: string[]
}

const OPERATION = "Segments"

/**
 * Create a segment of the school's constituents who hold any of `emails`,
 * under any of their email tags, to use as a mission's `segmentUid`.
 * Server-only.
 *
 * Needs an authenticated deployment and a signed-in operator (not a
 * constituent) with the platform role `user` at the school. The App and the
 * operator must both be able to read constituents' email addresses.
 *
 * One malformed address refuses the whole list and nothing is saved: the 422
 * body's `details.invalid_emails` holds the `count` and up to 20 `examples`.
 *
 * Temporary: the route moves into the standard segments API once that API
 * accepts Apps (APP-124).
 *
 * @throws {@link TrellisAppApiError} with status 400 (`bad_request`: no name,
 * no emails, or more than 7,500), 401, 403 (`forbidden`,
 * `insufficient_platform_role`), 409 (`conflict`: the name is taken), 422
 * (`unprocessable_entity`) or 503 (`service_unavailable`).
 *
 * @example
 * ```ts
 * const segment = await createSegmentFromEmails({
 *   name: "Deposit outreach, Dec 3",
 *   emails: ["paul@arrakis.example", "chani@arrakis.example"]
 * })
 * await createWorkflowMission({ ...fields, segmentUid: segment.uid })
 * ```
 */
export async function createSegmentFromEmails(
  input: CreateSegmentFromEmailsInput
): Promise<SegmentSummary> {
  requireAuthenticatedMode(OPERATION)
  return request<SegmentSummary>("segments/from-emails", {
    method: "POST",
    body: { name: input.name, emails: input.emails }
  })
}
