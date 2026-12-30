import { request } from "./http.js"

const LLM_PATH = "apps-runtime/llm"

/** Role of an {@link LlmMessage} in a conversation. */
export type LlmRole = "system" | "user" | "assistant"

/** A single message in the conversation passed to {@link runLlmInference}. */
export interface LlmMessage {
  role: LlmRole
  content: string
}

/** Result of {@link runLlmInference}: the model's completion text. */
export interface LlmInferenceResult {
  text: string
}

/**
 * Run a single LLM inference and return the completion text. Server-only.
 *
 * The model is chosen server-side; the app cannot pick it. Calls are stateless,
 * so to continue a conversation resend the full prior `messages` array plus the
 * new turn. Email addresses and phone numbers in `user` messages are redacted
 * before the model sees them. Usage is metered to the school that owns the
 * deployment.
 *
 * To send images or PDFs, upload them first with {@link uploadFile} and pass the
 * returned ids as `uploadIds`.
 *
 * @param messages - The conversation. Each `content` must be a non-empty string.
 * @param uploadIds - Ids returned by {@link uploadFile} for multimodal input.
 * @throws {@link TrellisAppApiError} with status:
 * - 400 `bad_request`: `messages` is empty or malformed, or `uploadIds` is
 *   malformed.
 * - 400 `input_too_large`: the messages' content adds up to over 100,000
 *   characters.
 * - 400 `upload_not_found`: an id is not one of the deployment's uploads.
 * - 400 `file_too_large`: the files add up to over 24MB.
 * - 403 `forbidden`: the signed-in user has no role at the school.
 * - 429 `llm_rate_limited`: the model provider's rate limit.
 * - 500 `llm_error`: the model failed to answer.
 * - 503 `service_unavailable`: the platform can't check permissions right now.
 *
 * @example
 * ```ts
 * const { text } = await runLlmInference([
 *   { role: "system", content: "You summarize text in one sentence." },
 *   { role: "user", content: "..." }
 * ])
 * ```
 */
export async function runLlmInference(
  messages: LlmMessage[],
  uploadIds: string[] = []
): Promise<LlmInferenceResult> {
  return request<LlmInferenceResult>(LLM_PATH, {
    method: "POST",
    body: { messages, upload_ids: uploadIds }
  })
}
