import { runLlmInference, type LlmInferenceResult, type LlmMessage } from "../llm.js"
import type { FakeOperation, OperationSpecs, RoundtripExamples } from "./http.js"

export interface LlmOperations {
  runLlmInference: FakeOperation<
    { messages: LlmMessage[]; uploadIds: string[] },
    LlmInferenceResult,
    | "bad_request"
    | "input_too_large"
    | "upload_not_found"
    | "file_too_large"
    | "llm_rate_limited"
    | "llm_error"
    | "forbidden"
    | "service_unavailable"
  >
}

export const LLM_OPERATIONS: OperationSpecs<LlmOperations> = {
  runLlmInference: {
    method: "POST",
    path: "apps-runtime/llm",
    decode: (request) => {
      const { messages, upload_ids } = request.body()
      return { messages, uploadIds: upload_ids }
    },
    errors: {
      bad_request: 400,
      input_too_large: 400,
      upload_not_found: 400,
      file_too_large: 400,
      forbidden: 403,
      llm_rate_limited: 429,
      llm_error: 500,
      service_unavailable: 503
    }
  }
}

const MESSAGES: LlmMessage[] = [{ role: "user", content: "Who carries the Ring?" }]

export const LLM_ROUNDTRIP_EXAMPLES: RoundtripExamples<LlmOperations> = {
  runLlmInference: [
    {
      run: () => runLlmInference(MESSAGES, ["upl_1"]),
      expectedApiCall: { messages: MESSAGES, uploadIds: ["upl_1"] },
      apiResponse: { text: "Frodo carries the Ring." }
    },
    {
      label: "without uploads",
      run: () => runLlmInference(MESSAGES),
      expectedApiCall: { messages: MESSAGES, uploadIds: [] },
      apiResponse: { text: "Frodo carries the Ring." }
    }
  ]
}
