import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { AgentChatInputRequest } from "./agent-ui.js"
import { AgentChat, AgentComposer, AgentTranscript } from "./agent-ui.js"
import { AgentInputCard } from "./agent-ui-input.js"
import type { AgentConversationEntry, AgentInputRequestSummary } from "./agents.js"

const decisions = [
  ["question", "answered", "Answered the agent’s question."],
  ["question", "dismissed", "Dismissed the agent’s question."],
  ["tool_approval", "approved", "Approved the tool call."],
  ["tool_approval", "denied", "Denied the tool call."]
] as const

function restoredDecision(kind: AgentInputRequestSummary["kind"], outcome?: AgentInputRequestSummary["outcome"]): AgentConversationEntry {
  return {
    id: "continuation",
    accepted_at: "2026-12-02T18:00:00Z",
    event: {
      id: "response-event",
      kind: "user-input-response",
      input_request: { id: "input-request", kind, status: "resolved", outcome }
    },
    output: { status: "completed", text: "I can continue now." }
  }
}

describe("AgentTranscript restored history", () => {
  it("renders saved widget values as text and offers only explicit prompt actions", () => {
    const entry = restoredDecision("question", "answered")
    entry.output.widgets = [
      { id: "metric", version: 1, kind: "metric", title: "Enrollment <script>", value: "42",
        actions: [{ label: "Compare cohorts", prompt: "Compare cohorts." }] },
      { id: "chart", version: 1, kind: "chart", title: "By campus", points: [{ label: "North", value: 32 }] },
      { id: "table", version: 1, kind: "table", title: "Campus totals", columns: ["Campus", "Number"], rows: [["South", "10"]] }
    ]
    const markup = renderToStaticMarkup(createElement(AgentTranscript, { entries: [entry], onWidgetPrompt: vi.fn() }))

    expect(markup).toContain("Enrollment &lt;script&gt;")
    expect(markup).not.toContain("<script>")
    expect(markup).toContain("<meter")
    expect(markup).toContain("<table")
    expect(markup).toContain("Compare cohorts")
  })

  it.each(decisions)("renders a %s with the recorded %s outcome before the agent reply", (kind, outcome, label) => {
    const entry = restoredDecision(kind, outcome)
    const markup = renderToStaticMarkup(createElement(AgentTranscript, { entries: [entry] }))
    const userMessage = markup.slice(0, markup.indexOf('data-align="start"'))
    expect(userMessage).toContain('data-slot="message" data-align="end"')
    expect(userMessage).toContain('data-slot="bubble-content"')
    expect(userMessage).toContain(`<p>${label}</p>`)
    expect(markup.indexOf(label)).toBeLessThan(markup.indexOf("I can continue now."))
  })

  it("shows ambiguous tool execution separately from the restored approval", () => {
    const entry = restoredDecision("tool_approval", "approved")
    const request = entry.event.input_request!
    request.tool_effect = { id: "effect-1", status: "ambiguous" }

    const markup = renderToStaticMarkup(createElement(AgentTranscript, { entries: [entry] }))
    expect(markup).toContain("Approved the tool call.")
    expect(markup).toContain("The tool outcome is unknown.")
  })

  it("passes the canonical decision to the custom renderer and still shows the tool effect", () => {
    const entry = restoredDecision("tool_approval", "approved")
    entry.event.input_request!.tool_effect = { id: "effect-1", status: "ambiguous" }
    const renderEvent = vi.fn((text: string) => createElement("mark", null, `Recorded: ${text}`))
    const markup = renderToStaticMarkup(createElement(AgentTranscript, { entries: [entry], renderEvent }))
    expect(renderEvent).toHaveBeenCalledExactlyOnceWith("Approved the tool call.", entry)
    expect(markup).toContain("<mark>Recorded: Approved the tool call.</mark>")
    expect(markup).toContain("The tool outcome is unknown.")
  })

  it("uses the host's same-origin download link for an artifact-only reply", () => {
    const entry = restoredDecision("question")
    entry.output.text = undefined
    const artifact = { id: "published-id", name: "Admissions report.csv", content_type: "text/csv", size_bytes: 84, created_at: entry.accepted_at }
    entry.output.artifacts = [artifact]
    const artifactHref = vi.fn((file) => `/files/${file.id}`)

    const markup = renderToStaticMarkup(createElement(AgentTranscript, { entries: [entry], artifactHref }))

    expect(artifactHref).toHaveBeenCalledExactlyOnceWith(artifact, entry)
    expect(markup).toContain('<a href="/files/published-id">Admissions report.csv</a>')
    expect(markup).not.toContain('data-status="completed"')
  })

  it("renders a generic decision when the saved event lacks an outcome", () => {
    const entry = restoredDecision("question")
    const markup = renderToStaticMarkup(createElement(AgentTranscript, { entries: [entry] }))
    expect(markup).toContain("Responded to the agent.")
  })

  it("offers edit and resend only for terminal user messages", () => {
    const message = restoredDecision("question", "answered")
    message.id = "completed-message"
    message.event = { id: "message", kind: "app-request", text: "Synthetic enrollment question" }
    const pending = { ...message, id: "pending", output: { status: "running" as const } }
    const markup = renderToStaticMarkup(createElement(AgentTranscript, {
      entries: [restoredDecision("question", "answered"), message, pending],
      onResubmit: vi.fn()
    }))
    expect(suggestionButtons(markup)).toEqual([
      { text: "Edit message", disabled: false },
      { text: "Resend message", disabled: false }
    ])
  })

  it.each(["pending input", "ambiguous effect", "unknown runtime outcome"])(
    "hides edit and resend when a continuation has %s",
    (condition) => {
      const message = restoredDecision("question", "answered")
      message.id = "completed-message"
      message.event = { id: "message", kind: "app-request", text: "Synthetic enrollment question" }
      message.output.input_requests = [{
        id: "input-request", kind: "question", status: "resolved", continuation_execution_id: "continuation"
      }]
      const continuation = restoredDecision("question", "answered")
      if (condition === "pending input") {
        continuation.output.input_requests = [{ id: "approval", kind: "tool_approval", status: "pending" }]
      } else if (condition === "ambiguous effect") {
        continuation.output.input_requests = [{
          id: "approval", kind: "tool_approval", status: "resolved", tool_effect: { id: "effect", status: "ambiguous" }
        }]
      } else {
        continuation.output = { status: "failed", reason: "runtime_outcome_unknown" }
      }
      const later = {
        ...message, id: "settled-message",
        event: { ...message.event, text: "A separate settled turn" },
        output: { status: "completed" as const }
      }
      const markup = renderToStaticMarkup(createElement(AgentTranscript, {
        entries: [message, continuation, later], onResubmit: vi.fn()
      }))
      expect(suggestionButtons(markup)).toEqual([
        { text: "Edit message", disabled: false },
        { text: "Resend message", disabled: false }
      ])
      expect(markup.indexOf("Resend message")).toBeGreaterThan(markup.indexOf("A separate settled turn"))
    }
  )

  it.each(["failed", "canceled"] as const)("keeps pending requests on a %s turn blocking resubmission", status => {
    const message = restoredDecision("question", "answered")
    message.event = { id: "message", kind: "app-request", text: "Review the draft" }
    message.output.status = status
    message.output.input_requests = [{ id: "approval", kind: "tool_approval", status: "pending" }]
    const markup = renderToStaticMarkup(createElement(AgentTranscript, {
      entries: [message], onResubmit: vi.fn()
    }))
    expect(markup).not.toContain("Edit message")
    expect(markup).not.toContain("Resend message")
  })

  it("uses pending input cards even before output history is refreshed", () => {
    const message = restoredDecision("question", "answered")
    message.event = { id: "message", kind: "app-request", text: "Synthetic enrollment question" }
    const markup = renderToStaticMarkup(createElement(AgentChat, {
      agent: { name: "Enrollment" },
      entries: [message],
      inputRequests: [{
        executionId: message.id,
        request: {
          id: "approval", kind: "tool_approval", status: "pending", tool_approval: { tool_name: "Read", arguments: {} }
        }
      }],
      onSend: vi.fn(), onRespond: vi.fn(), onResubmit: vi.fn()
    }))
    expect(markup).toContain("Tool approval requested")
    expect(markup).not.toContain("Edit message")
    expect(markup).not.toContain("Resend message")
  })

  it.each(["pending", "queued"] as const)("honors %s live input in a custom transcript", (state) => {
    const message = restoredDecision("question", "answered")
    message.event = { id: "message", kind: "app-request", text: "Synthetic enrollment question" }
    const request: AgentChatInputRequest["request"] = {
      id: "approval", kind: "tool_approval", status: state === "pending" ? "pending" : "resolved",
      tool_approval: { tool_name: "Read", arguments: {} },
      ...(state === "queued" && { tool_effect: { id: "effect", status: "queued" } })
    }
    const markup = renderToStaticMarkup(createElement(AgentTranscript, {
      entries: [message], inputRequests: [{ executionId: message.id, request }], onResubmit: vi.fn()
    }))
    expect(markup).not.toContain("Edit message")
    expect(markup).not.toContain("Resend message")
  })

  it.each(["pending", "dispatching", "ambiguous", "conflicting-effect"] as const)(
    "reconciles a live %s approval with settled history",
    (liveState) => {
      const message = restoredDecision("question", "answered")
      message.id = "source"
      message.event = { id: "message", kind: "app-request", text: "Synthetic enrollment question" }
      const continuation = restoredDecision("tool_approval", "approved")
      message.output.input_requests = [{
        id: "approval", kind: "tool_approval", status: "resolved",
        continuation_execution_id: continuation.id, tool_effect: { id: "effect", status: "succeeded" }
      }]
      const request: AgentChatInputRequest["request"] = {
        id: "approval", kind: "tool_approval", status: liveState === "pending" ? "pending" : "resolved",
        tool_approval: { tool_name: "Read", arguments: {} },
        ...(liveState !== "pending" && { tool_effect: {
          id: liveState === "conflicting-effect" ? "different-effect" : "effect",
          status: liveState === "conflicting-effect" ? "queued" : liveState
        } })
      }
      const markup = renderToStaticMarkup(createElement(AgentChat, {
        agent: { name: "Enrollment" }, entries: [message, continuation],
        inputRequests: [{ executionId: message.id, request }],
        onSend: vi.fn(), onRespond: vi.fn(), onResubmit: vi.fn()
      }))
      const canResubmit = liveState === "pending" || liveState === "dispatching"
      expect(markup.includes("Edit message")).toBe(canResubmit)
      expect(markup.includes("Resend message")).toBe(canResubmit)
      expect(markup).not.toContain("Tool approval requested")
    }
  )

  it.each([
    ["pending", "stale first"], ["pending", "settled first"],
    ["dispatching", "stale first"], ["dispatching", "settled first"]
  ] as const)("renders one settled approval with a %s duplicate, %s", (status, order) => {
    const message = restoredDecision("question", "answered")
    message.event = { id: "message", kind: "app-request", text: "Synthetic enrollment question" }
    const stale: AgentChatInputRequest = {
      executionId: message.id,
      request: {
        id: "approval", kind: "tool_approval", status: status === "pending" ? "pending" : "resolved",
        tool_approval: { tool_name: "Read", arguments: {} },
        ...(status === "dispatching" && { tool_effect: { id: "effect", status } })
      }
    }
    const settled: AgentChatInputRequest = {
      executionId: message.id,
      request: {
        id: "approval", kind: "tool_approval", status: "resolved", response: { outcome: "approved" },
        tool_approval: { tool_name: "Read", arguments: {} }, tool_effect: { id: "effect", status: "succeeded" }
      }
    }
    const markup = renderToStaticMarkup(createElement(AgentChat, {
      agent: { name: "Enrollment" }, entries: [message],
      inputRequests: order === "stale first" ? [stale, settled] : [settled, stale],
      onSend: vi.fn(), onRespond: vi.fn(), onResubmit: vi.fn()
    }))
    expect(markup.match(/data-message-id="input:approval"/g)).toHaveLength(1)
    expect(markup).toContain("Tool approved · The tool call succeeded.")
    expect(markup).not.toContain("Tool approval requested")
    expect(markup).toContain("Resend message")
  })

  it.each(["original first", "conflict first"])("discards approval actions on conflicting snapshots, %s", (order) => {
    const message = restoredDecision("question", "answered")
    message.event = { id: "message", kind: "app-request", text: "Synthetic enrollment question" }
    const pending: AgentChatInputRequest = {
      executionId: message.id,
      request: {
        id: "approval", kind: "tool_approval", status: "pending",
        tool_approval: { tool_name: "Read", arguments: {} }
      }
    }
    const conflict = { ...pending, executionId: "different-source" }
    const snapshots = order === "original first" ? [pending, conflict, pending] : [conflict, pending, pending]
    const markup = renderToStaticMarkup(createElement(AgentChat, {
      agent: { name: "Enrollment" }, entries: [message], inputRequests: snapshots,
      onSend: vi.fn(), onRespond: vi.fn(), onResubmit: vi.fn()
    }))
    expect(markup).not.toContain('data-message-id="input:approval"')
    expect(markup).not.toContain("Tool approval requested")
    expect(markup).not.toContain("Resend message")
  })

  it("retains a history continuation link when keeping a live request", () => {
    const message = restoredDecision("question", "answered")
    message.id = "source"
    message.event = { id: "message", kind: "app-request", text: "Synthetic enrollment question" }
    const continuation = restoredDecision("tool_approval", "approved")
    continuation.output.input_requests = [{ id: "question", kind: "question", status: "pending" }]
    message.output.input_requests = [{
      id: "approval", kind: "tool_approval", status: "resolved", continuation_execution_id: continuation.id
    }]
    const request: AgentChatInputRequest["request"] = {
      id: "approval", kind: "tool_approval", status: "resolved",
      tool_approval: { tool_name: "Read", arguments: {} }
    }
    const markup = renderToStaticMarkup(createElement(AgentChat, {
      agent: { name: "Enrollment" }, entries: [message, continuation],
      inputRequests: [{ executionId: message.id, request }], onSend: vi.fn(), onResubmit: vi.fn()
    }))
    expect(markup).not.toContain("Resend message")
  })

  it.each([
    { effect: "queued", awaitingAnswer: false, canResubmit: false },
    { effect: "succeeded", awaitingAnswer: true, canResubmit: false },
    { effect: "succeeded", awaitingAnswer: false, canResubmit: true }
  ] as const)("uses live tool effects and links for resubmission with %j", ({ effect, awaitingAnswer, canResubmit }) => {
    const message: AgentConversationEntry = {
      id: "source",
      accepted_at: "2026-12-02T18:00:00Z",
      event: { id: "message", kind: "app-request", text: "Synthetic enrollment question" },
      output: { status: "completed" }
    }
    if (canResubmit) {
      message.output.input_requests = [{
        id: "approval", kind: "tool_approval", status: "resolved", tool_effect: { id: "effect", status: "queued" }
      }]
    }
    const continuation = restoredDecision("tool_approval", "approved")
    const inputRequests: AgentChatInputRequest[] = [{
      executionId: message.id,
      request: {
        id: "approval", kind: "tool_approval", status: "resolved",
        tool_approval: { tool_name: "Read", arguments: {} },
        continuation_execution_id: continuation.id,
        tool_effect: { id: "effect", status: effect }
      }
    }]
    if (awaitingAnswer) {
      inputRequests.push({
        executionId: continuation.id,
        request: { id: "question", kind: "question", status: "pending", question: { questions: [] } }
      })
    }
    const markup = renderToStaticMarkup(createElement(AgentChat, {
      agent: { name: "Enrollment" }, entries: [message, continuation], inputRequests,
      onSend: vi.fn(), onResubmit: vi.fn()
    }))
    expect(markup.includes("Edit message")).toBe(canResubmit)
    expect(markup.includes("Resend message")).toBe(canResubmit)
  })
})

