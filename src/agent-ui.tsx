"use client"

import { MessageScroller } from "@shadcn/react/message-scroller"
import { useEffect, useId, useRef, useState } from "react"
import type { ChangeEvent, FormEvent, KeyboardEvent, ReactNode } from "react"
import type { AgentArtifactReference, AgentAttachmentReference, AgentConversationEntry, AgentExecutionStatus, AgentInputDecision, AgentInputRequest, AgentInputRequestSummary, AgentInputResponse, AgentToolEffect } from "./agents.js"
import {
  Bubble, BubbleContent, Button, InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea,
  Message, MessageContent
} from "./agent-elements.js"
import { AgentInputCard, isInputConflict, toolEffectText } from "./agent-ui-input.js"
import { AgentWidgetFigure } from "./agent-widget.js"
import { AGENT_ATTACHMENT_ACCEPT, attachmentContentType, MAX_INPUT_ATTACHMENT_BYTES, MAX_TURN_ATTACHMENTS } from "./agent-attachments.js"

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

const DEFAULT_MESSAGE_LIMIT = 16_384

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
  /** Returns the app's authenticated attachment URL for a published artifact. */
  artifactHref?: (artifact: AgentArtifactReference, entry: AgentConversationEntry) => string | undefined
  /** Prepares a widget action's prompt for the conversation that owns the saved message. */
  onWidgetPrompt?: (prompt: string, entry: AgentConversationEntry) => void
  /** Maximum Unicode code points in trimmed edits and, in AgentChat, new messages. */
  maxMessageLength?: number
  /** Live input state the transcript uses to decide whether Edit and Resend are safe to offer. */
  inputRequests?: readonly AgentChatInputRequest[]
  /** Starts a new turn after the source message and its continuations have settled. */
  onResubmit?: (entry: AgentConversationEntry, input: AgentMessageResubmission) => void | Promise<void>
}

export type AgentMessageResubmission = { mode: "resend" } | { mode: "edit"; text: string }

/** Render accepted events and their saved output. */
export function AgentTranscript({ inputRequests, ...props }: AgentTranscriptProps) {
  const { unsettled } = transcriptInputState(props.entries, inputRequests)
  return (
    <div className="trellis-agent-transcript" role="log" aria-label="Conversation">
      <TranscriptRows {...props} unsettled={unsettled} />
    </div>
  )
}

