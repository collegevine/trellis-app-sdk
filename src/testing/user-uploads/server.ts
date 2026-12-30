import { adoptFile, fileUrl } from "../../user-uploads/server.js"
import type { FakeOperation, OperationSpecs, RoundtripExamples } from "../http.js"

export interface UserUploadOperations {
  fileUrl: FakeOperation<
    { s3Key: string },
    string,
    "file_not_found" | "bad_request" | "forbidden" | "service_unavailable"
  >
  adoptFile: FakeOperation<
    { s3Key: string; filename: string },
    string,
    | "file_not_found"
    | "file_too_large"
    | "unsupported_file_type"
    | "bad_request"
    | "forbidden"
    | "validation_error"
    | "service_unavailable"
  >
}

// `fileUrl` documents that its URL lasts five minutes.
const READ_URL_LIFETIME_SECONDS = 5 * 60

export const USER_UPLOAD_OPERATIONS: OperationSpecs<UserUploadOperations> = {
  fileUrl: {
    method: "POST",
    path: "apps-runtime/uploads/read-url",
    decode: (request) => ({ s3Key: request.body().s3_key }),
    encode: (url) => ({ data: { url, expires_in: READ_URL_LIFETIME_SECONDS } }),
    errors: { bad_request: 400, forbidden: 403, file_not_found: 404, service_unavailable: 503 }
  },
  adoptFile: {
    method: "POST",
    path: "apps-runtime/uploads/adopt",
    decode: (request) => {
      const { s3_key, filename } = request.body()
      return { s3Key: s3_key, filename }
    },
    encode: (uploadId) => ({ data: { upload_id: uploadId } }),
    errors: {
      bad_request: 400,
      file_too_large: 400,
      unsupported_file_type: 400,
      forbidden: 403,
      file_not_found: 404,
      validation_error: 422,
      service_unavailable: 503
    }
  }
}

export const USER_UPLOAD_ROUNDTRIP_EXAMPLES: RoundtripExamples<UserUploadOperations> = {
  fileUrl: [
    {
      run: () => fileUrl("uploads/abc/receipt.png"),
      expectedApiCall: { s3Key: "uploads/abc/receipt.png" },
      apiResponse: "https://files.test/receipt.png"
    }
  ],
  adoptFile: [
    {
      run: () => adoptFile("uploads/abc/receipt.png", "receipt.png"),
      expectedApiCall: { s3Key: "uploads/abc/receipt.png", filename: "receipt.png" },
      apiResponse: "upl_2"
    }
  ]
}
