import { getConstituentProperties, type ConstituentProperties } from "../constituent-properties.js"
import type { FakeOperation, OperationSpecs, RoundtripExamples } from "./http.js"

export interface ConstituentPropertyOperations {
  getConstituentProperties: FakeOperation<{ keys: string[] }, ConstituentProperties, "forbidden">
}

export const CONSTITUENT_PROPERTY_OPERATIONS: OperationSpecs<ConstituentPropertyOperations> = {
  getConstituentProperties: {
    method: "POST",
    path: "apps-runtime/constituent-properties",
    decode: (request) => ({ keys: request.body().keys }),
    errors: { forbidden: 403 }
  }
}

export const CONSTITUENT_PROPERTY_ROUNDTRIP_EXAMPLES: RoundtripExamples<ConstituentPropertyOperations> = {
  getConstituentProperties: [
    {
      run: () => getConstituentProperties(["house", "patronus"]),
      expectedApiCall: { keys: ["house", "patronus"] },
      apiResponse: { house: "Gryffindor", patronus: "otter" }
    }
  ]
}
