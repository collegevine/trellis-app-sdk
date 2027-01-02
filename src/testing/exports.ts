import {
  deleteExports,
  exportUserUpload,
  setExportExpiration,
  writeExport,
  type ExportedFile,
  type ExportTarget
} from "../exports.js"
import {
  compact,
  decodeDate,
  type FakeOperation,
  type OperationSpecs,
  type RoundtripExamples
} from "./http.js"

export interface ExportOperations {
  /** `body` holds the bytes sent. A string body was sent as UTF-8. */
  writeExport: FakeOperation<
    { path: string; body: Uint8Array; contentType: string; expiresAt?: Date },
    ExportedFile,
    "invalid_path" | "invalid_expires_at" | "file_too_large" | "forbidden" | "service_unavailable"
  >
  exportUserUpload: FakeOperation<
    { s3Key: string; path: string; expiresAt?: Date },
    ExportedFile,
    | "file_not_found"
    | "bad_request"
    | "invalid_path"
    | "invalid_expires_at"
    | "file_too_large"
    | "forbidden"
    | "service_unavailable"
  >
  deleteExports: FakeOperation<
    ExportTarget,
    number,
    "invalid_path" | "invalid_prefix" | "forbidden" | "service_unavailable"
  >
  setExportExpiration: FakeOperation<
    { target: ExportTarget; expiresAt: Date },
    number,
    "invalid_path" | "invalid_prefix" | "invalid_expires_at" | "forbidden" | "service_unavailable"
  >
}

export const EXPORT_OPERATIONS: OperationSpecs<ExportOperations> = {
  writeExport: {
    method: "PUT",
    path: "apps-runtime/exports",
    decode: ({ query, bytes, contentType }) =>
      compact({
        path: query.path!,
        body: bytes,
        contentType,
        expiresAt: decodeDate(query.expires_at)
      }),
    errors: {
      invalid_path: 400,
      invalid_expires_at: 400,
      file_too_large: 400,
      forbidden: 403,
      service_unavailable: 503
    },
    sendsFile: true
  },
  exportUserUpload: {
    method: "POST",
    path: "apps-runtime/exports/adopt",
    decode: (request) => {
      const { s3_key, path, expires_at } = request.body()
      return compact({ s3Key: s3_key, path, expiresAt: decodeDate(expires_at) })
    },
    errors: {
      bad_request: 400,
      invalid_path: 400,
      invalid_expires_at: 400,
      file_too_large: 400,
      forbidden: 403,
      file_not_found: 404,
      service_unavailable: 503
    }
  },
  deleteExports: {
    method: "DELETE",
    path: "apps-runtime/exports",
    decode: ({ query }) => exportTarget(query),
    encode: (deletedCount) => ({ data: { deleted_count: deletedCount } }),
    errors: { invalid_path: 400, invalid_prefix: 400, forbidden: 403, service_unavailable: 503 }
  },
  setExportExpiration: {
    method: "POST",
    path: "apps/_/exports/expiration",
    decode: (request) => {
      const body = request.body()
      return { target: exportTarget(body), expiresAt: new Date(body.expires_at) }
    },
    encode: (updatedCount) => ({ data: { updated_count: updatedCount } }),
    errors: {
      invalid_path: 400,
      invalid_prefix: 400,
      invalid_expires_at: 400,
      forbidden: 403,
      service_unavailable: 503
    }
  }
}

const EXPORTED_FILE: ExportedFile = {
  path: "/reports/q3.csv",
  byte_size: 22,
  content_type: "text/csv",
  sha256: "ab".repeat(32),
  written_at: "2026-11-01T12:00:00Z",
  expires_at: "2027-01-31T00:00:00Z"
}

export const EXPORT_ROUNDTRIP_EXAMPLES: RoundtripExamples<ExportOperations> = {
  writeExport: [
    {
      run: () =>
        writeExport("/reports/q3.csv", "name,gpa\nHermione,4.0", "text/csv", {
          expiresAt: new Date("2027-01-31T00:00:00.000Z")
        }),
      expectedApiCall: {
        path: "/reports/q3.csv",
        body: new TextEncoder().encode("name,gpa\nHermione,4.0"),
        contentType: "text/csv",
        expiresAt: new Date("2027-01-31T00:00:00.000Z")
      },
      apiResponse: EXPORTED_FILE
    }
  ],
  exportUserUpload: [
    {
      run: () => exportUserUpload("uploads/abc/transcript.pdf", "/transcripts/hermione.pdf"),
      expectedApiCall: { s3Key: "uploads/abc/transcript.pdf", path: "/transcripts/hermione.pdf" },
      apiResponse: EXPORTED_FILE
    }
  ],
  deleteExports: [
    {
      run: () => deleteExports({ prefix: "/reports/" }),
      expectedApiCall: { prefix: "/reports/" },
      apiResponse: 3
    }
  ],
  setExportExpiration: [
    {
      run: () => setExportExpiration({ path: "/reports/q3.csv" }, new Date("2027-04-30T00:00:00.000Z")),
      expectedApiCall: { target: { path: "/reports/q3.csv" }, expiresAt: new Date("2027-04-30T00:00:00.000Z") },
      apiResponse: 1
    }
  ]
}

function exportTarget({ path, prefix }: { path?: string; prefix?: string }): ExportTarget {
  return compact({ path, prefix }) as ExportTarget
}
