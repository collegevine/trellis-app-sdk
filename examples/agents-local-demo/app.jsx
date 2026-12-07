import { createRoot } from "react-dom/client"
import { AgentChat } from "@collegevine/trellis-app-sdk/agent-ui"
import { uploadDemoAttachment } from "../shared/agent-input-attachment.mjs"
import { followAgentExecution, inputRequestSummary, keepStreamingOutput } from "../shared/agent-execution-stream.mjs"

const localKey = "trellis-admin-demo-conversations-v2"
const pageSize = 15
const workflows = [
  { prompt: "Run the admin MCP connector check", description: "Check the synthetic reads from all six admin MCP connectors.", requiresMcp: true },
  { prompt: "Show the seeded record", description: "Read a synthetic record through protected MCP.", requiresMcp: true },
  { prompt: "Ask me which campus to use", description: "Answer a question and resume the turn." },
  { prompt: "Compare enrollment conversion across campuses", description: "Compare the synthetic campus figures or stop the turn while it runs." }
]
const agent = { name: "Local Trellis Admin", avatar: "✳" }
const views = new Map()
const storage = readStorage()
const root = createRoot(document.getElementById("app"))
let sidebarOpen = false
let ready = false
let mcpEnabled = false

function readStorage() {
  try {
    const saved = JSON.parse(localStorage.getItem(localKey))
    if (Array.isArray(saved?.conversations)) return saved
  } catch {
    // Keep the current tab usable when local storage is disabled.
  }
  return { selected: "", conversations: [] }
}

function persist() {
  try {
    localStorage.setItem(localKey, JSON.stringify(storage))
  } catch {
    // The current browser session still has the conversation list in memory.
  }
}

function openView(record) {
  if (!views.has(record.id)) {
    views.set(record.id, {
      record,
      entries: [],
      requests: [],
      retry: null,
      streams: new Map(),
      resolvedInputs: new Set(),
      nextBefore: "",
      paged: false,
      busy: false,
      refreshing: null,
      historyLoaded: !record.historyId,
      version: 0,
      error: "",
      refreshError: ""
    })
  }
  return views.get(record.id)
}

function newConversation() {
  const record = { id: crypto.randomUUID(), title: "New conversation", historyId: "", closed: false }
  storage.conversations.unshift(record)
  selectConversation(record)
}

function selectConversation(record) {
  if (storage.selected !== record.id) stopStreams(currentView())
  storage.selected = record.id
  persist()
  sidebarOpen = false
  const view = openView(record)
  render()
  if (record.historyId) void refresh(view)
}

function currentView() {
  return views.get(storage.selected)
}

class DemoApiError extends Error {
  constructor(response, body) {
    super(body?.message || body?.error || `Request failed (${response.status}).`)
    this.status = response.status
    this.retryAfter = response.headers.get("Retry-After")
  }
}

async function api(path, { query: params, body, signal } = {}) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== "") query.set(key, value)
  }
  const suffix = query.size ? `?${query}` : ""
  const headers = { Accept: "application/json" }
  if (body) headers["Content-Type"] = "application/json"
  const response = await fetch(`/api/${path}${suffix}`, {
    method: body ? "POST" : "GET",
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal,
    cache: "no-store"
  })
  if (response.status === 204) return undefined
  const result = await response.json().catch(() => null)
  if (!response.ok) throw new DemoApiError(response, result)
  if (!result) throw new Error("The local server returned an unreadable response.")
  return result
}

function scoped(view, fields = {}) {
  return { conversationId: view.record.id, historyId: view.record.historyId, ...fields }
}

function errorText(error) {
  if (error.status === 429) {
    const delay = Number(error.retryAfter)
    return `The agent is busy. ${delay > 0 ? `Try again in ${delay} seconds.` : "Try again shortly."}`
  }
  if (error instanceof TypeError) return "Can’t reach the local server. Check that it’s running, then try again."
  return error.message || "The request failed."
}

function isActive(entry) {
  return entry?.output.status === "pending" || entry?.output.status === "running"
}

function activeEntry(view) {
  return view.entries.find(isActive)
}

