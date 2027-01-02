import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import {
  ENV_AWS_REGION,
  ENV_UPLOADS_BUCKET,
  ENV_UPLOADS_PREFIX,
  readEnv
} from "../env.js"
import { request } from "../http.js"
import type { UploadTicket, UploadTicketRequest } from "./protocol.js"

const READ_URL_PATH = "apps-runtime/uploads/read-url"

const ADOPT_PATH = "apps-runtime/uploads/adopt"

const UPLOAD_URL_EXPIRES_IN_SECONDS = 15 * 60

const FILENAME_MAX_LENGTH = 100
const FILENAME_FALLBACK = "file"
const UNSAFE_FILENAME_CHARS = /[^A-Za-z0-9._-]+/g

let cachedClient: S3Client | null = null

// Mint a presigned PUT for one file. `size` and `contentType` are signed into
// the URL, so S3 rejects a body that does not match what the browser declared
// here - that's how we enforce the size cap. The key is derived server-side and
// never accepted from the client.
export async function presignUpload(
  ticket: UploadTicketRequest
): Promise<UploadTicket> {
  const s3Key =
    `${readEnv(ENV_UPLOADS_PREFIX)}${crypto.randomUUID()}` +
    `/${sanitizeFilename(ticket.filename)}`
  cachedClient ??= new S3Client({ region: readEnv(ENV_AWS_REGION) })

  const url = await getSignedUrl(
    cachedClient,
    new PutObjectCommand({
      Bucket: readEnv(ENV_UPLOADS_BUCKET),
      Key: s3Key,
      ContentType: ticket.contentType,
      ContentLength: ticket.size
    }),
    {
      expiresIn: UPLOAD_URL_EXPIRES_IN_SECONDS,

      // Declare these headers as part of the signature, which S3 will then
      // verify, so the browser can't pull bait-and-switch on us.
      signableHeaders: new Set(["content-length", "content-type"])
    }
  )

  return { s3Key, url }
}

// The filename is user input that becomes part of an S3 key, so we sanitize it
// conservatively.
function sanitizeFilename(filename: string): string {
  const basename = filename.split(/[/\\]/).pop() ?? ""
  const safe = basename
    .replace(UNSAFE_FILENAME_CHARS, "_")
    .replace(/^[._]+/, "")
    .slice(0, FILENAME_MAX_LENGTH)
  return safe || FILENAME_FALLBACK
}

/**
 * A short-lived URL the browser can use to read a file that was uploaded with
 * `uploadFile` from `@collegevine/trellis-app-sdk/client`. Server-only: call
 * it from a loader for the files the page is about to render, and pass the
 * resulting URLs down as props.
 *
 * The URL expires in five minutes, so treat it as per-render output rather
 * than something to store. Keys are only valid for the app that created them.
 * The platform doesn't check that a file is stored under the key, so an
 * app's key with nothing stored under it still gets a URL, which fails when
 * the browser opens it.
 *
 * @param s3Key - The key `uploadFile` returned for the file.
 * @throws {@link TrellisAppApiError} with status:
 * - 400 `bad_request`: no key supplied.
 * - 403 `forbidden`: the signed-in user has no role at the school.
 * - 404 `file_not_found`: the key belongs to another app.
 * - 503 `service_unavailable`: the platform can't check permissions right now.
 *
 * @example
 * ```ts
 * export async function loader() {
 *   const rows = await db.query("select id, s3_key from receipts")
 *   return {
 *     receipts: await Promise.all(
 *       rows.map(async (r) => ({ id: r.id, url: await fileUrl(r.s3_key) }))
 *     )
 *   }
 * }
 * ```
 */
export async function fileUrl(s3Key: string): Promise<string> {
  const { url } = await request<{ url: string; expires_in: number }>(
    READ_URL_PATH,
    { method: "POST", body: { s3_key: s3Key } }
  )
  return url
}

/**
 * Make a user-uploaded file (i.e. uploaded via `uploadFile` from
 * `@collegevine/trellis-app-sdk/client`) usable as multimodal input to
 * {@link runLlmInference}, and return the `upload_id` to pass in that call's
 * `uploadIds`. Server-only.
 *
 * The platform copies the bytes out of storage on its own side. The stored file
 * stays where it is, so `fileUrl` keeps working for it afterwards.
 *
 * Accepted content types are the ones {@link runLlmInference} takes:
 * `image/jpeg`, `image/png`, `image/gif`, `image/webp`, and `application/pdf`.
 * The type is determined from the file's own bytes, not from what the browser
 * declared at upload time, so an mp4 renamed to `.png` is refused here.
 *
 * @param s3Key - The key `uploadFile` returned for the file.
 * @param filename - Name to carry into inference; required, and passed to the
 * model as the document title for PDFs.
 * @throws {@link TrellisAppApiError} with status:
 * - 400 `bad_request`: no key or filename supplied.
 * - 400 `file_too_large`: the file is over the 20MB cap.
 * - 400 `unsupported_file_type`: the bytes are not an accepted type.
 * - 403 `forbidden`: the signed-in user has no role at the school.
 * - 404 `file_not_found`: the key belongs to another app, or nothing is stored
 *   under it.
 * - 422 `validation_error`: `filename` is only whitespace.
 * - 503 `service_unavailable`: the platform can't check permissions right now.
 *
 * @example
 * ```ts
 * export async function action({ request }: ActionFunctionArgs) {
 *   const { s3Key, filename } = await request.json()
 *   const uploadId = await adoptFile(s3Key, filename)
 *   const { text } = await runLlmInference(
 *     [{ role: "user", content: "Summarize this." }],
 *     [uploadId]
 *   )
 *   return { text }
 * }
 * ```
 */
export async function adoptFile(
  s3Key: string,
  filename: string
): Promise<string> {
  const { upload_id } = await request<{ upload_id: string }>(ADOPT_PATH, {
    method: "POST",
    body: { s3_key: s3Key, filename }
  })
  return upload_id
}
