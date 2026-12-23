import { MAX_INPUT_ATTACHMENT_BYTES, parseAttachmentTicket } from "./agent-attachments.js"
import type { AgentAttachmentReference, PrepareAgentAttachmentInput } from "./agents.js"
import { canonicalUuid } from "./uuid.js"
import {
  UPLOAD_TICKET_PATH,
  type UploadTicket,
  type UploadTicketRequest
} from "./user-uploads/protocol.js"

export { AgentExecutionStreamProtocolError, openAgentExecutionStream, readAgentExecutionEvents } from "./agent-stream.js"
export type { AgentExecutionStreamEvent, AgentExecutionStreamGrant, AgentExecutionStreamOptions } from "./agent-stream.js"

/** Progress of an in-flight {@link uploadFile}, in bytes. */
export interface UploadProgress {
  loaded: number
  total: number
}

/** Options for {@link uploadFile}. */
export interface UploadOptions {
  /** Called as bytes reach S3. Fires on every network progress event. */
  onProgress?: (progress: UploadProgress) => void
  /** Aborts the upload. The returned promise rejects with the abort reason. */
  signal?: AbortSignal
}

/** Result of {@link uploadFile}. */
export interface UploadedFile {
  /**
   * The file's S3 key. Opaque, unique per upload, and the only handle to the
   * file: store it, and pass it to `fileUrl` on the server to render the file
   * back to a user.
   */
  s3Key: string
}

/**
 * Send a file straight from the browser to storage, bypassing the app server
 * entirely. Two steps: the app's server mints a presigned URL for this exact
 * file, then the bytes go to S3 in a single PUT.
 *
 * Use this for any user-supplied file instead of posting bytes to one of the
 * app's own actions. Posting to app's own action fails above roughly 4.5MB,
 * because the request has to fit in a Lambda invocation payload.
 *
 * @param file - The file to upload, typically from an `<input type="file">`.
 * @param options - Progress callback and abort signal.
 * @returns The file's `s3Key`, to persist and later resolve with `fileUrl`.
 * @throws {@link UploadError} when the server refuses the file (`body.error` is
 * `file_too_large`, `unsupported_file_type`, or `invalid_file`), when S3
 * rejects the PUT, or when the network fails.
 *
 * @example
 * ```tsx
 * const { s3Key } = await uploadFile(input.files[0], {
 *   onProgress: ({ loaded, total }) => setPercent((loaded / total) * 100)
 * })
 * await fetch("/receipts", { method: "POST", body: JSON.stringify({ s3Key }) })
 * ```
 */
export async function uploadFile(
  file: File,
  options: UploadOptions = {}
): Promise<UploadedFile> {
  const claim: UploadTicketRequest = {
    filename: file.name,
    contentType: file.type || "application/octet-stream",
    size: file.size
  }

  const response = await fetch(UPLOAD_TICKET_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(claim),
    signal: options.signal
  })
  if (!response.ok) {
    throw new UploadError(
      `Upload refused (${response.status})`,
      response.status,
      await response.json().catch(() => null)
    )
  }

  const ticket = (await response.json()) as UploadTicket
  await put(ticket.url, file, { "Content-Type": claim.contentType }, options)
  return { s3Key: ticket.s3Key }
}

/**
 * Thrown by {@link uploadFile} and {@link uploadAgentAttachment}. `status` is the HTTP status that failed and
 * `body` the parsed error payload, `{ error: "<code>" }`, when the app's
 * server produced one.
 */
export class UploadError extends Error {
  readonly status: number
  readonly body: unknown

  constructor(message: string, status: number, body: unknown) {
    super(message)
    this.name = "UploadError"
    this.status = status
    this.body = body
  }
}

interface ProgressEvent {
  loaded: number
  total: number
}

interface UploadXhr {
  status: number
  responseText: string
  onload: (() => void) | null
  onerror: (() => void) | null
  onabort: (() => void) | null
  upload: { onprogress: ((event: ProgressEvent) => void) | null }
  open(method: string, url: string): void
  setRequestHeader(name: string, value: string): void
  send(body: File): void
  abort(): void
}

// Using XMLHttpRequest (not fetch) for uploads, because upload progress events
// are still XHR-only except in Chromium.
declare const XMLHttpRequest: new () => UploadXhr