function mergePage(view, page) {
  if (view.record.historyId && view.record.historyId !== page.history_id) stopStreams(view)
  const current = new Map(view.entries.map(entry => [entry.id, entry]))
  const entries = page.entries.map(entry => keepStreamingOutput(entry, current.get(entry.id)))
  const newIds = new Set(entries.map(({ id }) => id))
  view.entries = [...entries, ...view.entries.filter(({ id }) => !newIds.has(id))]
  if (!view.paged) view.nextBefore = page.next_before ?? ""
  view.record.historyId = page.history_id
  view.record.closed = Boolean(page.closed_at)
  if (view.record.title === "New conversation" && view.entries.length) {
    view.record.title = createTitle(view.entries.at(-1).event.text)
  }
  persist()
}

async function loadRequests(view, summaries) {
  const allowed = new Set(summaries.map(({ id }) => id))
  const executions = [...new Set(summaries.map(({ execution_id }) => execution_id))]
  const batches = await Promise.all(executions.map(async (executionId) => {
    const requests = await api("input", { query: scoped(view, { executionId }) })
    return requests
      .filter((request) => request.status === "pending" && allowed.has(request.id))
      .map((request) => ({ executionId, request }))
  }))
  return batches.flat()
}

function stopStreams(view) {
  if (!view) return
  for (const controller of view.streams.values()) controller.abort()
  view.streams.clear()
}

function followTurn(view, executionId) {
  if (currentView() !== view || view.record.closed || view.streams.has(executionId)) return
  const historyId = view.record.historyId
  const controller = new AbortController()
  const { signal } = controller
  const query = scoped(view, { executionId })
  const isCurrent = () => !signal.aborted && view.record.historyId === historyId && !view.record.closed
  function updateOutput(output) {
    if (!isCurrent()) return
    view.entries = view.entries.map(entry => entry.id === executionId ? {
      ...entry, output: { ...entry.output, ...output }
    } : entry)
    render()
  }
  view.streams.set(executionId, controller)
  void followAgentExecution({
    query,
    signal,
    onPreview: (text, tools) => updateOutput({ status: "running", text, tools }),
    onInput: async (requestSignal = signal) => {
      const details = await api("input", { query, signal: requestSignal })
      if (!isCurrent()) return
      view.requests = [...view.requests.filter(item => item.executionId !== executionId),
        ...details.filter(request => request.status === "pending" && !view.resolvedInputs.has(request.id))
          .map(request => ({ executionId, request }))]
      render()
    },
    readExecution: requestSignal => api("execution", { query, signal: requestSignal }),
    readHistory: async requestSignal => {
      const page = await api("history", {
        query: { conversationId: query.conversationId, historyId, limit: pageSize }, signal: requestSignal
      })
      return page.history_id === historyId ? page.entries.find(entry => entry.id === executionId) : undefined
    },
    onResult: output => {
      if (!isCurrent()) return
      view.refreshError = ""
      updateOutput({ text: undefined, tools: undefined, ...output })
      void refresh(view)
    }
  }).catch(error => {
    if (isCurrent()) {
      view.refreshError = errorText(error)
      render()
    }
  }).finally(() => {
    if (view.streams.get(executionId) === controller) view.streams.delete(executionId)
  })
}

async function refresh(view) {
  const version = view.version
  if (view.refreshing === version) return
  view.refreshing = version
  try {
    const page = await api("history", { query: scoped(view, { limit: pageSize }) })
    if (view.version !== version) return
    mergePage(view, page)
    const previousRequests = view.requests
    const requests = view.record.closed ? [] : await loadRequests(view, page.pending_input_requests ?? [])
    if (view.version !== version) return
    if (view.requests === previousRequests) {
      view.requests = requests.filter(({ request }) => !view.resolvedInputs.has(request.id))
    }
    view.refreshError = ""
  } catch (error) {
    if (view.version !== version) return
    view.refreshError = error.status !== 404 || view.record.historyId ? errorText(error) : ""
  } finally {
    if (view.refreshing === version) {
      view.refreshing = null
      view.historyLoaded = true
    }
    if (view.version === version) {
      if (view.record.closed) stopStreams(view)
      else view.entries.filter(isActive).forEach(entry => followTurn(view, entry.id))
    }
    render()
  }
}

async function perform(view, action) {
  if (view.busy) throw new Error("Wait for the current action to finish.")
  view.busy = true
  view.error = ""
  view.version++
  render()
  try {
    await action()
  } catch (error) {
    view.error = errorText(error)
    throw error
  } finally {
    view.busy = false
    render()
  }
}

