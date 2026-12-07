import { useEffect, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import MarkdownIt from "markdown-it"
import { AgentChat } from "@collegevine/trellis-app-sdk/agent-ui"
import { uploadDemoAttachment } from "../shared/agent-input-attachment.mjs"
import { followAgentExecution, inputRequestSummary, keepStreamingOutput } from "../shared/agent-execution-stream.mjs"

import { MAX_ENROLLMENT_MESSAGE_LENGTH } from "./chat-policy.mjs"

const storageKey = "trellis-enrollment-admin-agent-chat-v2"
const suggestions = [
  "How are applications tracking?",
  "Where are we losing applicants?",
  "Which campus needs attention?"
]
const aidAnalysisSuggestion = "Where should North Campus focus next cycle?"
const agent = { name: "Enrollment assistant", avatar: "✳" }
const markdown = new MarkdownIt({ html: false }).disable("image")

// Markdown table alignment is optional and the demo disallows inline styles.
for (const rule of ["th_open", "td_open"]) {
  markdown.renderer.rules[rule] = (tokens, index, options, _environment, renderer) => {
    const cell = tokens[index]
    cell.attrs = cell.attrs?.filter(([name]) => name !== "style") ?? null
    return renderer.renderToken(tokens, index, options)
  }
}

function readContext() {
  const term = document.getElementById("term-select")
  const campus = document.getElementById("campus-select")
  return {
    termId: term.value || "fall-2026",
    campusId: campus.value || "all",
    termName: term.selectedOptions[0]?.label || "Fall 2026",
    campusName: campus.selectedOptions[0]?.label || "All campuses"
  }
}

function viewName({ termName, campusName }) {
  return `${termName} · ${campusName}`
}

function newChat() {
  return { id: crypto.randomUUID(), historyId: "" }
}

function readChat() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey))
    if (typeof saved?.id === "string" && saved.id && typeof saved.historyId === "string") return saved
  } catch {
    // Keep the current tab usable when storage is disabled.
  }
  return newChat()
}

function saveChat(id, historyId) {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ id, historyId }))
  } catch {
    // The current conversation still works without storage.
  }
}

class ApiError extends Error {
  constructor(response, details) {
    super(details?.message || `The local assistant returned HTTP ${response.status}.`)
    this.status = response.status
    this.retrySeconds = Number(response.headers.get("Retry-After")) || 0
  }
}

