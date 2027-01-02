import { uploadFile, type UploadResult } from "../uploads.js"
import type { FakeOperation, OperationSpecs, RoundtripExamples } from "./http.js"

export interface UploadOperations {
  uploadFile: FakeOperation<
    { data: Uint8Array; contentType: string; filename: string },
    UploadResult,
    | "unsupported_file_type"
    | "file_too_large"
    | "invalid_file"
    | "bad_request"
    | "forbidden"
    | "validation_error"
    | "service_unavailable"
  >
}

export const UPLOAD_OPERATIONS: OperationSpecs<UploadOperations> = {
  uploadFile: {
    method: "POST",
    path: "apps-runtime/uploads",
    decode: ({ query, bytes, contentType }) => ({
      data: bytes,
      contentType,
      filename: query.filename!
    }),
    errors: {
      bad_request: 400,
      invalid_file: 400,
      unsupported_file_type: 400,
      file_too_large: 400,
      forbidden: 403,
      validation_error: 422,
      service_unavailable: 503
    },
    sendsFile: true
  }
}

export const UPLOAD_ROUNDTRIP_EXAMPLES: RoundtripExamples<UploadOperations> = {
  uploadFile: [
    {
      run: () => uploadFile(new Uint8Array([37, 80, 68, 70]), "application/pdf", "report card.pdf"),
      expectedApiCall: {
        data: new Uint8Array([37, 80, 68, 70]),
        contentType: "application/pdf",
        filename: "report card.pdf"
      },
      apiResponse: { upload_id: "upl_1" }
    }
  ]
}
