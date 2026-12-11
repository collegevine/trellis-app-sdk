// @vitest-environment jsdom

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AgentComposer, AgentInputCard } from "./agent-ui.js"
import type { AgentInputRequest } from "./agents.js"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

function button(text: string): HTMLButtonElement {
  const match = [...container.querySelectorAll("button")].find(element => element.textContent === text)
  if (!match) throw new Error(`Expected button "${text}"`)
  return match
}

describe("agent chat interactions", () => {
  it.each([
    { confirmation: false, expected: "approved" },
    { confirmation: true, expected: "confirmed" }
  ] as const)("uses the $expected decision with confirmation=$confirmation", async ({ confirmation, expected }) => {
    const onRespond = vi.fn()
    const request: AgentInputRequest = {
      id: "approval", kind: "tool_approval", status: "pending",
      tool_approval: { tool_name: "Write", arguments: { path: "report.txt" }, confirmation_required: confirmation }
    }
    act(() => root.render(createElement(AgentInputCard, { request, onRespond })))
    if (confirmation) {
      act(() => button("Review approval").click())
      expect(onRespond).not.toHaveBeenCalled()
      expect(container.querySelector("details")?.open).toBe(true)
    }
    await act(async () => button(confirmation ? "Confirm tool call" : "Approve tool call").click())
    expect(onRespond).toHaveBeenCalledExactlyOnceWith({ outcome: expected })
  })

  it("keeps the draft after a failed send and clears it after retry succeeds", async () => {
    const onSend = vi.fn().mockRejectedValueOnce(new Error("Network unavailable")).mockResolvedValueOnce(undefined)
    const prompt = "Synthetic enrollment question"
    act(() => root.render(createElement(AgentComposer, { onSend, promptSuggestion: { prompt } })))
    const draft = container.querySelector("textarea")
    expect(draft?.value).toBe(prompt)

    await act(async () => button("Send").click())
    expect(onSend).toHaveBeenNthCalledWith(1, prompt)
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn't send")
    expect(draft?.value).toBe(prompt)

    await act(async () => button("Send").click())
    expect(onSend).toHaveBeenNthCalledWith(2, prompt)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(draft?.value).toBe("")
  })
})
