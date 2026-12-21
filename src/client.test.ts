import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { UploadError, uploadAgentAttachment, uploadFile } from "./client.js"
import { UPLOAD_TICKET_PATH } from "./user-uploads/protocol.js"

const PRESIGNED_URL = "https://cv-apps-user-uploads.s3.us-east-1.amazonaws.com/production/s/a/uid/receipt.pdf?X-Amz-Signature=abc"
const S3_KEY = "production/s/a/uid/receipt.pdf"

// Stand-in for the browser's XMLHttpRequest. Nothing happens until a test
// calls one of the settle helpers, so each test drives the transfer itself.
class FakeXhr {
  static last: FakeXhr | undefined

  status = 0
  responseText = ""
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  upload = { onprogress: null as ((e: { loaded: number; total: number }) => void) | null }

  method = ""
  url = ""
  headers: Record<string, string> = {}
  body: unknown = null
  aborted = false

  constructor() {
    FakeXhr.last = this
  }

  open(method: string, url: string): void {
    this.method = method
    this.url = url
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value
  }

  send(body: unknown): void {
    this.body = body
  }

  abort(): void {
    this.aborted = true
    this.onabort?.()
  }

  succeed(status = 200): void {
    this.status = status
    this.onload?.()
  }

  fail(status: number, responseText: string): void {
    this.status = status
    this.responseText = responseText
    this.onload?.()
  }
}

const fetchMock = vi.fn()

function ticketResponse(): Response {
  return new Response(JSON.stringify({ s3Key: S3_KEY, url: PRESIGNED_URL }), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  })
}

