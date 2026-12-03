const find = (id) => document.getElementById(id)
const ui = {
  sidebar: find("sidebar"),
  sidebarToggle: find("toggle-sidebar"),
  conversationList: find("conversation-list"),
  title: find("conversation-title"),
  status: find("conversation-status"),
  refresh: find("refresh-history"),
  close: find("close-conversation"),
  scroll: find("chat-scroll"),
  welcome: find("welcome"),
  historyControls: find("history-controls"),
  loadOlder: find("load-older"),
  transcript: find("transcript"),
  requests: find("input-requests"),
  error: find("error-message"),
  closed: find("closed-message"),
  quickActions: find("quick-actions"),
  composer: find("composer"),
  message: find("message"),
  send: find("send-message"),
  cancel: find("cancel-turn")
}

const localKey = "trellis-agent-demo-conversations-v1"
const pageSize = 15
const statusLabels = { pending: "Queued", running: "Working…", failed: "Execution failed", canceled: "Canceled" }
const views = new Map()
let storage = readStorage()
let renderedConversation = ""
let renderedEntries = ""
let renderedRequests = ""
let renderedNavigation = ""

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

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function button(label, className, onClick) {
  const node = element("button", className, label)
  node.type = "button"
  node.addEventListener("click", onClick)
  return node
}

function openView(record) {
  if (!views.has(record.id)) {
    views.set(record.id, {
      record,
      entries: [],
      requests: [],
      requestDrafts: new Map(),
      draft: "",
      retry: null,
      focusExecutionId: "",
      nextBefore: "",
      paged: false,
      busy: false,
      refreshing: null,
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
  return selectConversation(record)
}

function selectConversation(record) {
  storage.selected = record.id
  persist()
  const view = openView(record)
  setSidebar(false)
  ui.message.value = view.draft
  render(view)
  scrollToEnd()
  if (record.historyId) void refresh(view)
  return view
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

async function api(path, options = {}) {
  const method = options.body ? "POST" : "GET"
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(options.query || {})) {
    if (value !== undefined && value !== "") query.set(key, value)
  }
  const suffix = query.size ? `?${query}` : ""
  const headers = { Accept: "application/json" }
  if (options.body) headers["Content-Type"] = "application/json"
  const response = await fetch(`/api/${path}${suffix}`, {
    method,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    cache: "no-store"
  })
  if (response.status === 204) return undefined
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new DemoApiError(response, body)
  if (!body) throw new Error("The local server returned an unreadable response.")
  return body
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
  const newIds = new Set(page.entries.map(({ id }) => id))
  view.entries = [...page.entries, ...view.entries.filter(({ id }) => !newIds.has(id))]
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
      .map((request) => ({ ...request, executionId }))
  }))
  return batches.flat()
}

async function refresh(view) {
  const version = view.version
  if (view.refreshing === version) return
  view.refreshing = version
  try {
    const page = await api("history", { query: scoped(view, { limit: pageSize }) })
    if (view.version !== version) return
    const executionId = view.focusExecutionId || activeEntry(view)?.id || page.entries.find(isActive)?.id
    mergePage(view, page)
    const results = await Promise.all([
      executionId && !view.record.closed
        ? api("execution", { query: scoped(view, { executionId }) })
        : undefined,
      loadRequests(view, page.pending_input_requests)
    ])
    if (view.version !== version) return
    const [execution, requests] = results
    if (execution) {
      const entry = view.entries.find(({ id }) => id === execution.id)
      if (entry) entry.output = { ...entry.output, ...execution, text: execution.result?.text ?? entry.output.text }
      view.focusExecutionId = isActive(entry) ? execution.id : ""
    }
    view.requests = requests
    view.refreshError = ""
  } catch (error) {
    if (view.version !== version) return
    view.refreshError = error.status !== 404 || view.record.historyId ? errorText(error) : ""
  } finally {
    if (view.refreshing === version) view.refreshing = null
    render(view)
  }
}

