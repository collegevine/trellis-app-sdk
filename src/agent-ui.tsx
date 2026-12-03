"use client"

import { useEffect, useId, useRef, useState } from "react"
import type { FormEvent, KeyboardEvent, ReactNode, UIEvent } from "react"
import type { AgentConversationEntry, AgentExecutionStatus, AgentInputRequest, AgentInputResponse } from "./agents.js"
import { AgentInputCard } from "./agent-ui-input.js"

export { AgentInputCard } from "./agent-ui-input.js"
export type { AgentInputCardProps } from "./agent-ui-input.js"

/** App-supplied identity for an agent card or chat header. */
export interface AgentSummary {
  name: string
  description?: string
  avatar?: ReactNode
}

export interface AgentCardProps {
  agent: AgentSummary
  /** Host-owned link or button for opening the agent. */
  action?: ReactNode
  className?: string
}

/** An agent identity and an optional host-owned action. */
export function AgentCard({ agent, action, className }: AgentCardProps) {
  return (
    <article className={chatClass("trellis-agent-card", className)}>
      <div className="trellis-agent-identity">
        <AgentAvatar agent={agent} />
        <div><h3>{agent.name}</h3>{agent.description && <p>{agent.description}</p>}</div>
      </div>
      {action}
    </article>
  )
}

function AgentAvatar({ agent }: { agent: AgentSummary }) {
  return <span className="trellis-agent-avatar" aria-hidden="true">{agent.avatar ?? [...agent.name.trim()][0]?.toUpperCase() ?? "?"}</span>
}

const statusText: Record<AgentExecutionStatus, string> = {
  pending: "Queued",
  running: "Working…",
  completed: "Completed",
  failed: "The agent couldn't complete this turn.",
  canceled: "Turn stopped."
}

const inputResponseText: Record<AgentInputResponse["outcome"], string> = {
  answered: "Answered the agent’s question.",
  dismissed: "Dismissed the agent’s question.",
  approved: "Approved the tool call.",
  denied: "Denied the tool call."
}

function userEventText(event: AgentConversationEntry["event"]) {
  if (event.text || event.kind !== "user-input-response") return event.text
  const outcome = event.input_request?.outcome
  return (outcome && inputResponseText[outcome]) || "Responded to the agent."
}

export interface AgentTranscriptProps {
  /** Oldest first. Reverse each newest-first SDK page when merging history. */
  entries: readonly AgentConversationEntry[]
  emptyState?: ReactNode
  /** Optional renderer receiving user message text or a generated input decision summary. */
  renderEvent?: (text: string, entry: AgentConversationEntry) => ReactNode
  /** Optional rich renderer. By default, saved text is displayed as plain text. */
  renderReply?: (text: string, entry: AgentConversationEntry) => ReactNode
}

/** Render accepted events and their saved output. */
export function AgentTranscript({ entries, emptyState = "Start a conversation with this agent.", renderEvent, renderReply }: AgentTranscriptProps) {
  return (
    <div className="trellis-agent-transcript" role="log" aria-label="Conversation">
      {entries.length === 0 && <div className="trellis-agent-empty">{emptyState}</div>}
      {entries.map((entry) => {
        const text = userEventText(entry.event)
        return (
          <article className="trellis-agent-turn" key={entry.id}>
            {text && (
              <div className="trellis-agent-message trellis-agent-message--user">
                <span>You</span>
                {renderEvent ? renderEvent(text, entry) : <p>{text}</p>}
              </div>
            )}
            <div className="trellis-agent-message">
              <span>Agent</span>
              {entry.output.text && (renderReply ? renderReply(entry.output.text, entry) : <p>{entry.output.text}</p>)}
              {(!entry.output.text || entry.output.status !== "completed") && (
                <p className="trellis-agent-turn-status" data-status={entry.output.status}>{statusText[entry.output.status]}</p>
              )}
            </div>
          </article>
        )
      })}
    </div>
  )
}

export interface AgentComposerProps {
  onSend: (text: string) => void | Promise<void>
  onStop?: () => void | Promise<void>
  suggestions?: readonly string[]
  disabled?: boolean
  /** Leaves the draft editable while a turn or a host action is in progress. */
  sendDisabled?: boolean
  /** Maximum Unicode code points in the trimmed message, including suggestions. */
  maxMessageLength?: number
  placeholder?: string
}

function fitsMessageLimit(text: string, limit: number) {
  let length = 0
  for (const _ of text) {
    if (++length > limit) return false
  }
  return true
}

