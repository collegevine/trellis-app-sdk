import { useId, useRef, useState } from "react"
import type { FormEvent } from "react"
import { Button, Item, ItemActions, ItemContent, ItemTitle } from "./agent-elements.js"
import type { AgentInputDecision, AgentInputRequest, AgentQuestion, AgentToolEffect } from "./agents.js"

export interface AgentInputCardProps {
  request: AgentInputRequest
  /** Omit for read-only input from a historical session. */
  onRespond?: (response: AgentInputDecision) => void | Promise<void>
  disabled?: boolean
}

export const toolEffectText: Record<AgentToolEffect["status"], string> = {
  queued: "Tool call queued.",
  dispatching: "Tool call started.",
  succeeded: "The tool call succeeded.",
  failed: "The tool reported a failure.",
  ambiguous: "The tool outcome is unknown.",
  not_dispatched: "The tool call did not start."
}

// A host may reject with either a Response or its own error carrying the status.
export function isInputConflict(error: unknown): boolean {
  return typeof error === "object" && error !== null && "status" in error && error.status === 409
}

/** A durable question or tool approval in an agent conversation. */
export function AgentInputCard({ request, ...props }: AgentInputCardProps) {
  if (request.status === "pending") {
    return <PendingInputCard key={request.id} request={request} {...props} />
  }

  const outcomes = {
    answered: "Questions answered",
    dismissed: "Questions dismissed",
    approved: "Tool approved",
    denied: "Tool denied"
  }
  const outcome = request.response?.outcome
  const label = outcome ? outcomes[outcome] : "Input request resolved"

  const effect = request.kind === "tool_approval" && request.tool_effect
  return <p className="trellis-agent-input-resolution">{label}{effect ? ` · ${toolEffectText[effect.status]}` : null}</p>
}