async function perform(view, action) {
  if (view.busy) return
  view.busy = true
  view.error = ""
  view.version++
  render(view)
  try {
    await action()
  } catch (error) {
    view.error = errorText(error)
  } finally {
    view.busy = false
    render(view)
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

async function submit(view, text) {
  if (!text || view.record.closed || view.busy || activeEntry(view)) return
  await perform(view, async () => {
    if (view.retry?.text !== text) view.retry = { text, key: crypto.randomUUID() }
    const receipt = await api("submit", { body: {
      conversationId: view.record.id,
      text,
      idempotencyKey: view.retry.key
    } })
    if (view.record.historyId && view.record.historyId !== receipt.history_id) {
      view.entries = []
      view.requests = []
      view.requestDrafts.clear()
      view.nextBefore = ""
      view.paged = false
    }
    view.record.historyId = receipt.history_id
    view.focusExecutionId = receipt.id
    view.entries = [
      queuedEntry(receipt.id, receipt.accepted_at, text),
      ...view.entries.filter(({ id }) => id !== receipt.id)
    ]
    if (view.record.title === "New conversation") view.record.title = createTitle(text)
    view.retry = null
    view.draft = ""
    persist()
    if (currentView() === view) {
      ui.message.value = ""
      render(view)
      scrollToEnd()
    }
    await refresh(view)
  })
}

async function respond(view, request, response) {
  if (view.record.closed || view.busy) return
  await perform(view, async () => {
    const resolved = await api("respond", { body: scoped(view, {
      executionId: request.executionId,
      requestId: request.id,
      response
    }) })
    view.requests = view.requests.filter(({ id }) => id !== request.id)
    view.requestDrafts.delete(request.id)
    if (resolved.continuation_execution_id) {
      view.focusExecutionId = resolved.continuation_execution_id
      view.entries = [
        queuedEntry(resolved.continuation_execution_id, new Date().toISOString(), "", "user-input-response"),
        ...view.entries
      ]
    }
    await refresh(view)
  })
}

function message(side, text, state = false) {
  const row = element("div", `message-row message-row--${side}`)
  const bubble = element("div", "message-bubble")
  if (side === "agent") {
    const icon = element("span", "avatar", "✳")
    icon.setAttribute("aria-hidden", "true")
    row.append(icon)
  }
  bubble.append(element("span", "", side === "user" ? "You" : "Agent"))
  bubble.append(element("p", state ? "message-state" : "", text))
  row.append(bubble)
  return row
}

function renderEntry(entry) {
  const turn = element("article", "turn")
  if (entry.event.kind === "user-input-response") {
    const outcome = entry.event.input_request?.outcome
    const recorded = {
      answered: "Answered the agent’s question.",
      dismissed: "Dismissed the agent’s question."
    }[outcome]
    turn.append(message("user", recorded || "Responded to the agent."))
  } else if (entry.event.text) {
    turn.append(message("user", entry.event.text))
  }
  if (entry.output.text) {
    turn.append(message("agent", entry.output.text))
  } else {
    const state = statusLabels[entry.output.status] || "No text response."
    turn.append(message("agent", entry.output.reason ? `${state} (${entry.output.reason})` : state, true))
  }
  return turn
}

function questionForm(view, request) {
  const form = element("form", "input-card")
  form.append(element("h2", "", "The agent has a question"))
  const questions = request.question.questions
  const draft = view.requestDrafts.get(request.id) || new Map()
  view.requestDrafts.set(request.id, draft)

  for (const question of questions) {
    const group = element("fieldset")
    group.disabled = view.busy
    group.append(element("legend", "", question.text))
    if (question.options?.length) {
      for (const option of question.options) {
        const label = element("label", "option")
        const input = element("input")
        input.type = question.multi_select ? "checkbox" : "radio"
        input.name = question.id
        input.value = option.label
        input.checked = (draft.get(question.id) || []).includes(option.label)
        input.required = !question.multi_select
        label.append(input, element("span", "", option.label))
        if (option.description) label.append(element("small", "", option.description))
        group.append(label)
      }
    } else {
      const input = element("input", "answer-field")
      input.type = "text"
      input.name = question.id
      input.placeholder = "Your answer"
      input.value = draft.get(question.id)?.[0] ?? ""
      input.setAttribute("aria-label", question.text)
      input.required = true
      group.append(input)
    }
    form.append(group)
  }
  form.addEventListener("input", () => {
    const formData = new FormData(form)
    for (const question of questions) draft.set(question.id, formData.getAll(question.id))
  })
  const actions = element("div", "input-actions")
  const answer = element("button", "button primary-action", "Send answer")
  answer.type = "submit"
  answer.disabled = view.busy
  const dismiss = button("Dismiss", "button subtle-button", () => void respond(view, request, { outcome: "dismissed" }))
  dismiss.disabled = view.busy
  actions.append(answer, dismiss)
  form.append(actions)
  form.addEventListener("submit", (event) => {
    event.preventDefault()
    const formData = new FormData(form)
    const answers = Object.fromEntries(questions.map(({ id }) => [id, formData.getAll(id).join(", ").trim()]))
    if (Object.values(answers).some((value) => !value)) {
      view.error = "Answer every question, or dismiss this request."
      render(view)
      return
    }
    void respond(view, request, { outcome: "answered", answers })
  })
  return form
}

function approvalCard(view, request) {
  const card = element("section", "input-card")
  card.append(element("h2", "", "Tool approval required"))
  card.append(element("p", "", request.tool_approval.tool_name))
  card.append(element("pre", "", JSON.stringify(request.tool_approval.arguments, null, 2)))
  const actions = element("div", "input-actions")
  for (const [label, outcome] of [["Approve", "approved"], ["Deny", "denied"]]) {
    const decision = button(label, `button ${outcome === "approved" ? "primary-action" : "subtle-button"}`, () => {
      void respond(view, request, { outcome })
    })
    decision.disabled = view.busy
    actions.append(decision)
  }
  card.append(actions)
  return card
}

function render(view) {
  if (currentView() !== view) return
  const record = view.record
  const active = activeEntry(view)
  const canSend = !record.closed && !view.busy && !active
  const changed = renderedConversation !== record.id
  const entriesKey = JSON.stringify(view.entries)
  const requestsKey = JSON.stringify([view.requests, view.busy, record.closed])
  const navigationKey = JSON.stringify([storage.selected, storage.conversations.map(({ id, title }) => [id, title])])
  const nearBottom = ui.scroll.scrollHeight - ui.scroll.scrollTop - ui.scroll.clientHeight < 90
  ui.title.textContent = record.title
  ui.status.textContent = record.closed ? "Closed" : statusLabels[active?.output.status] ?? ""
  ui.close.disabled = !record.historyId || record.closed || view.busy
  ui.refresh.disabled = view.busy
  ui.welcome.hidden = Boolean(view.entries.length || view.requests.length || record.closed)
  ui.historyControls.hidden = !view.nextBefore
  ui.loadOlder.hidden = !view.nextBefore
  ui.loadOlder.disabled = view.busy
  ui.quickActions.hidden = !ui.welcome.hidden || record.closed
  ui.composer.hidden = record.closed
  ui.closed.hidden = !record.closed
  ui.send.disabled = !canSend || !ui.message.value.trim()
  ui.cancel.hidden = !active || record.closed
  ui.cancel.disabled = view.busy
  ui.error.textContent = view.error || view.refreshError
  ui.error.hidden = !ui.error.textContent
  for (const prompt of document.querySelectorAll("[data-prompt]")) prompt.disabled = !canSend

  if (renderedNavigation !== navigationKey) {
    ui.conversationList.replaceChildren(...storage.conversations.map((one) => {
      const link = button("", "conversation-link", () => selectConversation(one))
      link.setAttribute("aria-current", String(one.id === record.id))
      link.append(element("span", "", one.title))
      return link
    }))
    renderedNavigation = navigationKey
  }
  if (changed || renderedEntries !== entriesKey) {
    ui.transcript.replaceChildren(...[...view.entries].reverse().map(renderEntry))
    renderedEntries = entriesKey
  }
  if (changed || renderedRequests !== requestsKey) {
    const requests = record.closed ? [] : view.requests
    ui.requests.replaceChildren(...requests.map((request) => request.kind === "question"
      ? questionForm(view, request)
      : approvalCard(view, request)
    ))
    ui.requests.hidden = !requests.length
    renderedRequests = requestsKey
  }
  renderedConversation = record.id
  if (changed || nearBottom) scrollToEnd()
}

function scrollToEnd() {
  ui.scroll.scrollTop = ui.scroll.scrollHeight
}

function setSidebar(open) {
  ui.sidebar.dataset.open = String(open)
  ui.sidebarToggle.setAttribute("aria-expanded", String(open))
}

for (const sample of document.querySelectorAll("#sample-prompts [data-prompt]")) {
  const prompt = sample.dataset.prompt
  sample.addEventListener("click", () => void submit(currentView(), prompt))
  const shortcut = button(prompt, "quick-action", () => void submit(currentView(), prompt))
  shortcut.dataset.prompt = prompt
  ui.quickActions.append(shortcut)
}

find("new-conversation").addEventListener("click", newConversation)
ui.sidebarToggle.addEventListener("click", () => setSidebar(ui.sidebar.dataset.open !== "true"))
ui.refresh.addEventListener("click", async () => {
  const view = currentView()
  view.error = ""
  render(view)
  await refresh(view)
})
ui.composer.addEventListener("submit", (event) => {
  event.preventDefault()
  void submit(currentView(), ui.message.value.trim())
})
ui.message.addEventListener("input", () => {
  currentView().draft = ui.message.value
  render(currentView())
})
ui.message.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return
  event.preventDefault()
  if (!ui.send.disabled) ui.composer.requestSubmit()
})
ui.loadOlder.addEventListener("click", () => {
  const view = currentView()
  const previousHeight = ui.scroll.scrollHeight
  const previousTop = ui.scroll.scrollTop
  void perform(view, async () => {
    const page = await api("history", { query: scoped(view, { before: view.nextBefore, limit: pageSize }) })
    const existing = new Set(view.entries.map(({ id }) => id))
    view.entries.push(...page.entries.filter(({ id }) => !existing.has(id)))
    view.nextBefore = page.next_before ?? ""
    view.paged = true
    if (currentView() === view) {
      render(view)
      ui.scroll.scrollTop = previousTop + ui.scroll.scrollHeight - previousHeight
    }
  })
})
ui.cancel.addEventListener("click", () => {
  const view = currentView()
  const entry = activeEntry(view)
  if (!entry) return
  void perform(view, async () => {
    await api("cancel", { body: scoped(view, { executionId: entry.id }) })
    await refresh(view)
  })
})
ui.close.addEventListener("click", () => {
  const view = currentView()
  void perform(view, async () => {
    await api("close", { body: scoped(view) })
    view.record.closed = true
    view.focusExecutionId = ""
    persist()
    await refresh(view)
  })
})

const selected = storage.conversations.find(({ id }) => id === storage.selected)
if (selected) selectConversation(selected)
else newConversation()

void api("health").then(({ ok }) => {
  document.querySelector(".environment-dot").dataset.ready = String(ok)
}).catch(() => {})

setInterval(() => {
  const view = currentView()
  if (view && !view.busy && !view.record.closed && activeEntry(view)) void refresh(view)
}, 1000)