/** A text composer with explicit send and optional stop controls. */
export function AgentComposer({ onSend, onStop, suggestions, disabled, sendDisabled, maxMessageLength = 16_384, placeholder = "Ask the agent…" }: AgentComposerProps) {
  const labelId = useId()
  const limitId = `${labelId}-limit`
  const [draft, setDraft] = useState("")
  const sendAction = useAction()
  const stopAction = useAction()
  const blocked = disabled || sendDisabled || sendAction.pending
  const draftText = draft.trim()
  const overLimit = !fitsMessageLimit(draftText, maxMessageLength)
  const canSendDraft = !blocked && draftText.length > 0 && !overLimit

  async function send(text: string) {
    const submitted = text.trim()
    if (blocked || !submitted || !fitsMessageLimit(submitted, maxMessageLength)) return
    if (await sendAction.run(() => onSend(submitted), "Couldn't send the message. Try again.")) {
      setDraft((value) => value === text ? "" : value)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void send(draft)
  }

  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    event.preventDefault()
    void send(draft)
  }

  return (
    <form className="trellis-agent-composer" onSubmit={submit}>
      {suggestions?.length ? (
        <div className="trellis-agent-suggestions" aria-label="Suggested questions">
          {suggestions.map((suggestion, index) => (
            <button key={`${index}:${suggestion}`} className="trellis-agent-button" type="button" disabled={blocked || !fitsMessageLimit(suggestion.trim(), maxMessageLength)} onClick={() => void send(suggestion)}>{suggestion}</button>
          ))}
        </div>
      ) : null}
      <label className="trellis-agent-visually-hidden" htmlFor={labelId}>Message</label>
      <textarea id={labelId} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={handleKey} placeholder={placeholder} disabled={disabled} rows={2} aria-invalid={overLimit || undefined} aria-describedby={overLimit ? limitId : undefined} />
      {overLimit && <p id={limitId} className="trellis-agent-error" role="status">Message must be at most {maxMessageLength} characters.</p>}
      <div className="trellis-agent-composer-actions">
        {(sendAction.error || stopAction.error) && <p className="trellis-agent-error" role="alert">{sendAction.error || stopAction.error}</p>}
        {onStop && <button className="trellis-agent-button" type="button" disabled={disabled || stopAction.pending} onClick={() => void stopAction.run(onStop, "Couldn't stop the turn. Try again.")}>Stop</button>}
        <button className="trellis-agent-button trellis-agent-button--primary" type="submit" disabled={!canSendDraft}>{sendAction.pending ? "Sending…" : "Send"}</button>
      </div>
    </form>
  )
}

export interface AgentChatInputRequest {
  executionId: string
  request: AgentInputRequest
}

export interface AgentChatProps extends AgentTranscriptProps {
  agent: AgentSummary
  onSend: (text: string) => void | Promise<void>
  onCancel?: (executionId: string) => void | Promise<void>
  /** Supply when the app has an older history cursor. */
  onLoadEarlier?: () => void | Promise<void>
  onClose?: () => void | Promise<void>
  onRespond?: (executionId: string, requestId: string, response: AgentInputResponse) => void | Promise<void>
  inputRequests?: readonly AgentChatInputRequest[]
  suggestions?: readonly string[]
  /** Temporarily pause sends while the app loads conversation state. */
  sendDisabled?: boolean
  /** Maximum Unicode code points in the trimmed message, including suggestions. */
  maxMessageLength?: number
  closed?: boolean
  /** Display an app-owned error, such as a failed poll or history refresh. */
  error?: string
  className?: string
}

/** A chat surface backed by app-owned state and server routes. */
export function AgentChat({ agent, entries, emptyState, renderEvent, renderReply, inputRequests, suggestions, sendDisabled, maxMessageLength, closed, error, className, onSend, onCancel, onLoadEarlier, onClose, onRespond }: AgentChatProps) {
  const titleId = useId()
  const controls = useAction()
  const active = entries.findLast(({ output }) => output.status === "pending" || output.status === "running")
  const scroller = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)

  useEffect(() => {
    const container = scroller.current
    if (container && atEnd.current) container.scrollTop = container.scrollHeight
  }, [entries, inputRequests])

  function trackScroll(event: UIEvent<HTMLDivElement>) {
    const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
    atEnd.current = scrollHeight - scrollTop - clientHeight < 48
  }

  return (
    <section className={chatClass("trellis-agent-chat", className)} aria-labelledby={titleId}>
      <header className="trellis-agent-chat-header">
        <div className="trellis-agent-identity">
          <AgentAvatar agent={agent} />
          <div><h2 id={titleId}>{agent.name}</h2>{agent.description && <p>{agent.description}</p>}</div>
        </div>
        {onClose && !closed && <button className="trellis-agent-button" type="button" disabled={controls.pending} onClick={() => void controls.run(onClose, "Couldn't close the conversation. Try again.")}>Close chat</button>}
      </header>
      <div className="trellis-agent-chat-content" ref={scroller} onScroll={trackScroll}>
        {onLoadEarlier && <button className="trellis-agent-button" type="button" disabled={controls.pending} onClick={() => void controls.run(onLoadEarlier, "Couldn't load earlier messages. Try again.")}>Load earlier messages</button>}
        <AgentTranscript entries={entries} emptyState={emptyState} renderEvent={renderEvent} renderReply={renderReply} />
        {inputRequests?.map(({ executionId, request }) => (
          <AgentInputCard key={request.id} request={request} disabled={closed || controls.pending} onRespond={onRespond ? (response) => onRespond(executionId, request.id, response) : undefined} />
        ))}
      </div>
      {(error || controls.error) && <p className="trellis-agent-chat-error trellis-agent-error" role="alert">{error || controls.error}</p>}
      {closed ? <p className="trellis-agent-closed" role="status">Conversation closed.</p> : (
        <AgentComposer
          onSend={onSend}
          onStop={active && onCancel ? () => onCancel(active.id) : undefined}
          sendDisabled={sendDisabled || Boolean(active) || controls.pending}
          maxMessageLength={maxMessageLength}
          suggestions={entries.length === 0 ? suggestions : undefined}
        />
      )}
    </section>
  )
}

function chatClass(base: string, className?: string) {
  return className ? `${base} ${className}` : base
}

function useAction() {
  const running = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")

  async function run(action: () => void | Promise<void>, failure: string) {
    if (running.current) return false
    running.current = true
    setPending(true)
    setError("")
    try {
      await action()
      return true
    } catch {
      setError(failure)
      return false
    } finally {
      running.current = false
      setPending(false)
    }
  }

  return { pending, error, run }
}