function createTitle(text) {
  const words = text?.replace(/\s+/g, " ").trim()
  if (!words) return "Agent conversation"
  return words.length > 54 ? `${words.slice(0, 52).trimEnd()}…` : words
}

function queuedEntry(id, acceptedAt, text, kind = "app-request") {
  return {
    id,
    accepted_at: acceptedAt,
    event: { id, kind, text },
    output: { status: "pending" }
  }
}

async function submit(view, text, attachments = []) {
  if (!text || view.record.closed || !view.historyLoaded || activeEntry(view)) {
    throw new Error("This conversation can't accept a message right now.")
  }
  await perform(view, async () => {
    const attachmentIds = attachments.map(({ id }) => id)
    const fingerprint = JSON.stringify([text, attachmentIds])
    if (view.retry?.fingerprint !== fingerprint) view.retry = { fingerprint, key: crypto.randomUUID() }
    const receipt = await api("submit", { body: {
      conversationId: view.record.id,
      text,
      attachmentIds,
      idempotencyKey: view.retry.key
    } })
    if (view.record.historyId && view.record.historyId !== receipt.history_id) {
      stopStreams(view)
      view.entries = []
      view.requests = []
      view.nextBefore = ""
      view.paged = false
    }
    view.record.historyId = receipt.history_id
    const entry = queuedEntry(receipt.id, receipt.accepted_at, text)
    if (attachments.length > 0) entry.event.attachments = attachments
    view.entries = [
      entry,
      ...view.entries.filter(({ id }) => id !== receipt.id)
    ]
    if (view.record.title === "New conversation") view.record.title = createTitle(text)
    view.retry = null
    persist()
    render()
    followTurn(view, receipt.id)
  })
}

function respond(view, executionId, requestId, response) {
  return perform(view, async () => {
    const resolved = await api("respond", { body: scoped(view, { executionId, requestId, response }) })
    view.resolvedInputs.add(requestId)
    view.requests = view.requests.filter(({ request }) => request.id !== requestId)
    const continuation = resolved.continuation_execution_id
    if (continuation && !view.entries.some(({ id }) => id === continuation)) {
      const entry = queuedEntry(continuation, new Date().toISOString(), "", "user-input-response")
      entry.event.input_request = inputRequestSummary(resolved)
      view.entries = [entry, ...view.entries]
      followTurn(view, continuation)
    }
  })
}

function resubmit(view, source, input) {
  return perform(view, async () => {
    const fingerprint = JSON.stringify([source.id, input.mode, input.text])
    if (view.retry?.fingerprint !== fingerprint) view.retry = { fingerprint, key: crypto.randomUUID() }
    const receipt = await api("resubmit", { body: scoped(view, {
      ...input, executionId: source.id, idempotencyKey: view.retry.key
    }) })
    const entry = queuedEntry(receipt.id, receipt.accepted_at, input.text ?? source.event.text)
    entry.event.attachments = source.event.attachments
    entry.event.resubmission = { source_execution_id: source.id, mode: input.mode }
    view.entries = [entry, ...view.entries.filter(({ id }) => id !== receipt.id)]
    view.retry = null
    followTurn(view, receipt.id)
  })
}

function loadEarlier(view) {
  return perform(view, async () => {
    const page = await api("history", { query: scoped(view, { before: view.nextBefore, limit: pageSize }) })
    const existing = new Set(view.entries.map(({ id }) => id))
    view.entries = [...view.entries, ...page.entries.filter(({ id }) => !existing.has(id))]
    view.nextBefore = page.next_before ?? ""
    view.paged = true
  })
}

function cancel(view, executionId) {
  return perform(view, async () => {
    await api("cancel", { body: scoped(view, { executionId }) })
    followTurn(view, executionId)
  })
}

function close(view) {
  return perform(view, async () => {
    await api("close", { body: scoped(view) })
    view.record.closed = true
    stopStreams(view)
    view.requests = []
    persist()
    await refresh(view)
  })
}

