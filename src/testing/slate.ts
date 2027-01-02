import { querySlate, type SlateQueryResult } from "../slate.js"
import type { FakeOperation, OperationSpecs, RoundtripExamples } from "./http.js"

export interface SlateOperations {
  querySlate: FakeOperation<
    { query: string },
    SlateQueryResult,
    | "bad_request"
    | "slate_not_configured"
    | "slate_timeout"
    | "slate_sql_error"
    | "slate_connection_error"
    | "slate_unsupported_cluster"
    | "forbidden"
    | "service_unavailable"
  >
}

export const SLATE_OPERATIONS: OperationSpecs<SlateOperations> = {
  querySlate: {
    method: "POST",
    path: "apps-runtime/slate",
    decode: (request) => ({ query: request.body().query }),
    errors: {
      bad_request: 400,
      slate_sql_error: 400,
      forbidden: 403,
      slate_not_configured: 422,
      slate_unsupported_cluster: 422,
      slate_connection_error: 502,
      service_unavailable: 503,
      slate_timeout: 504
    }
  }
}

export const SLATE_ROUNDTRIP_EXAMPLES: RoundtripExamples<SlateOperations> = {
  querySlate: [
    {
      run: () => querySlate("SELECT TOP 10 first_name FROM person"),
      expectedApiCall: { query: "SELECT TOP 10 first_name FROM person" },
      apiResponse: { columns: ["first_name"], rows: [["Frodo"]] }
    }
  ]
}