function file(name = "receipt.pdf", type = "application/pdf"): File {
  return new File([new Uint8Array(2048)], name, { type })
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock)
  vi.stubGlobal("XMLHttpRequest", FakeXhr)
  fetchMock.mockReset()
  FakeXhr.last = undefined
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("uploadFile", () => {
  it("claims a ticket from the app's server, then PUTs the bytes to the URL it was given", async () => {
    fetchMock.mockResolvedValue(ticketResponse())

    const uploaded = uploadFile(file())
    await vi.waitUntil(() => FakeXhr.last)
    FakeXhr.last!.succeed()

    expect(await uploaded).toEqual({ s3Key: S3_KEY })

    const [ticketUrl, init] = fetchMock.mock.calls[0]!
    expect(ticketUrl).toBe(UPLOAD_TICKET_PATH)
    expect(init.method).toBe("POST")
    expect(JSON.parse(init.body)).toEqual({
      filename: "receipt.pdf",
      contentType: "application/pdf",
      size: 2048
    })

    const xhr = FakeXhr.last!
    expect(xhr.method).toBe("PUT")
    expect(xhr.url).toBe(PRESIGNED_URL)
    // S3 verifies this against the signature, so it has to be the same value
    // the ticket was minted for.
    expect(xhr.headers["Content-Type"]).toBe("application/pdf")
    expect(xhr.body).toBeInstanceOf(File)
  })

  it("declares an opaque content type for a file the browser could not classify", async () => {
    fetchMock.mockResolvedValue(ticketResponse())

    const uploaded = uploadFile(file("mystery.bin", ""))
    await vi.waitUntil(() => FakeXhr.last)
    FakeXhr.last!.succeed()
    await uploaded

    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).contentType).toBe(
      "application/octet-stream"
    )
    expect(FakeXhr.last!.headers["Content-Type"]).toBe("application/octet-stream")
  })

  it("reports progress as bytes reach storage", async () => {
    fetchMock.mockResolvedValue(ticketResponse())
    const onProgress = vi.fn()

    const uploaded = uploadFile(file(), { onProgress })
    await vi.waitUntil(() => FakeXhr.last)
    const xhr = FakeXhr.last!
    xhr.upload.onprogress!({ loaded: 512, total: 2048 })
    xhr.upload.onprogress!({ loaded: 2048, total: 2048 })
    xhr.succeed()
    await uploaded

    expect(onProgress.mock.calls).toEqual([
      [{ loaded: 512, total: 2048 }],
      [{ loaded: 2048, total: 2048 }]
    ])
  })

  it("falls back to the file's own size when a progress event has no total", async () => {
    fetchMock.mockResolvedValue(ticketResponse())
    const onProgress = vi.fn()

    const uploaded = uploadFile(file(), { onProgress })
    await vi.waitUntil(() => FakeXhr.last)
    FakeXhr.last!.upload.onprogress!({ loaded: 512, total: 0 })
    FakeXhr.last!.succeed()
    await uploaded

    expect(onProgress).toHaveBeenCalledWith({ loaded: 512, total: 2048 })
  })

  it("surfaces the server's refusal without touching storage", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "file_too_large" }), {
        status: 400,
        headers: { "Content-Type": "application/json" }
      })
    )

    const error = await uploadFile(file()).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(UploadError)
    expect(error).toMatchObject({ status: 400, body: { error: "file_too_large" } })
    expect(FakeXhr.last).toBeUndefined()
  })

  it("surfaces a storage rejection with S3's response", async () => {
    fetchMock.mockResolvedValue(ticketResponse())

    const uploaded = uploadFile(file())
    await vi.waitUntil(() => FakeXhr.last)
    FakeXhr.last!.fail(403, "<Error><Code>SignatureDoesNotMatch</Code></Error>")

    const error = await uploaded.catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UploadError)
    expect(error).toMatchObject({
      status: 403,
      body: "<Error><Code>SignatureDoesNotMatch</Code></Error>"
    })
  })

  it("surfaces a network failure", async () => {
    fetchMock.mockResolvedValue(ticketResponse())

    const uploaded = uploadFile(file())
    await vi.waitUntil(() => FakeXhr.last)
    FakeXhr.last!.onerror!()

    await expect(uploaded).rejects.toMatchObject({
      name: "UploadError",
      status: 0
    })
  })

  it("aborts the transfer and rejects with the signal's reason", async () => {
    fetchMock.mockResolvedValue(ticketResponse())
    const controller = new AbortController()

    const uploaded = uploadFile(file(), { signal: controller.signal })
    await vi.waitUntil(() => FakeXhr.last)
    controller.abort(new Error("user cancelled"))

    await expect(uploaded).rejects.toThrow("user cancelled")
    expect(FakeXhr.last!.aborted).toBe(true)
  })
})