function ConversationPane({ view, selected }) {
  const { record } = view
  const sendDisabled = view.busy || !view.historyLoaded
  const shortcuts = view.entries.length > 0 && !record.closed
  const availableWorkflows = workflows.filter(({ requiresMcp }) => mcpEnabled || !requiresMcp)
  return (
    <div className="conversation-pane" hidden={!selected}>
      {shortcuts && (
        <div className="quick-actions" aria-label="Try a workflow">
          {availableWorkflows.map(({ prompt, description }) => (
            <button
              className="trellis-agent-button"
              key={prompt}
              type="button"
              title={description}
              disabled={sendDisabled || Boolean(activeEntry(view))}
              onClick={() => void submit(view, prompt).catch(() => {})}
            >
              {prompt}
            </button>
          ))}
        </div>
      )}
      <AgentChat
        key={record.id}
        agent={agent}
        entries={view.entries.toReversed()}
        inputRequests={view.requests}
        artifactHref={artifact => `/api/artifact?${new URLSearchParams(scoped(view, { artifactId: artifact.id }))}`}
        closed={record.closed}
        error={view.error || view.refreshError}
        sendDisabled={sendDisabled}
        suggestions={availableWorkflows.map(({ prompt }) => prompt)}
        emptyState={!view.historyLoaded ? "Loading conversation…" : (
          <div className="welcome">
            <h3>Try an agent conversation</h3>
            <p>{mcpEnabled
              ? "Check the admin MCP connectors, answer an agent question, or compare enrollment across campuses."
              : "Answer an agent question or compare enrollment across campuses."}</p>
          </div>
        )}
        onSend={(text, attachments) => submit(view, text, attachments)}
        onResubmit={record.historyId ? (entry, input) => resubmit(view, entry, input) : undefined}
        uploadAttachment={(file) => uploadDemoAttachment(record.id, file)}
        onCancel={(executionId) => cancel(view, executionId)}
        onLoadEarlier={view.nextBefore ? () => loadEarlier(view) : undefined}
        onClose={record.historyId ? () => close(view) : undefined}
        onRespond={(executionId, requestId, response) => respond(view, executionId, requestId, response)}
      />
    </div>
  )
}

function Workspace({ view }) {
  const { record } = view
  function toggleSidebar() {
    sidebarOpen = !sidebarOpen
    render()
  }
  function refreshHistory() {
    view.error = ""
    render()
    void refresh(view)
  }
  return (
    <div className="workspace">
      <aside className="sidebar" id="sidebar" data-open={sidebarOpen} aria-label="Conversation navigation">
        <a className="wordmark" href="/" aria-label="Trellis Agent Demo home">
          <span className="wordmark-icon" aria-hidden="true" />
          <span>Trellis<span className="wordmark-caption">Agent demo</span></span>
        </a>
        <button className="button new-button" type="button" onClick={newConversation}>
          <span aria-hidden="true">+</span> New conversation
        </button>
        <div className="conversations">
          <h2>Conversations</h2>
          <nav id="conversation-list" aria-label="Saved conversations">
            {storage.conversations.map((saved) => (
              <button key={saved.id} type="button" className="conversation-link" aria-current={saved.id === record.id} onClick={() => selectConversation(saved)}>
                <span>{saved.title}</span>
              </button>
            ))}
          </nav>
        </div>
        <div className="environment">
          <span className="environment-dot" data-ready={ready} aria-hidden="true" />
          <div><strong>Local pilot</strong><p>Live model · Synthetic records</p></div>
        </div>
      </aside>
      <main className="main-pane">
        <header className="chat-header">
          <div className="header-title">
            <button className="icon-button sidebar-toggle" type="button" aria-label="Toggle conversations" aria-expanded={sidebarOpen} aria-controls="sidebar" onClick={toggleSidebar}>
              <span aria-hidden="true">☰</span>
            </button>
            <h1>{record.title}</h1>
          </div>
          <button className="icon-button" type="button" title="Refresh history" aria-label="Refresh history" disabled={view.busy || !record.historyId} onClick={refreshHistory}>
            <span aria-hidden="true">↻</span>
          </button>
        </header>
        {[...views.values()].map((savedView) => (
          <ConversationPane key={savedView.record.id} view={savedView} selected={savedView === view} />
        ))}
      </main>
    </div>
  )
}

function render() {
  root.render(<Workspace view={currentView()} />)
}

const selected = storage.conversations.find(({ id }) => id === storage.selected)
if (selected) selectConversation(selected)
else newConversation()

void api("health").then(({ ok, mcp_enabled }) => {
  ready = Boolean(ok)
  mcpEnabled = mcp_enabled === true
  render()
}).catch(() => {})
