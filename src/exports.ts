import { queryString, request, requestRaw } from "./http.js"

const EXPORTS_PATH = "apps-runtime/exports"
const EXPORT_USER_UPLOAD_PATH = "apps-runtime/exports/adopt"

// The underscore `_` bit stands for the app name. The running app doesn't know
// its own name, so it can't put it in the URL, but luckily the server can
// identify the app by its auth credentials. So the underscore `_` bit passed in
// place of app name means "the calling app".
const EXPORT_EXPIRATION_PATH = "apps/_/exports/expiration"

/**
 * A file the app has exported, as returned by {@link writeExport} and
 * {@link exportUserUpload}.
 */
export interface ExportedFile {
  /** The file's path, NFC-normalized. */
  path: string
  byte_size: number
  /** The content type staff download the file with. */
  content_type: string
  /** Hex-encoded SHA-256 of the file's bytes. */
  sha256: string
  /** ISO 8601 time of the write. */
  written_at: string
  /** ISO 8601 time when the platform deletes the file. */
  expires_at: string
}

/** Options for {@link writeExport} and {@link exportUserUpload}. */
export interface ExportOptions {
  /**
   * When the platform deletes the file. Defaults to 30 days after the write,
   * maximum 365 days.
   */
  expiresAt?: Date
}

/**
 * What {@link deleteExports} deletes, or {@link setExportExpiration} changes:
 * one file by its `path`, or every file in a folder by its `prefix`, which ends
 * in `/`.
 */
export type ExportTarget =
  | { path: string; prefix?: never }
  | { prefix: string; path?: never }

/**
 * Export a file at `path` for the school to download later from the platform.
 * Server-side only. Writing to a path that already holds a file replaces the
 * file and its expiration.
 *
 * Exports are write-only: the app cannot list or read them back.
 *
 * Paths start with `/`, have no empty segments, no `.` or `..` segments, no
 * control characters, and are at most 900 bytes. They are case-sensitive and
 * NFC-normalized. Folders are implicit: `/reports/q3.csv` is in the `/reports/`
 * folder, which can be deleted via {@link deleteExports} by prefix.
 *
 * Each file is capped at 20MB. To export a file that a user uploaded from the
 * browser, use {@link exportUserUpload}, so it doesn't have to pass through the
 * app code.
 *
 * @param path - Where to put the file, e.g. `/reports/2026-q3.csv`.
 * @param body - The file's bytes. A string is sent as UTF-8.
 * @param contentType - The content type staff download the file with.
 * @throws {@link TrellisAppApiError} with status:
 * - 400 `invalid_path`: `path` is not a valid file path.
 * - 400 `invalid_expires_at`: not after the write, or more than 365 days after
 *   it.
 * - 400 `file_too_large`: the file is over 20MB.
 * - 403 `forbidden`: the signed-in user has no role at the school.
 * - 413: the file is over 25MB, so the proxy in front of the platform refuses
 *   it. `body` is the text of an HTML error page.
 * - 503 `service_unavailable`: the platform can't check permissions right now.
 *
 * @example
 * ```ts
 * const csv = rows.map((r) => `${r.name},${r.gpa}`).join("\n")
 * await writeExport("/reports/2026-q3.csv", csv, "text/csv", {
 *   expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
 * })
 * ```
 */
export async function writeExport(
  path: string,
  body: Uint8Array | string,
  contentType: string,
  options: ExportOptions = {}
): Promise<ExportedFile> {
  const query = new URLSearchParams({
    path,
    ...(options.expiresAt && { expires_at: options.expiresAt.toISOString() })
  })
  return requestRaw<ExportedFile>(`${EXPORTS_PATH}?${query}`, body, contentType, "PUT")
}