function suggestionButtons(markup: string) {
  return [...markup.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/gu)]
    .filter(([, attributes]) => attributes?.includes('type="button"'))
    .map(([, attributes, text]) => ({ text, disabled: attributes?.includes('disabled=""') }))
}

describe("AgentInputCard approval actions", () => {
  it("opens review for protected tool calls and keeps denial available", () => {
    const markup = renderToStaticMarkup(createElement(AgentInputCard, {
      request: {
        id: "protected-approval",
        kind: "tool_approval",
        status: "pending",
        tool_approval: { tool_name: "Write", arguments: { path: "report.txt" }, confirmation_required: true }
      },
      onRespond: vi.fn()
    }))

    expect(suggestionButtons(markup)).toEqual([
      { text: "Deny tool call", disabled: false },
      { text: "Review approval", disabled: false }
    ])
  })
})

it("offers a custom answer beside choices and allows questions to be skipped", () => {
  const markup = renderToStaticMarkup(createElement(AgentInputCard, {
    request: {
      id: "two-questions",
      kind: "question",
      status: "pending",
      question: { questions: [
        { id: "first", text: "Which program?", options: [{ label: "Engineering" }] },
        { id: "second", text: "Which campus?" }
      ] }
    },
    onRespond: vi.fn()
  }))

  expect(markup).toContain("Engineering")
  expect(markup).toContain("Custom answer")
  expect(markup).toContain("Which campus?")
  expect(markup).not.toMatch(/(?:<input|<textarea)\b[^>]*\brequired/)
})

describe("AgentComposer Unicode limits", () => {
  it("uses code points for the default message limit without a native UTF-16 cap", () => {
    const suggestion = "😀".repeat(8_193)
    const markup = renderToStaticMarkup(createElement(AgentComposer, { onSend: vi.fn(), suggestions: [suggestion] }))
    expect(suggestionButtons(markup)).toEqual([{ text: suggestion, disabled: false }])
    expect(markup).not.toMatch(/<textarea\b[^>]*\bmaxlength=/i)
  })

  it("allows trimmed mixed Unicode text at the custom limit and blocks longer text", () => {
    const suggestions = ["  a😀b  ", "a😀b😀"]
    const markup = renderToStaticMarkup(createElement(AgentComposer, { onSend: vi.fn(), suggestions, maxMessageLength: 3 }))
    expect(suggestionButtons(markup)).toEqual([
      { text: suggestions[0], disabled: false },
      { text: suggestions[1], disabled: true }
    ])
  })
})
