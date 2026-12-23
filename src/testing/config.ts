import { getAppConfig } from "../config.js"
import type { FakeOperation, OperationSpecs, RoundtripExamples } from "./http.js"

export interface ConfigOperations {
  getAppConfig: FakeOperation<Record<string, never>, Record<string, string>, never>
}

export const CONFIG_OPERATIONS: OperationSpecs<ConfigOperations> = {
  getAppConfig: {
    method: "GET",
    path: "apps-runtime/config-values",
    decode: () => ({}),
    errors: {}
  }
}

export const CONFIG_ROUNDTRIP_EXAMPLES: RoundtripExamples<ConfigOperations> = {
  getAppConfig: [{ run: () => getAppConfig(), expectedApiCall: {}, apiResponse: { HOUSE: "Ravenclaw" } }]
}