/**
 * Export a file that a user uploaded from their browser via `uploadFile` from
 * `@collegevine/trellis-app-sdk/client`. Server-side only.
 *
 * The uploaded file is copied to the export storage, and the original copy
 * stays where it was. Paths, replacement and expiration work as in
 * {@link writeExport}.
 *
 * @param s3Key - The key `uploadFile` returned for the file.
 * @param path - Where to put the file, e.g. `/transcripts/jimmy.pdf`.
 * @throws {@link TrellisAppApiError} with status:
 * - 400 `bad_request`: no key supplied.
 * - 400 `invalid_path`: `path` is not a valid file path.
 * - 400 `invalid_expires_at`: not after the write, or more than 365 days after
 *   it.
 * - 400 `file_too_large`: the file is over 5GB.
 * - 403 `forbidden`: the signed-in user has no role at the school.
 * - 404 `file_not_found`: the key belongs to another app, or nothing is stored
 *   under it.
 * - 503 `service_unavailable`: the platform can't check permissions right now.
 *
 * @example
 * ```ts
 * export async function action({ request }: ActionFunctionArgs) {
 *   const { s3Key, studentId } = await request.json()
 *   await exportUserUpload(s3Key, `/transcripts/${studentId}.pdf`)
 *   return { ok: true }
 * }
 * ```
 */
export async function exportUserUpload(
  s3Key: string,
  path: string,
  options: ExportOptions = {}
): Promise<ExportedFile> {
  return request<ExportedFile>(EXPORT_USER_UPLOAD_PATH, {
    method: "POST",
    body: { s3_key: s3Key, path, expires_at: options.expiresAt?.toISOString() }
  })
}

/**
 * Delete one exported file, or every exported file in a folder, and return how
 * many files were deleted. Server-side only. Deleting a non-existent file does
 * not fail and returns 0.
 *
 * @param target - `{ path }` for one file, or `{ prefix }` for a folder, e.g.
 * `{ prefix: "/reports/" }`. The prefix `/` deletes all of the app's exports.
 * `path` and `prefix` cannot be both present.
 * @throws {@link TrellisAppApiError} with status:
 * - 400 `invalid_path`: `path` is not a valid file path.
 * - 400 `invalid_prefix`: `prefix` is not a valid folder, such as one that does
 *   not end in `/`.
 * - 403 `forbidden`: the signed-in user has no role at the school.
 * - 503 `service_unavailable`: the platform can't check permissions right now.
 *
 * @example
 * ```ts
 * await deleteExports({ path: "/reports/2026-q3.csv" })
 * await deleteExports({ prefix: "/reports/" })
 * ```
 */
export async function deleteExports(target: ExportTarget): Promise<number> {
  const { deleted_count } = await request<{ deleted_count: number }>(
    `${EXPORTS_PATH}${queryString(target)}`,
    { method: "DELETE" }
  )
  return deleted_count
}

/**
 * Given a single exported file, or every exported file in a folder, changes
 * those files' expiration time (i.e. time when the platform will automatically
 * delete the files) and returns how many files were changed. Server-side only.
 * A non-existent file does not fail and returns 0.
 *
 * `expiresAt` has to be after each file's last write time, but no more than 365
 * days after the last write time. When it's outside that range for any one
 * file, the whole operation is aborted. Passing a time in the past will have
 * the effect of deleting the files within about an hour.
 *
 * @param target - `{ path }` for one file, or `{ prefix }` for a folder, e.g.
 * `{ prefix: "/reports/" }`. The prefix `/` changes all of the app's exports.
 * `path` and `prefix` cannot be both present.
 * @param expiresAt - New expiration time.
 * @throws {@link TrellisAppApiError} with status:
 * - 400 `invalid_path`: `path` is not a valid file path.
 * - 400 `invalid_prefix`: `prefix` is not a valid folder, such as one that does
 *   not end in `/`.
 * - 400 `invalid_expires_at`: not after the last write of every file, or more
 *   than 365 days after it.
 * - 403 `forbidden`: the signed-in user has no role at the school.
 * - 503 `service_unavailable`: the platform can't check permissions right now.
 *
 * @example
 * ```ts
 * await setExportExpiration({ path: "/reports/2026-q3.csv" }, new Date("2027-01-31"))
 * await setExportExpiration({ prefix: "/reports/" }, new Date("2027-04-30"))
 * ```
 */
export async function setExportExpiration(target: ExportTarget, expiresAt: Date): Promise<number> {
  const { updated_count } = await request<{ updated_count: number }>(EXPORT_EXPIRATION_PATH, {
    method: "POST",
    body: { ...target, expires_at: expiresAt.toISOString() }
  })
  return updated_count
}