function PendingInputCard({ request, onRespond, disabled }: AgentInputCardProps) {
  const headingId = useId()
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [reviewingConfirmation, setReviewingConfirmation] = useState(false)
  const requiresConfirmation = request.kind === "tool_approval" && request.tool_approval.confirmation_required
  const unavailable = disabled || busy || !onRespond

  async function respond(response: AgentInputDecision) {
    if (unavailable || inFlight.current || !onRespond) return
    inFlight.current = true
    setBusy(true)
    setError("")
    try {
      await onRespond(response)
    } catch (error) {
      setError(isInputConflict(error)
        ? "Refresh the chat to see the current decision."
        : "Could not submit your response. Try again.")
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  function submitAnswers(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (request.kind !== "question" || unavailable || inFlight.current) return

    const data = new FormData(event.currentTarget)
    const entries = request.question.questions.map((question, index) => {
      const values = data.getAll(questionName(index)).filter((value): value is string => typeof value === "string")
      const custom = data.get(customAnswerName(index))
      if (typeof custom === "string" && custom.trim()) values.push(custom.trim())
      return [question.id, values.join(", ")] as const
    }).filter(([, value]) => value)

    if (entries.length === 0) {
      setError("Answer at least one question before submitting.")
      return
    }
    const encoder = new TextEncoder()
    if (entries.some(([, value]) => encoder.encode(value).length > 2048)) {
      setError("Shorten your answers before submitting.")
      return
    }
    void respond({ outcome: "answered", answers: Object.fromEntries(entries) })
  }

  return (
    <Item className="trellis-agent-input-card" role="region" aria-labelledby={headingId} aria-busy={busy}>
      <ItemContent className="trellis-agent-input-content">
        <ItemTitle as="h3" id={headingId} className="trellis-agent-input-title">
          {request.kind === "question" ? "Agent questions" : "Tool approval requested"}
        </ItemTitle>
        {request.kind === "question" ? (
          <form className="trellis-agent-input-form" onSubmit={submitAnswers}>
            {request.question.questions.map((question, index) => (
              <QuestionField key={question.id} question={question} index={index} disabled={unavailable} />
            ))}
            <ItemActions className="trellis-agent-input-actions">
              <Button variant="outline" type="button" disabled={unavailable} onClick={() => void respond({ outcome: "dismissed" })}>
                Dismiss questions
              </Button>
              <Button variant="default" type="submit" disabled={unavailable || request.question.questions.length === 0}>
                Submit answers
              </Button>
            </ItemActions>
          </form>
        ) : (
          <>
            <p className="trellis-agent-input-tool"><code>{request.tool_approval.tool_name}</code></p>
            {requiresConfirmation && (
              <p className="trellis-agent-input-description" role="status">
                {reviewingConfirmation
                  ? "Review the tool and its arguments before confirming."
                  : "This high-impact tool call requires explicit confirmation."}
              </p>
            )}
            {Object.keys(request.tool_approval.arguments).length > 0 && (
              <details className="trellis-agent-input-arguments" open={!requiresConfirmation || reviewingConfirmation}>
                <summary>Tool arguments</summary>
                <pre>{JSON.stringify(request.tool_approval.arguments, null, 2)}</pre>
              </details>
            )}
          </>
        )}
      </ItemContent>
      {request.kind === "tool_approval" && (
        <ItemActions className="trellis-agent-input-actions">
          <Button variant="outline" type="button" disabled={unavailable} onClick={() => void respond({ outcome: "denied" })}>
            Deny tool call
          </Button>
          {reviewingConfirmation && requiresConfirmation ? (
            <>
              <Button key="back" variant="outline" type="button" disabled={unavailable} onClick={() => setReviewingConfirmation(false)}>
                Back
              </Button>
              <Button key="confirm" variant="default" type="button" disabled={unavailable} onClick={() => void respond({ outcome: "confirmed" })}>
                Confirm tool call
              </Button>
            </>
          ) : (
            <Button key="approve" variant="default" type="button" disabled={unavailable} onClick={() => {
              if (requiresConfirmation) setReviewingConfirmation(true)
              else void respond({ outcome: "approved" })
            }}>
              {requiresConfirmation ? "Review approval" : "Approve tool call"}
            </Button>
          )}
        </ItemActions>
      )}
      {error && <p className="trellis-agent-input-error" role="alert">{error}</p>}
    </Item>
  )
}

function questionName(index: number): string {
  return `agent-question-${index}`
}

function customAnswerName(index: number): string {
  return `${questionName(index)}-custom`
}

function QuestionField({ question, index, disabled }: { question: AgentQuestion; index: number; disabled: boolean }) {
  const fieldId = useId()
  const [choice, setChoice] = useState<number | null>(null)
  const [customAnswer, setCustomAnswer] = useState("")
  const name = questionName(index)
  const customName = customAnswerName(index)
  const { header, text, options, multi_select } = question

  if (!options?.length) {
    return (
      <div className="trellis-agent-input-question">
        <label htmlFor={fieldId}>
          {header && <span className="trellis-agent-input-topic">{header}</span>}
          {text}
        </label>
        <textarea id={fieldId} name={customName} rows={2} disabled={disabled} />
      </div>
    )
  }

  return (
    <fieldset className="trellis-agent-input-question" disabled={disabled}>
      <legend>
        {header && <span className="trellis-agent-input-topic">{header}</span>}
        {text}
      </legend>
      {options.map((option, optionIndex) => (
        <label key={optionIndex} className="trellis-agent-input-choice">
          <input
            type={multi_select ? "checkbox" : "radio"}
            name={name}
            value={option.label}
            checked={multi_select ? undefined : choice === optionIndex}
            onChange={multi_select ? undefined : () => {
              setChoice(optionIndex)
              setCustomAnswer("")
            }}
          />
          <span>
            {option.label}
            {option.description && <span className="trellis-agent-input-description">{option.description}</span>}
          </span>
        </label>
      ))}
      <label htmlFor={fieldId}>Custom answer</label>
      <textarea
        id={fieldId}
        name={customName}
        rows={2}
        value={customAnswer}
        onChange={(event) => {
          setCustomAnswer(event.target.value)
          if (!multi_select) setChoice(null)
        }}
      />
    </fieldset>
  )
}
