import { AgentExecutionStreamProtocolError, openAgentExecutionStream, readAgentExecutionEvents } from "@collegevine/trellis-app-sdk/client"

const MAX_ATTEMPT_MS = 75_000
const RETRY_LIMIT = 6
const SAVED_RESULT_TIMEOUT_MS = 15_000

function isActiveStatus(status) {
  return status === "pending" || status === "running"
}

// A history response can arrive while the stream is rendering a newer preview or result.
export function keepStreamingOutput(entry, current) {
  if (!current || !isActiveStatus(entry.output.status) || current.output.status === "pending") return entry
  return { ...entry, output: { ...entry.output, ...current.output } }
}

// Project only the response fields that belong in conversation history.
export function inputRequestSummary(request) {
  return {
    id: request.id, kind: request.kind, status: request.status,
    outcome: request.response?.outcome, tool_effect: request.tool_effect,
    continuation_execution_id: request.continuation_execution_id
  }
}

async function readStored(reader, signal) {
  if (!reader || signal.aborted) return
  try {
    return await reader(AbortSignal.any([signal, AbortSignal.timeout(SAVED_RESULT_TIMEOUT_MS)]))
  } catch {
    // A failed recovery request cannot replace the stream error or its retry budget.
  }
}

function executionOutput(execution) {
  return {
    status: execution.status, text: execution.result?.text, widgets: execution.result?.widgets,
    reason: execution.reason, ended_at: execution.ended_at
  }
}

function pause(milliseconds, signal) {
  return new Promise(resolve => {
    if (signal.aborted) return resolve()
    function done() {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, milliseconds)
    signal.addEventListener("abort", done, { once: true })
  })
}

function streamError(response, details) {
  return Object.assign(new Error(details?.message || `The agent stream returned HTTP ${response.status}.`), {
    name: "AgentStreamError",
    status: response.status,
    retryAfter: response.headers.get("Retry-After")
  })
}

/** Follow one turn. Recover durable state after terminal, a consumed cursor, or lost preview. */
export async function followAgentExecution({
  query, signal, onPreview, onInput, readExecution, readHistory, onResult
}) {
  let cursor
  let text = ""
  const tools = new Map()
  let failures = 0
  let terminal = false
  let replayExpired = false
  let renewedRejectedGrant = false

  while (!signal.aborted) {
    const started = Date.now()
    let advanced = false
    let retryAfter = 0
    let interrupted = false
    try {
      if (!terminal && !replayExpired) {
        const attempt = AbortSignal.any([signal, AbortSignal.timeout(MAX_ATTEMPT_MS)])
        const grant = await fetch("/api/stream-grant", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(query),
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: attempt
        })
        if (!grant.ok) throw streamError(grant, await grant.json().catch(() => null))

        const response = await openAgentExecutionStream(await grant.json(), {
          lastEventId: cursor,
          signal: attempt
        })
        if (response.status === 401 && !renewedRejectedGrant) {
          await response.body?.cancel().catch(() => {})
          renewedRejectedGrant = true
          continue
        }
        if (response.ok || response.status === 410) renewedRejectedGrant = false
        if (response.status === 204) {
          terminal = true
        } else if (response.status === 410) {
          await response.body?.cancel()
          replayExpired = true
        } else if (!response.ok) {
          throw streamError(response, await response.json().catch(() => null))
        } else {
          for await (const event of readAgentExecutionEvents(response.body)) {
            if (signal.aborted) return
            if (event.id && event.id === cursor) continue
            if (event.type === "output") {
              text += event.data.text
              onPreview(text, Array.from(tools.values()))
            } else if (event.type === "tool_progress") {
              tools.set(event.data.id, event.data)
              onPreview(text, Array.from(tools.values()))
            } else if (event.type === "user_input_request") {
              // A replay can contain the original request after someone has resolved it.
              await onInput()
            } else if (event.type === "terminal") {
              terminal = true
              break
            } else if (event.type === "replay_expired") {
              replayExpired = true
              break
            }
            if (event.id) {
              cursor = event.id
              advanced = true
            }
          }
        }
      }
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof AgentExecutionStreamProtocolError) throw error
      if (error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) throw error
      interrupted = true
      retryAfter = (Number(error.retryAfter ?? error.retrySeconds) || 0) * 1000
    }

    // A normal authorization rotation may contain only keepalives. A short EOF
    // or transient endpoint failure can also mean the execution already ended.
    const elapsed = Date.now() - started
    if (advanced || (!interrupted && !terminal && !replayExpired && elapsed >= 10_000)) failures = 0
    if (terminal || replayExpired || interrupted || elapsed < 10_000) {
      const execution = await readStored(readExecution, signal)
      let output = execution && executionOutput(execution)
      if (!output || (isActiveStatus(output.status) && failures >= RETRY_LIMIT)) {
        const entry = await readStored(readHistory, signal)
        output = entry?.output ?? output
      }
      if (signal.aborted) return
      if (output && !isActiveStatus(output.status)) {
        onResult(output)
        return
      }

      if (replayExpired && output) {
        await readStored(onInput, signal)
        if (signal.aborted) return
        text = ""
        tools.clear()
        onPreview(text, [])
        cursor = undefined
        replayExpired = false
      }
    }

    if (++failures > RETRY_LIMIT) {
      throw Object.assign(new Error("The agent stream was interrupted. Refresh the conversation to reconnect."), {
        name: "AgentStreamError"
      })
    }
    await pause(Math.max(Math.min(retryAfter, 30_000), Math.min(250 * 2 ** (failures - 1), 4_000)), signal)
  }
}