function put(
  url: string,
  file: File,
  headers: Record<string, string>,
  { onProgress, signal }: UploadOptions
): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const xhr = new XMLHttpRequest()

  xhr.open("PUT", url)
  for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value)

  if (onProgress) {
    xhr.upload.onprogress = (event) =>
      onProgress({ loaded: event.loaded, total: event.total || file.size })
  }

  xhr.onload = () => {
    if (xhr.status >= 200 && xhr.status < 300) return resolve()
    reject(
      new UploadError(
        `Storage rejected the upload (${xhr.status})`,
        xhr.status,
        xhr.responseText // in S3 response this will be an XML document, so we don't parse it
      )
    )
  }
  xhr.onerror = () =>
    reject(new UploadError("Upload failed to reach storage", 0, null))
  xhr.onabort = () => reject(signal?.reason ?? new Error("Upload aborted"))

  const abort = () => xhr.abort()
  signal?.throwIfAborted()
  signal?.addEventListener("abort", abort, { once: true })
  xhr.send(file)

  return promise.finally(() => signal?.removeEventListener("abort", abort))
}

export interface AgentAttachmentUploadOptions extends UploadOptions {
  /** Same-origin app route for this chat, e.g. `/chat/${sessionId}/attachments`. */
  endpoint: string
  /** Save this UUID before uploading. Reuse it with the same file on retry. */
  attachmentId: string
}

/**
 * Upload a chat attachment from the browser and return its verified reference.
 * Your app handles POSTs to `endpoint` and `endpoint/{id}/complete` with the
 * selected agent's prepareAttachment and completeAttachment methods.
 * The file goes directly to storage. Never persist the signed URL.
 */
export async function uploadAgentAttachment(
  file: File,
  options: AgentAttachmentUploadOptions
): Promise<AgentAttachmentReference> {
  const { endpoint, signal } = options
  const id = canonicalUuid(options.attachmentId)
  const route = URL.parse(endpoint, location.origin)
  if (!id || !route || route.origin !== location.origin || route.username || route.password || route.search || route.hash) {
    throw new UploadError("Invalid attachment ID or app endpoint", 400, null)
  }
  if (!file.name || !file.type || !file.size || file.size > MAX_INPUT_ATTACHMENT_BYTES) {
    throw new UploadError("A chat attachment requires a filename, media type and 1 byte to 10 MiB", 400, null)
  }

  signal?.throwIfAborted()
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))
  const input: PrepareAgentAttachmentInput = {
    attachmentId: id,
    filename: file.name,
    contentType: file.type.toLowerCase(),
    sizeBytes: file.size,
    sha256: Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")
  }
  const path = route.href.replace(/\/$/, "")
  const ticket = parseAttachmentTicket(await attachmentAction(path, input, signal), id)
  if (!ticket) throw new UploadError("Invalid attachment ticket", 502, null)
  if (!ticket.ready) {
    const url = new URL(ticket.upload_url)
    if (url.origin === location.origin || Date.parse(ticket.expires_at) <= Date.now()) {
      throw new UploadError("Invalid or expired attachment URL", 502, null)
    }
    await putAttachment(ticket.upload_url, file, {
      "Content-Type": input.contentType,
      "x-amz-checksum-sha256": btoa(String.fromCharCode(...digest)),
      "If-None-Match": "*"
    }, options)
  }

  const result = await attachmentAction(`${path}/${id}/complete`, {}, signal) as AgentAttachmentReference
  if (result?.id !== id || result.name !== input.filename ||
      result.size_bytes !== file.size || result.content_type !== input.contentType) {
    throw new UploadError("Invalid completed attachment", 502, null)
  }
  return result
}

async function attachmentAction(url: string, body: object, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted()
  const response = await fetch(url, {
    method: "POST", mode: "same-origin", credentials: "same-origin", redirect: "error", cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), signal
  })
  if (!response.ok) throw new UploadError("Attachment request failed", response.status, null)
  return response.json().catch(() => null)
}

async function putAttachment(
  url: string,
  file: File,
  headers: Record<string, string>,
  options: UploadOptions
): Promise<void> {
  let status: number
  try {
    if (options.onProgress) {
      // Cross-origin XHR omits credentials by default and supports upload progress.
      return await put(url, file, headers, options)
    }
    const response = await fetch(url, {
      method: "PUT", headers, body: file, signal: options.signal,
      credentials: "omit", redirect: "error", referrerPolicy: "no-referrer"
    })
    status = response.status
  } catch (error) {
    options.signal?.throwIfAborted()
    status = error instanceof UploadError ? error.status : 0
  }
  // A lost PUT response or a write-once conflict can mean the bytes already
  // arrived. Only the authenticated completion call can confirm that.
  if (status === 0 || status === 412 || (status >= 200 && status < 300)) return
  throw new UploadError("Attachment upload failed", status, null)
}