function TranscriptRows({
  entries, emptyState = "Start a conversation with this agent.", renderEvent, renderReply, artifactHref, onWidgetPrompt, onResubmit,
  maxMessageLength = DEFAULT_MESSAGE_LIMIT, inScroller, resubmitDisabled, unsettled
}: Omit<AgentTranscriptProps, "inputRequests"> & {
  inScroller?: boolean
  resubmitDisabled?: boolean
  unsettled: ReadonlySet<string>
}) {
  if (!entries.length) {
    return inScroller
      ? <MessageScroller.Item className="trellis-agent-empty">{emptyState}</MessageScroller.Item>
      : <div className="trellis-agent-empty">{emptyState}</div>
  }

  return entries.map((entry) => {
    const text = userEventText(entry.event)
    const artifacts = entry.output.artifacts
    const widgets = entry.output.widgets
    const tools = entry.output.status === "running" ? entry.output.tools : undefined
    const effect = entry.event.input_request?.tool_effect
    const turn = (
      <article className="trellis-agent-turn" key={entry.id}>
        {text && (
          <Message align="end" className="trellis-agent-message trellis-agent-message--user">
            <MessageContent>
              <span className="trellis-agent-message-role">You</span>
              <Bubble align="end" variant="muted" className="trellis-agent-user-bubble">
                <BubbleContent className="trellis-agent-message-body">
                  {renderEvent ? renderEvent(text, entry) : <p>{text}</p>}
                  {effect && <p>{toolEffectText[effect.status]}</p>}
                  {entry.event.attachments?.length ? (
                    <ul className="trellis-agent-input-files" aria-label="Attached files">
                      {entry.event.attachments.map((file) => <li key={file.id}>{file.name}</li>)}
                    </ul>
                  ) : null}
                </BubbleContent>
              </Bubble>
              {onResubmit && entry.event.kind === "app-request" && !unsettled.has(entry.id) && (
                  <MessageResubmission key={entry.id} text={text} disabled={resubmitDisabled}
                    maxMessageLength={maxMessageLength} onResubmit={(input) => onResubmit(entry, input)} />
                )}
            </MessageContent>
          </Message>
        )}
        <Message align="start" className="trellis-agent-message">
          <MessageContent className="trellis-agent-message-body">
            <span className="trellis-agent-message-role">Agent</span>
            {tools?.length ? (
              <ul className="trellis-agent-tool-progress" aria-label="Tool activity">
                {tools.map(tool => (
                  <li key={tool.id}><code>{tool.name}</code> · {tool.status === "running" ? "Running" : tool.status === "succeeded" ? "Finished" : "Failed"}</li>
                ))}
              </ul>
            ) : null}
            {entry.output.text && (renderReply ? renderReply(entry.output.text, entry) : <p>{entry.output.text}</p>)}
            {widgets?.map(widget => (
              <AgentWidgetFigure key={widget.id} widget={widget} onPrompt={onWidgetPrompt && (prompt => onWidgetPrompt(prompt, entry))} />
            ))}
            {Boolean(artifacts?.length) && (
              <ul aria-label="Attachments">
                {artifacts?.map(artifact => {
                  const href = artifactHref?.(artifact, entry)
                  return <li key={artifact.id}>{href ? <a href={href}>{artifact.name}</a> : artifact.name}</li>
                })}
              </ul>
            )}
            {((!entry.output.text && !artifacts?.length && !widgets?.length) || entry.output.status !== "completed") && (
              <p className="trellis-agent-turn-status" data-status={entry.output.status}>{statusText[entry.output.status]}</p>
            )}
          </MessageContent>
        </Message>
      </article>
    )
    return inScroller ? <MessageScroller.Item key={entry.id} messageId={entry.id}>{turn}</MessageScroller.Item> : turn
  })
}

function transcriptInputState(entries: readonly AgentConversationEntry[], inputRequests: readonly AgentChatInputRequest[] = []) {
  const blocked = new Set<string>()
  const sources = new Map<string, string>()
  const requests = new Map<string, {
    executionId: string
    request: AgentInputRequestSummary
  }>()
  for (const { id, output } of entries) {
    if (output.status === "pending" || output.status === "running" || output.reason === "runtime_outcome_unknown") {
      blocked.add(id)
    }
    for (const request of output.input_requests ?? []) {
      requests.set(request.id, { executionId: id, request })
    }
  }
  const cards = new Map<string, AgentChatInputRequest>()
  const conflictingRequests = new Set<string>()
  for (const { executionId, request } of inputRequests) {
    const saved = requests.get(request.id)
    if (conflictingRequests.has(request.id) ||
        (saved && (saved.executionId !== executionId || inputStatesConflict(saved.request, request)))) {
      if (saved) blocked.add(saved.executionId)
      blocked.add(executionId)
      conflictingRequests.add(request.id)
      cards.delete(request.id)
      continue
    }

    // Live and history reads can complete out of order. Preserve what either
    // read already established about an immutable decision or effect.
    const status = saved && saved.request.status !== "pending" ? saved.request.status : request.status
    const continuation = request.continuation_execution_id ?? saved?.request.continuation_execution_id
    const effect = mergeToolEffect(saved?.request.tool_effect, request.kind === "tool_approval" ? request.tool_effect : undefined)
    requests.set(request.id, {
      executionId,
      request: {
        id: request.id, kind: request.kind, status, outcome: request.response?.outcome ?? saved?.request.outcome,
        continuation_execution_id: continuation, tool_effect: effect
      }
    })
    const previousCard = cards.get(request.id)?.request
    const candidate = status === request.status ? request : previousCard
    if (candidate) {
      const card = {
        ...candidate,
        response: candidate.response ?? previousCard?.response,
        continuation_execution_id: continuation
      }
      cards.set(request.id, { executionId, request: card.kind === "tool_approval" ? { ...card, tool_effect: effect } : card })
    }
  }
  // A continuation on a newer page can settle a stale card even when its
  // original turn is outside the loaded history.
  for (const { id, event } of entries) {
    const decision = event.input_request
    if (decision?.status !== "resolved") continue
    const saved = requests.get(decision.id)
    if (saved?.request.status === "pending") {
      saved.request = { ...decision, continuation_execution_id: id }
      cards.delete(decision.id)
    }
  }

  let hasPendingInput = false
  for (const { executionId, request } of requests.values()) {
    if (request.continuation_execution_id) sources.set(request.continuation_execution_id, executionId)
    const awaitsDecision = request.status === "pending"
    hasPendingInput ||= awaitsDecision
    const effect = request.tool_effect?.status
    if (awaitsDecision || effect === "queued" || effect === "dispatching" || effect === "ambiguous") {
      blocked.add(executionId)
    }
  }
  for (const id of [...blocked]) {
    let source = sources.get(id)
    while (source && !blocked.has(source)) {
      blocked.add(source)
      source = sources.get(source)
    }
  }
  return { unsettled: blocked, cards: [...cards.values()], hasPendingInput }
}

