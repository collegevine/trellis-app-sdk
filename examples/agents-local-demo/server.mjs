import { serveLocalAgentDemo } from "../shared/local-agent-demo.mjs"

await serveLocalAgentDemo({
  entrypoint: import.meta.url,
  defaultPort: 4173,
  name: "Agent demo",
  assets: [
    ["/", ["index.html", "text/html; charset=utf-8"]],
    ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
    ["/styles.css", ["styles.css", "text/css; charset=utf-8"]]
  ]
})