describe("uploadAgentAttachment", () => {
  const origin = "https://admissions.apps.example.test"
  const endpoint = "/chat/351ff4dd-b467-4612-ba96-2b733efd2db1/attachments"
  const id = "f5a562c3-cf57-497e-87c2-9ca6752af591"
  const options = { endpoint, attachmentId: id.toUpperCase() }
  const text = new File(["abc"], "note.txt", { type: "text/plain" })
  const ticket = {
    id, ready: false, upload_url: "https://s3.example.test/pending?signature=secret",
    expires_at: "2099-01-01T00:00:00Z"
  }
  const receipt = { id, name: text.name, content_type: text.type, size_bytes: text.size }
  const putHeaders = {
    "Content-Type": "text/plain",
    "If-None-Match": "*",
    "x-amz-checksum-sha256": "ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0="
  }

  beforeEach(() => {
    vi.stubGlobal("location", new URL(origin))
  })

  it("sends only metadata to the selected session and writes the file directly without credentials", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(ticket))
      .mockResolvedValueOnce(new Response())
      .mockResolvedValueOnce(Response.json(receipt))
    expect(await uploadAgentAttachment(text, options)).toEqual(receipt)

    const [prepare, put, complete] = fetchMock.mock.calls
    expect(prepare![0]).toBe(origin + endpoint)
    expect(prepare![1]).toMatchObject({ method: "POST", mode: "same-origin", redirect: "error", cache: "no-store" })
    expect(JSON.parse(prepare![1].body)).toEqual({
      attachmentId: id, filename: text.name, contentType: "text/plain", sizeBytes: 3,
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    })
    expect(put![0]).toBe(ticket.upload_url)
    expect(put![1]).toMatchObject({ method: "PUT", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" })
    expect(put![1].headers).toEqual(putHeaders)
    expect(put![1].body).toBe(text)
    expect(complete![0]).toBe(`${origin}${endpoint}/${id}/complete`)
    expect(complete![1]).toMatchObject({ method: "POST", mode: "same-origin", redirect: "error", body: "{}" })
  })

  it("recovers an earlier completion without uploading twice", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ id, ready: true })).mockResolvedValueOnce(Response.json(receipt))
    expect(await uploadAgentAttachment(text, options)).toEqual(receipt)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(FakeXhr.last).toBeUndefined()
  })

  it("confirms the object on a lost PUT response", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(ticket))
      .mockRejectedValueOnce(new TypeError(ticket.upload_url))
      .mockResolvedValueOnce(Response.json(receipt))
    expect(await uploadAgentAttachment(text, options)).toEqual(receipt)
  })

  it("reports progress and requires authorization on completion, even on a retry conflict", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(ticket)).mockResolvedValueOnce(new Response(null, { status: 403 }))
    const onProgress = vi.fn()
    const result = uploadAgentAttachment(text, { ...options, onProgress })
    await vi.waitUntil(() => FakeXhr.last)
    const xhr = FakeXhr.last!
    expect(xhr.headers).toEqual(putHeaders)
    xhr.upload.onprogress!({ loaded: 2, total: 3 })
    expect(onProgress).toHaveBeenCalledWith({ loaded: 2, total: 3 })
    xhr.fail(412, ticket.upload_url)
    await expect(result).rejects.toMatchObject({ status: 403, body: null })
    expect(fetchMock.mock.calls[1]![0]).toBe(`${origin}${endpoint}/${id}/complete`)
  })

  it("does not expose signed URLs or storage error bodies", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(ticket))
    const result = uploadAgentAttachment(text, { ...options, onProgress: vi.fn() })
    await vi.waitUntil(() => FakeXhr.last)
    FakeXhr.last!.fail(403, ticket.upload_url)
    await expect(result).rejects.toMatchObject({ status: 403, body: null, message: "Attachment upload failed" })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("aborts a direct upload without completing it", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(ticket))
    const controller = new AbortController()
    const result = uploadAgentAttachment(text, { ...options, onProgress: vi.fn(), signal: controller.signal })
    await vi.waitUntil(() => FakeXhr.last)
    controller.abort(new Error("cancelled"))
    await expect(result).rejects.toThrow("cancelled")
    expect(FakeXhr.last!.aborted).toBe(true)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it.each([
    { upload_url: "http://external.example.test/path?sig=x" },
    { upload_url: "https://secret@storage.example.test/?sig=x" },
    { upload_url: "https://storage.example.test/?sig=x#fragment" },
    { upload_url: origin + "/example?sig=x" },
    { expires_at: "1999-01-01T00:00:00Z" },
    { id: "351ff4dd-b467-4612-ba96-2b733efd2db1" }
  ])("rejects unsafe upload ticket %# without sending any bytes", async changes => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...ticket, ...changes }))
    await expect(uploadAgentAttachment(text, options)).rejects.toMatchObject({ status: 502, body: null })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(FakeXhr.last).toBeUndefined()
  })

  it("refuses a cross-origin endpoint and a file over 10 MiB before any request", async () => {
    await expect(uploadAgentAttachment(text, { ...options, endpoint: "//other.example.test" })).rejects.toMatchObject({ status: 400 })
    await expect(uploadAgentAttachment(new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big", {
      type: "text/plain"
    }), options)).rejects.toMatchObject({ status: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects a mismatched completion receipt", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ id, ready: true }))
      .mockResolvedValueOnce(Response.json({ ...receipt, size_bytes: 17 }))
    await expect(uploadAgentAttachment(text, options)).rejects.toMatchObject({ status: 502 })
  })
})
