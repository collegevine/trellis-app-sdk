import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { DemoError, serveLocalAgentDemo } from "../shared/local-agent-demo.mjs"

const data = JSON.parse(await readFile(new URL("enrollment-data.json", import.meta.url), "utf8"))

function contextMarkers(name) {
  return { start: `\n\n[${name}]\n`, end: `\n[/${name}]` }
}

const scopeContext = contextMarkers("ENROLLMENT_SCOPE")
const historyContexts = [scopeContext, contextMarkers("ENROLLMENT_LIVE_CONTEXT"), contextMarkers("ENROLLMENT_DEMO_CONTEXT")]

function enrollmentScope({ termId = data.defaultTermId, campusId = "all" }) {
  const term = data.terms.find(item => item.id === termId)
  const selected = campusId === "all" ? undefined : data.campuses.find(item => item.id === campusId)
  if (!term || (campusId !== "all" && !selected)) {
    throw new DemoError(400, "invalid_enrollment_scope", "Choose a valid enrollment term and campus.")
  }
  return { term: term.name, campus: selected?.name ?? "All campuses" }
}

function prepareText(text, input) {
  return text + scopeContext.start + JSON.stringify(enrollmentScope(input)) + scopeContext.end
}

function presentHistory(history) {
  return {
    ...history,
    entries: history.entries.map(entry => {
      const { text } = entry.event
      const markers = historyContexts.find(({ end }) => text?.endsWith(end))
      if (!markers) return entry
      const start = text.lastIndexOf(markers.start)
      if (start < 0) return entry
      try {
        const { term, campus } = JSON.parse(text.slice(start + markers.start.length, -markers.end.length))
        if (typeof term !== "string" || typeof campus !== "string") return entry
        return {
          ...entry,
          event: { ...entry.event, text: text.slice(0, start), enrollmentScope: `${term} · ${campus}` }
        }
      } catch {
        return entry
      }
    })
  }
}

const assistantBundle = new URL("../../dist/enrollment-admin-demo/assistant.js", import.meta.url)
await build({
  entryPoints: [fileURLToPath(new URL("assistant.jsx", import.meta.url))],
  outfile: fileURLToPath(assistantBundle),
  bundle: true,
  format: "esm",
  platform: "browser",
  jsx: "automatic",
  minify: true
})

await serveLocalAgentDemo({
  entrypoint: import.meta.url,
  defaultPort: 4174,
  name: "Enrollment admin demo",
  prepareText,
  presentHistory,
  assets: [
    ["/", ["index.html", "text/html; charset=utf-8"]],
    ["/dashboard.js", ["dashboard.js", "text/javascript; charset=utf-8"]],
    ["/assistant.js", [assistantBundle, "text/javascript; charset=utf-8"]],
    ["/dashboard.css", ["dashboard.css", "text/css; charset=utf-8"]],
    ["/agent-ui.css", [import.meta.resolve("@collegevine/trellis-app-sdk/agent-ui.css"), "text/css; charset=utf-8"]],
    ["/panel.css", ["panel.css", "text/css; charset=utf-8"]],
    ["/enrollment-data.json", ["enrollment-data.json", "application/json; charset=utf-8"]]
  ]
})