function inputStatesConflict(saved: AgentInputRequestSummary, live: AgentInputRequest): boolean {
  const nextEffect = live.kind === "tool_approval" ? live.tool_effect : undefined
  return saved.kind !== live.kind ||
    (saved.status !== "pending" && live.status !== "pending" && saved.status !== live.status) ||
    Boolean(saved.outcome && live.response && saved.outcome !== live.response.outcome) ||
    Boolean(saved.continuation_execution_id && live.continuation_execution_id &&
      saved.continuation_execution_id !== live.continuation_execution_id) ||
    Boolean(saved.tool_effect && nextEffect && saved.tool_effect.id !== nextEffect.id)
}

function mergeToolEffect(saved: AgentToolEffect | undefined, live: AgentToolEffect | undefined) {
  if (!saved || !live) return saved ?? live
  if (live.status === "queued" || live.status === saved.status) return saved
  if (saved.status === "queued" || saved.status === "dispatching") return live
  if (live.status === "dispatching") return saved
  return { id: saved.id, status: "ambiguous" } as const
}

function MessageResubmission({ text, disabled, maxMessageLength, onResubmit }: {
  text: string
  disabled?: boolean
  maxMessageLength: number
  onResubmit: (input: AgentMessageResubmission) => void | Promise<void>
}) {
  const [draft, setDraft] = useState<string>()
  const action = useAction()
  const edited = draft?.trim()
  const limitId = useId()
  const overLimit = !fitsMessageLimit(edited ?? "", maxMessageLength)
  const unavailable = disabled || action.pending

  async function submit(input: AgentMessageResubmission) {
    if (unavailable) return
    if (await action.run(() => onResubmit(input), "Couldn't resubmit this message.")) setDraft(undefined)
  }

  return (
    <>
      {draft === undefined ? (
        <div className="trellis-agent-turn-actions">
          <Button variant="ghost" type="button" disabled={unavailable} onClick={() => setDraft(text)}>Edit message</Button>
          <Button variant="ghost" type="button" disabled={unavailable} onClick={() => void submit({ mode: "resend" })}>Resend message</Button>
        </div>
      ) : (
        <form className="trellis-agent-turn-edit" onSubmit={(event) => {
          event.preventDefault()
          if (edited && !overLimit) void submit({ mode: "edit", text: edited })
        }}>
          <textarea aria-label="Edit message" aria-describedby={overLimit ? limitId : undefined}
            value={draft} disabled={unavailable} rows={3} onChange={(event) => setDraft(event.currentTarget.value)} />
          <div className="trellis-agent-turn-actions">
            <Button variant="ghost" type="button" disabled={unavailable} onClick={() => setDraft(undefined)}>Cancel edit</Button>
            <Button type="submit" disabled={unavailable || !edited || overLimit}>Send edit</Button>
          </div>
          {overLimit && <p id={limitId} className="trellis-agent-error" role="status">Message must be at most {maxMessageLength} characters.</p>}
        </form>
      )}
      {action.error && <p className="trellis-agent-error" role="alert">{action.error}</p>}
    </>
  )
}

