import { buildAgentDemoClient, serveLocalAgentDemo } from "../shared/local-agent-demo.mjs"

const clientAssets = await buildAgentDemoClient(
  new URL("app.jsx", import.meta.url),
  new URL("../../dist/agents-local-demo/app.js", import.meta.url)
)

await serveLocalAgentDemo({
  entrypoint: import.meta.url,
  defaultPort: 4173,
  name: "Agent demo",
  assets: [
    ["/", ["index.html", "text/html; charset=utf-8"]],
    ...clientAssets,
    ["/styles.css", ["styles.css", "text/css; charset=utf-8"]]
  ]
})
