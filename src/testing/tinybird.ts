import { queryTinybirdPipe, type TinybirdResponse } from "../tinybird.js"
import type { FakeOperation, OperationSpecs, RoundtripExamples } from "./http.js"

export interface TinybirdOperations {
  /** The params are strings, as they go to Tinybird in the query string. */
  queryTinybirdPipe: FakeOperation<
    { pipe: string; params: Record<string, string> },
    TinybirdResponse,
    "bad_request" | "tinybird_error" | "forbidden" | "not_found" | "service_unavailable"
  >
}

export const TINYBIRD_OPERATIONS: OperationSpecs<TinybirdOperations> = {
  queryTinybirdPipe: {
    method: "GET",
    path: "apps-runtime/tinybird/:pipe",
    decode: ({ pathParams, query }) => ({ pipe: pathParams.pipe!, params: query }),
    errors: { bad_request: 400, tinybird_error: 400, forbidden: 403, not_found: 404, service_unavailable: 503 }
  }
}

export const TINYBIRD_ROUNDTRIP_EXAMPLES: RoundtripExamples<TinybirdOperations> = {
  queryTinybirdPipe: [
    {
      run: () =>
        queryTinybirdPipe("agents__activity", {
          q: "SELECT count() FROM _",
          limit: 10,
          archived: true,
          ring: null
        }),
      expectedApiCall: {
        pipe: "agents__activity",
        params: { q: "SELECT count() FROM _", limit: "10", archived: "true" }
      },
      apiResponse: { data: [{ opens: 3 }], meta: [{ name: "opens", type: "UInt64" }], rows: 1 }
    },
    {
      label: "with an encoded pipe name",
      run: () => queryTinybirdPipe("weird name/with slash"),
      expectedApiCall: { pipe: "weird name/with slash", params: {} },
      apiResponse: { data: [], meta: [], rows: 0 }
    }
  ]
}