export interface AgentComposerProps {
  onSend: (text: string, attachments?: readonly AgentAttachmentReference[]) => void | Promise<void>
  /** Provide an authenticated app upload. It must return a file scoped to this conversation. */
  uploadAttachment?: (file: File) => Promise<AgentAttachmentReference>
  onStop?: () => void | Promise<void>
  suggestions?: readonly string[]
  disabled?: boolean
  /** Leaves the draft editable while a turn or a host action is in progress. */
  sendDisabled?: boolean
  /** Maximum Unicode code points in the trimmed message, including suggestions. */
  maxMessageLength?: number
  placeholder?: string
  /** Pass a new object for each explicit request to add a prompt to the draft. */
  promptSuggestion?: { prompt: string }
}

function fitsMessageLimit(text: string, limit: number) {
  let length = 0
  for (const _ of text) {
    if (++length > limit) return false
  }
  return true
}

/** A text composer with explicit send and optional stop controls. */
export function AgentComposer({ onSend, uploadAttachment, onStop, suggestions, disabled, sendDisabled, maxMessageLength = DEFAULT_MESSAGE_LIMIT, placeholder = "Ask the agent…", promptSuggestion }: AgentComposerProps) {
  const labelId = useId()
  const limitId = `${labelId}-limit`
  const [draft, setDraft] = useState("")
  const [attachments, setAttachments] = useState<AgentAttachmentReference[]>([])
  const inputUpload = useRef<HTMLInputElement>(null)
  const uploadAction = useAction()
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const appliedSuggestion = useRef<AgentComposerProps["promptSuggestion"]>(undefined)
  useEffect(() => {
    if (!promptSuggestion || promptSuggestion === appliedSuggestion.current) return
    appliedSuggestion.current = promptSuggestion
    setDraft(previous => previous.trim() ? `${previous}\n${promptSuggestion.prompt}` : promptSuggestion.prompt)
    composerRef.current?.focus()
  }, [promptSuggestion])
  const sendAction = useAction()
  const stopAction = useAction()
  const blocked = disabled || sendDisabled || sendAction.pending || uploadAction.pending
  const draftText = draft.trim()
  const overLimit = !fitsMessageLimit(draftText, maxMessageLength)
  const canSendDraft = !blocked && draftText.length > 0 && !overLimit

  async function send(text: string) {
    const submitted = text.trim()
    if (blocked || !submitted || !fitsMessageLimit(submitted, maxMessageLength)) return
    const sent = await sendAction.run(
      () => attachments.length ? onSend(submitted, attachments) : onSend(submitted),
      "Couldn't send the message. Try again."
    )
    if (sent) {
      setDraft((value) => value === text ? "" : value)
      setAttachments([])
    }
  }

  function attach(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ""
    if (!files.length || !uploadAttachment || blocked) return
    const totalBytes = files.reduce((sum, file) => sum + file.size, attachments.reduce((sum, file) => sum + file.size_bytes, 0))
    const typedFiles = files.map((file) => ({ file, contentType: attachmentContentType(file.name) }))
    const sizeError = attachments.length + files.length > MAX_TURN_ATTACHMENTS ||
      totalBytes > MAX_INPUT_ATTACHMENT_BYTES || files.some((file) => file.size === 0)
    const formatError = typedFiles.some(({ contentType }) => !contentType)
    const errorMessage = sizeError ? "Choose up to five nonempty files totaling 10 MiB or less."
      : formatError ? "Choose a supported document, image, text file, or archive." : "Couldn't attach the files. Try again."
    void uploadAction.run(async () => {
      if (sizeError || formatError) throw new Error(errorMessage)
      for (const { file, contentType } of typedFiles) {
        const canonicalFile = file.type === contentType ? file : new File([file], file.name, { type: contentType, lastModified: file.lastModified })
        const attachment = await uploadAttachment(canonicalFile)
        setAttachments((previous) => [...previous, attachment])
      }
    }, errorMessage)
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
            <Button key={`${index}:${suggestion}`} type="button" disabled={blocked || !fitsMessageLimit(suggestion.trim(), maxMessageLength)} onClick={() => void send(suggestion)}>{suggestion}</Button>
          ))}
        </div>
      ) : null}
      <label className="trellis-agent-visually-hidden" htmlFor={labelId}>Message</label>
      <InputGroup className="trellis-agent-prompt">
        <InputGroupTextarea ref={composerRef} id={labelId} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={handleKey} placeholder={placeholder} disabled={disabled} rows={2} aria-invalid={overLimit || undefined} aria-describedby={overLimit ? limitId : undefined} />
        <InputGroupAddon align="block-end" className="trellis-agent-composer-actions">
          {uploadAttachment && (
            <>
              <input ref={inputUpload} type="file" multiple hidden accept={AGENT_ATTACHMENT_ACCEPT} onChange={attach} />
              <InputGroupButton type="button" disabled={blocked || attachments.length >= MAX_TURN_ATTACHMENTS} onClick={() => inputUpload.current?.click()}>
                {uploadAction.pending ? "Attaching…" : "Attach file"}
              </InputGroupButton>
            </>
          )}
          {onStop && <InputGroupButton type="button" disabled={disabled || stopAction.pending} onClick={() => void stopAction.run(onStop, "Couldn't stop the turn. Try again.")}>Stop</InputGroupButton>}
          <InputGroupButton variant="default" type="submit" disabled={!canSendDraft}>{sendAction.pending ? "Sending…" : "Send"}</InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {attachments.length > 0 && (
        <ul className="trellis-agent-input-files" aria-label="Files ready to send">
          {attachments.map((file) => (
            <li key={file.id}>
              {file.name} <Button type="button" disabled={blocked}
                onClick={() => setAttachments((previous) => previous.filter((item) => item.id !== file.id))}
                aria-label={`Remove ${file.name}`}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      {overLimit && <p id={limitId} className="trellis-agent-error" role="status">Message must be at most {maxMessageLength} characters.</p>}
      {(sendAction.error || stopAction.error || uploadAction.error) && <p className="trellis-agent-error" role="alert">{sendAction.error || stopAction.error || uploadAction.error}</p>}
    </form>
  )
}

export interface AgentChatInputRequest {
  executionId: string
  request: AgentInputRequest
}

export interface AgentChatProps extends AgentTranscriptProps {
  agent: AgentSummary
  onSend: AgentComposerProps["onSend"]
  /** Provide an authenticated app upload. It must return a file scoped to this conversation. */
  uploadAttachment?: (file: File) => Promise<AgentAttachmentReference>
  onCancel?: (executionId: string) => void | Promise<void>
  /** Supply when the app has an older history cursor. */
  onLoadEarlier?: () => void | Promise<void>
  /** Close is disabled while a known question or approval awaits a decision. */
  onClose?: () => void | Promise<void>
  /** Omit to display all pending questions and approvals as read-only. */
  onRespond?: (executionId: string, requestId: string, response: AgentInputDecision) => void | Promise<void>
  suggestions?: readonly string[]
  /** Pause new messages and resubmissions. Input decisions remain available through onRespond. */
  sendDisabled?: boolean
  closed?: boolean
  /** Display an app-owned error, such as a failed stream or history refresh. */
  error?: string
  className?: string
}

/** A chat surface backed by app-owned state and server routes. */
export function AgentChat({ agent, entries, emptyState, renderEvent, renderReply, artifactHref, onWidgetPrompt, onResubmit, inputRequests, suggestions, sendDisabled, maxMessageLength, closed, error, className, onSend, uploadAttachment, onCancel, onLoadEarlier, onClose, onRespond }: AgentChatProps) {
  const titleId = useId()
  const controls = useAction()
  const [widgetDraft, setWidgetDraft] = useState<{ prompt: string; executionId: string }>()
  if (widgetDraft && (closed || !entries.some(entry => entry.id === widgetDraft.executionId))) {
    setWidgetDraft(undefined)
  }
  const active = entries.findLast(({ output }) => output.status === "pending" || output.status === "running")
  const { unsettled, cards, hasPendingInput } = transcriptInputState(entries, inputRequests)
  const pendingHint = useId()
  return (
    <section className={chatClass("trellis-agent-chat", className)} aria-labelledby={titleId}>
      <header className="trellis-agent-chat-header">
        <div className="trellis-agent-identity">
          <AgentAvatar agent={agent} />
          <div>
            <h2 id={titleId}>{agent.name}</h2>
            {agent.description && <p>{agent.description}</p>}
            {onClose && !closed && hasPendingInput && (
              <p id={pendingHint} role="status">Resolve pending questions and tool requests before closing.</p>
            )}
          </div>
        </div>
        {onClose && !closed && (
          <Button type="button" disabled={controls.pending || hasPendingInput}
            aria-describedby={hasPendingInput ? pendingHint : undefined}
            onClick={() => void controls.run(onClose, "Couldn't close the conversation. Try again.",
              "Refresh the chat and resolve pending requests before closing.")}>
            Close chat
          </Button>
        )}
      </header>
      <MessageScroller.Provider autoScroll>
        <MessageScroller.Root className="trellis-agent-chat-scroller">
          <MessageScroller.Viewport className="trellis-agent-chat-content" aria-label="Conversation messages">
            <MessageScroller.Content className="trellis-agent-transcript" aria-label="Conversation" aria-relevant="additions text">
              {onLoadEarlier && (
                <MessageScroller.Item className="trellis-agent-load-earlier">
                  <Button type="button" disabled={controls.pending} onClick={() => void controls.run(onLoadEarlier, "Couldn't load earlier messages. Try again.")}>Load earlier messages</Button>
                </MessageScroller.Item>
              )}
              <TranscriptRows entries={entries} emptyState={emptyState} renderEvent={renderEvent} renderReply={renderReply} artifactHref={artifactHref}
                onWidgetPrompt={closed || sendDisabled ? undefined : onWidgetPrompt ?? ((prompt, entry) => setWidgetDraft({ prompt, executionId: entry.id }))}
                onResubmit={closed ? undefined : onResubmit}
                maxMessageLength={maxMessageLength}
                resubmitDisabled={sendDisabled || Boolean(active)}
                unsettled={unsettled}
                inScroller />
              {cards.map(({ executionId, request }) => (
                <MessageScroller.Item key={request.id} messageId={`input:${request.id}`}>
                  <AgentInputCard request={request} disabled={closed || controls.pending} onRespond={onRespond ? (response) => onRespond(executionId, request.id, response) : undefined} />
                </MessageScroller.Item>
              ))}
            </MessageScroller.Content>
          </MessageScroller.Viewport>
          <MessageScroller.Button className="trellis-agent-button trellis-agent-scroll-to-latest">Jump to latest</MessageScroller.Button>
        </MessageScroller.Root>
      </MessageScroller.Provider>
      {(error || controls.error) && <p className="trellis-agent-chat-error trellis-agent-error" role="alert">{error || controls.error}</p>}
      {closed ? <p className="trellis-agent-closed" role="status">Conversation closed.</p> : (
        <AgentComposer
          onSend={onSend}
          uploadAttachment={uploadAttachment}
          onStop={active && onCancel ? () => onCancel(active.id) : undefined}
          sendDisabled={sendDisabled || Boolean(active) || controls.pending}
          maxMessageLength={maxMessageLength}
          suggestions={entries.length === 0 ? suggestions : undefined}
          promptSuggestion={widgetDraft}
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

  async function run(action: () => void | Promise<void>, failure: string, conflict?: string) {
    if (running.current) return false
    running.current = true
    setPending(true)
    setError("")
    try {
      await action()
      return true
    } catch (error) {
      setError(conflict && isInputConflict(error) ? conflict : failure)
      return false
    } finally {
      running.current = false
      setPending(false)
    }
  }

  return { pending, error, run }
}
