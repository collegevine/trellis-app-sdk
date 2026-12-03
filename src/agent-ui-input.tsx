import { useId, useRef, useState } from "react"
import type { FormEvent } from "react"
import type { AgentInputRequest, AgentInputResponse, AgentQuestion } from "./agents.js"

export interface AgentInputCardProps {
  request: AgentInputRequest
  onRespond?: (response: AgentInputResponse) => void | Promise<void>
  disabled?: boolean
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
  const label = request.status === "expired"
    ? "Input request expired"
    : outcome ? outcomes[outcome] : "Input request resolved"

  return <p className="trellis-agent-input-resolution">{label}</p>
}

function PendingInputCard({ request, onRespond, disabled }: AgentInputCardProps) {
  const headingId = useId()
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const unavailable = disabled || busy || !onRespond

  async function respond(response: AgentInputResponse) {
    if (unavailable || inFlight.current || !onRespond) return
    inFlight.current = true
    setBusy(true)
    setError("")
    try {
      await onRespond(response)
    } catch {
      setError("Could not submit your response. Try again.")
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
      const answer = question.options?.length ? values.join(", ") : (values[0]?.trim() ?? "")
      return [question.id, answer] as const
    })

    if (entries.length === 0 || entries.some(([, value]) => !value)) {
      setError("Answer each question before submitting.")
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
    <section className="trellis-agent-input-card" aria-labelledby={headingId} aria-busy={busy}>
      <h3 id={headingId} className="trellis-agent-input-title">
        {request.kind === "question" ? "Agent questions" : "Tool approval requested"}
      </h3>
      {request.kind === "question" ? (
        <form className="trellis-agent-input-form" onSubmit={submitAnswers}>
          {request.question.questions.map((question, index) => (
            <QuestionField key={question.id} question={question} index={index} disabled={unavailable} />
          ))}
          <div className="trellis-agent-input-actions">
            <button type="button" disabled={unavailable} onClick={() => void respond({ outcome: "dismissed" })}>
              Dismiss questions
            </button>
            <button type="submit" disabled={unavailable || request.question.questions.length === 0}>
              Submit answers
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="trellis-agent-input-tool"><code>{request.tool_approval.tool_name}</code></p>
          {Object.keys(request.tool_approval.arguments).length > 0 && (
            <details className="trellis-agent-input-arguments">
              <summary>Tool arguments</summary>
              <pre>{JSON.stringify(request.tool_approval.arguments, null, 2)}</pre>
            </details>
          )}
          <div className="trellis-agent-input-actions">
            <button type="button" disabled={unavailable} onClick={() => void respond({ outcome: "denied" })}>
              Deny tool call
            </button>
            <button type="button" disabled={unavailable} onClick={() => void respond({ outcome: "approved" })}>
              Approve tool call
            </button>
          </div>
        </>
      )}
      {error && <p className="trellis-agent-input-error" role="alert">{error}</p>}
    </section>
  )
}

function questionName(index: number): string {
  return `agent-question-${index}`
}

function QuestionField({ question, index, disabled }: { question: AgentQuestion; index: number; disabled: boolean }) {
  const fieldId = useId()
  const name = questionName(index)
  const { header, text, options, multi_select } = question

  if (!options?.length) {
    return (
      <div className="trellis-agent-input-question">
        <label htmlFor={fieldId}>
          {header && <span className="trellis-agent-input-topic">{header}</span>}
          {text}
        </label>
        <textarea id={fieldId} name={name} rows={2} required disabled={disabled} />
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
          <input type={multi_select ? "checkbox" : "radio"} name={name} value={option.label} required={!multi_select} />
          <span>
            {option.label}
            {option.description && <span className="trellis-agent-input-description">{option.description}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  )
}