async function callApi(signal, route, { query, body } = {}) {
  const suffix = query ? `?${new URLSearchParams(query)}` : ""
  const response = await fetch(`/api/${route}${suffix}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  })
  if (response.status === 204) return
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(response, data)
  if (!data) throw new Error("The local assistant returned an unreadable reply.")
  return data
}

function errorText(cause) {
  if (cause.retrySeconds > 0) return `${cause.message} Retry in ${cause.retrySeconds} seconds.`
  if (cause instanceof ApiError) return cause.message
  if (cause.name === "AgentStreamError" || cause.name === "AgentExecutionStreamProtocolError") return cause.message
  if (cause.name === "TimeoutError") return "The local assistant took too long to respond. Try again."
  return "Couldn’t reach the local assistant. Check that the demo is running and try again."
}

function isActive({ output }) {
  return output.status === "pending" || output.status === "running"
}

function queuedEntry(id, accepted_at, event) {
  return { id, accepted_at, event: { id, ...event }, output: { status: "pending" } }
}

function renderEvent(text, { event }) {
  return <><p>{text}</p>{event.enrollmentScope && <small className="ea-turn-scope">{event.enrollmentScope}</small>}</>
}

function renderReply(text) {
  return <div className="ea-reply" dangerouslySetInnerHTML={{ __html: markdown.render(text) }} />
}

function EnrollmentAssistant() {
  const [context, setContext] = useState(readContext)
  const [chat, setChat] = useState(readChat)
  const [mcpEnabled, setMcpEnabled] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const update = ({ detail }) => setContext(detail)
    document.addEventListener("enrollment:context", update)
    setContext(readContext())
    void callApi(controller.signal, "health").then(({ mcp_enabled }) => {
      if (!controller.signal.aborted) setMcpEnabled(mcp_enabled === true)
    }).catch(() => {})
    return () => {
      controller.abort()
      document.removeEventListener("enrollment:context", update)
    }
  }, [])

  function beginNewChat() {
    const next = newChat()
    saveChat(next.id, next.historyId)
    setChat(next)
    requestAnimationFrame(() => document.querySelector("#agent-panel .trellis-agent-composer textarea")?.focus())
  }

  return (
    <>
      <div className="ea-context-area">
        <div className="ea-context" aria-live="polite">
          Current view <strong className="ea-context-value">{viewName(context)}</strong>
        </div>
        <button type="button" className="trellis-agent-button" onClick={beginNewChat}>New chat</button>
      </div>
      <EnrollmentConversation key={chat.id} chat={chat} context={context} mcpEnabled={mcpEnabled} />
      <p className="ea-demo-note">Synthetic data · Live model</p>
    </>
  )
}

function EnrollmentConversation({ chat, context, mcpEnabled }) {
  const [state, setState] = useState(() => ({
    historyId: chat.historyId,
    entries: [],
    requests: [],
    before: "",
    closed: false,
    error: "",
    streamError: "",
    busy: Boolean(chat.historyId)
  }))
  const latest = useRef(state)
  const lifetime = useRef(null)
  const retry = useRef(null)
  const streams = useRef(new Map())
  const resolved = useRef(new Set())

  function update(patch) {
    const next = { ...latest.current, ...patch }
    latest.current = next
    setState(next)
  }

  function scope(historyId, fields = {}) {
    return { conversationId: chat.id, historyId, ...fields }
  }

  async function inputDetails(signal, historyId, executionId) {
    const requests = await callApi(signal, "input", { query: scope(historyId, { executionId }) })
    return requests.filter(({ status }) => status === "pending").map(request => ({ executionId, request }))
  }

  function current(signal, historyId) {
    return !signal.aborted && latest.current.historyId === historyId
  }

  function replaceInputs(executionId, details) {
    return [
      ...latest.current.requests.filter(input => input.executionId !== executionId),
      ...details.filter(({ request }) => !resolved.current.has(request.id))
    ]
  }

  function followTurn(signal, historyId, executionId) {
    const key = `${historyId}/${executionId}`
    if (streams.current.has(key) || latest.current.closed) return
    const controller = new AbortController()
    const streamSignal = AbortSignal.any([signal, controller.signal])
    const query = scope(historyId, { executionId })
    function updateOutput(output) {
      if (!current(streamSignal, historyId) || latest.current.closed) return
      update({ entries: latest.current.entries.map(entry => entry.id === executionId ? {
        ...entry, output: { ...entry.output, ...output }
      } : entry) })
    }
    streams.current.set(key, controller)
    void followAgentExecution({
      query,
      signal: streamSignal,
      onPreview: (text, tools) => updateOutput({ status: "running", text, tools }),
      onInput: async (requestSignal = streamSignal) => {
        const details = await inputDetails(requestSignal, historyId, executionId)
        if (current(streamSignal, historyId) && !latest.current.closed) {
          update({ requests: replaceInputs(executionId, details) })
        }
      },
      readExecution: requestSignal => callApi(requestSignal, "execution", { query }),
      readHistory: async requestSignal => {
        const page = await callApi(requestSignal, "history", { query: scope(historyId, { limit: 12 }) })
        return page.history_id === historyId ? page.entries.find(entry => entry.id === executionId) : undefined
      },
      onResult: output => {
        if (!current(streamSignal, historyId) || latest.current.closed) return
        update({ streamError: "" })
        updateOutput({ text: undefined, tools: undefined, ...output })
        void loadHistory(signal, undefined, true).catch(cause => {
          if (current(signal, historyId)) update({ error: errorText(cause) })
        })
      }
    }).catch(cause => {
      if (current(streamSignal, historyId)) update({ streamError: errorText(cause) })
    }).finally(() => {
      if (streams.current.get(key) === controller) streams.current.delete(key)
    })
  }

  function stopStreams() {
    for (const controller of streams.current.values()) controller.abort()
    streams.current.clear()
  }

  async function loadHistory(signal, before, keepPages = false) {
    const historyId = latest.current.historyId
    const page = await callApi(signal, "history", { query: scope(historyId, { limit: 12, ...(before ? { before } : {}) }) })
    if (!current(signal, historyId)) return
    const displayed = new Map(latest.current.entries.map(entry => [entry.id, entry]))
    const loaded = [...page.entries].reverse().map(entry => keepStreamingOutput(entry, displayed.get(entry.id)))
    const seen = new Set(loaded.map(({ id }) => id))
    const remaining = latest.current.entries.filter(({ id }) => !seen.has(id))
    const entries = before ? [...loaded, ...remaining] : keepPages ? [...remaining, ...loaded] : loaded
    const closed = Boolean(page.closed_at)
    if (closed || (historyId && historyId !== page.history_id)) stopStreams()
    update({ entries, before: keepPages ? latest.current.before : page.next_before || "", historyId: page.history_id, closed })
    if (closed) return
    const pending = page.pending_input_requests ?? []
    const wanted = new Set(pending.map(({ id }) => id))
    const executionIds = [...new Set(pending.map(({ execution_id }) => execution_id))]
    const previousRequests = latest.current.requests
    try {
      const groups = await Promise.all(executionIds.map(id => inputDetails(signal, page.history_id, id)))
      if (!current(signal, page.history_id)) return
      if (latest.current.requests === previousRequests) {
        update({ requests: groups.flat().filter(({ request }) => wanted.has(request.id) && !resolved.current.has(request.id)) })
      }
    } finally {
      if (current(signal, page.history_id)) {
        for (const entry of latest.current.entries.filter(isActive)) followTurn(signal, page.history_id, entry.id)
      }
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    if (chat.historyId) {
      void loadHistory(controller.signal).catch(cause => {
        if (!controller.signal.aborted) update({ error: errorText(cause) })
      }).finally(() => {
        if (!controller.signal.aborted) update({ busy: false })
      })
    }
    return () => {
      controller.abort()
      stopStreams()
    }
  }, [chat.id, chat.historyId])

  async function perform(action) {
    const signal = lifetime.current?.signal
    if (!signal || signal.aborted || latest.current.busy) throw new Error("The conversation is busy.")
    update({ busy: true, error: "" })
    try {
      await action(signal)
    } catch (cause) {
      if (!signal.aborted) update({ error: errorText(cause) })
      throw cause
    } finally {
      if (!signal.aborted) update({ busy: false })
    }
  }

  function send(text, attachments = []) {
    return perform(async signal => {
      const context = readContext()
      const { termId, campusId } = context
      const attachmentIds = attachments.map(({ id }) => id)
      const fingerprint = JSON.stringify([text, termId, campusId, attachmentIds])
      if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() }
      const receipt = await callApi(signal, "submit", { body: {
        conversationId: chat.id, idempotencyKey: retry.current.key, text, termId, campusId, attachmentIds
      } })
      if (signal.aborted) return
      const rebound = latest.current.historyId && latest.current.historyId !== receipt.history_id
      if (rebound) stopStreams()
      const entries = rebound ? [] : latest.current.entries.filter(entry => entry.id !== receipt.id)
      const entry = queuedEntry(receipt.id, receipt.accepted_at, { kind: "app-request", text, enrollmentScope: viewName(context) })
      if (attachments.length > 0) entry.event.attachments = attachments
      update({
        historyId: receipt.history_id,
        entries: [...entries, entry],
        requests: rebound ? [] : latest.current.requests,
        before: rebound ? "" : latest.current.before
      })
      retry.current = null
      saveChat(chat.id, receipt.history_id)
      followTurn(signal, receipt.history_id, receipt.id)
    })
  }

  function close() {
    return perform(async signal => {
      const historyId = latest.current.historyId
      await callApi(signal, "close", { body: scope(historyId) })
      if (!current(signal, historyId)) return
      stopStreams()
      update({ closed: true, requests: [] })
      if (latest.current.entries.some(isActive)) await loadHistory(signal, undefined, true)
    })
  }

  function resubmit(source, input) {
    return perform(async signal => {
      const historyId = latest.current.historyId
      const context = input.mode === "edit" ? readContext() : {}
      const fingerprint = JSON.stringify([source.id, input.mode, input.text, context.termId, context.campusId])
      if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() }
      const receipt = await callApi(signal, "resubmit", { body: scope(historyId, {
        ...input, ...context, executionId: source.id, idempotencyKey: retry.current.key
      }) })
      if (!current(signal, historyId)) return
      const entry = queuedEntry(receipt.id, receipt.accepted_at, {
        kind: "app-request",
        text: input.text ?? source.event.text,
        attachments: source.event.attachments,
        enrollmentScope: input.mode === "edit" ? viewName(context) : source.event.enrollmentScope,
        resubmission: { source_execution_id: source.id, mode: input.mode }
      })
      update({ entries: [...latest.current.entries.filter(({ id }) => id !== receipt.id), entry] })
      retry.current = null
      followTurn(signal, historyId, receipt.id)
    })
  }

  function respond(executionId, requestId, response) {
    return perform(async signal => {
      const historyId = latest.current.historyId
      const result = await callApi(signal, "respond", { body: scope(historyId, { executionId, requestId, response }) })
      if (!current(signal, historyId)) return
      resolved.current.add(requestId)
      update({ requests: latest.current.requests.filter(({ request }) => request.id !== requestId) })
      const continuation = result.continuation_execution_id
      if (continuation && !latest.current.entries.some(({ id }) => id === continuation)) {
        const entry = queuedEntry(continuation, new Date().toISOString(), {
          kind: "user-input-response",
          input_request: inputRequestSummary(result)
        })
        update({ entries: [...latest.current.entries, entry] })
        followTurn(signal, historyId, continuation)
      }
    })
  }

  function cancel(executionId) {
    return perform(async signal => {
      const historyId = latest.current.historyId
      await callApi(signal, "cancel", { body: scope(historyId, { executionId }) })
      if (current(signal, historyId)) followTurn(signal, historyId, executionId)
    })
  }

  return (
    <AgentChat
      className="ea-chat"
      agent={agent}
      entries={state.entries}
      renderEvent={renderEvent}
      renderReply={renderReply}
      artifactHref={artifact => `/api/artifact?${new URLSearchParams(scope(state.historyId, { artifactId: artifact.id }))}`}
      emptyState={state.busy && state.historyId ? "Loading conversation…" : "Ask about application trends, funnel drop-off, or campus performance."}
      inputRequests={state.requests}
      suggestions={mcpEnabled && context.termId === "fall-2025" && context.campusId === "north"
        ? [aidAnalysisSuggestion, ...suggestions]
        : suggestions}
      sendDisabled={state.busy}
      maxMessageLength={MAX_ENROLLMENT_MESSAGE_LENGTH}
      closed={state.closed}
      error={state.error || state.streamError}
      onSend={send}
      onResubmit={state.historyId ? resubmit : undefined}
      uploadAttachment={(file) => uploadDemoAttachment(chat.id, file, lifetime.current?.signal)}
      onCancel={cancel}
      onClose={state.historyId ? close : undefined}
      onLoadEarlier={state.before ? () => perform(signal => loadHistory(signal, state.before)) : undefined}
      onRespond={respond}
    />
  )
}

createRoot(document.getElementById("agent-panel")).render(<EnrollmentAssistant />)
