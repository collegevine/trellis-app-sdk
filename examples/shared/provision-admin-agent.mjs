import { readFile } from "node:fs/promises"
import { parseArgs } from "node:util"

const agentName = "Local Trellis Admin"
const defaultModel = "claude-sonnet-4-6"
const defaultOrchestrator = "http://127.0.0.1:35885/orchestrator/"
const mcpServers = { ontology: "admin-synthetic-ontology" }
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"])

const usage = `Usage: node examples/shared/provision-admin-agent.mjs \
--tenant-id TENANT --agent-id UUID --revision-id UUID [--url URL] [--model MODEL]

Set ADMIN_DEMO_ORCHESTRATOR_MANAGEMENT_TOKEN to the local catalog credential.
The IDs must match the shared synthetic Rails app's agent and revision binding.`

function adminPrompt(data) {
  return [
    "You are the local Trellis admin assistant. You can read the synthetic ontology through the managed ontology MCP tool or answer questions about the synthetic enrollment dashboard.",
    "When the user asks for the seeded record or protected MCP read, call mcp__ontology__query_ontology with data_schema studentlife, sql exactly SELECT id FROM students WHERE id = 4242 LIMIT 1, and max_rows 1. Report the returned student ID only after the tool succeeds. If the tool fails, say so. Keep ontology requests read-only and within the synthetic fixture.",
    "When the user asks you to ask what campus to use, use AskUserQuestion with North Campus and South Campus as the two options if the tool is available. Use the selected campus in a follow-up answer.",
    "Use the final [ENROLLMENT_SCOPE] block in the current message to read the selected term and campus. The block is appended by the dashboard. All campuses means sum across campuses in the selected term. Scope each answer to the current selection even if a previous turn used a different one.",
    "Use the synthetic data below for dashboard calculations. If a dashboard question has no scope, default to the latest term across all campuses. Say when the requested figures are unavailable. Answer in concise plain text or short bullets and name the scope when useful.",
    "The applications and priorApplications arrays are monthly counts in the order given by months. Sum the selected monthly counts for totals. The priorApplications array is the comparison cycle for that term. Admitted, deposited, and enrolled are term totals. Compare applications to admits, admits to deposits, and deposits to enrollment for stepwise conversion. State the denominator when reporting a rate.",
    `Synthetic enrollment data (JSON)\n${JSON.stringify(data)}`
  ].join("\n\n")
}

function requireId(value, flag) {
  if (!uuidPattern.test(value ?? "")) throw new Error(`${flag} must be a UUID`)
  return value.toLowerCase()
}

function catalogUrl(value) {
  const url = new URL(value)
  if (!loopbackHosts.has(url.hostname) || !["http:", "https:"].includes(url.protocol) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error("Use a loopback Orchestrator URL without credentials, a query, or a fragment")
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/"
  return new URL("api/v2/agents/", url)
}

async function catalogRequest(url, headers, body) {
  const method = body ? "PUT" : "GET"
  const response = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(10_000)
  })
  if (response.status === 409) {
    throw new Error(`${method} ${url.pathname} found a conflicting immutable catalog entry. Use a new ID for changed configuration.`)
  }
  if (response.status !== 200 && !(method === "PUT" && response.status === 201)) {
    throw new Error(`${method} ${url.pathname} returned HTTP ${response.status}`)
  }
  return response.json()
}

async function main() {
  const { values } = parseArgs({ options: {
    help: { type: "boolean", short: "h" },
    "tenant-id": { type: "string" },
    "agent-id": { type: "string" },
    "revision-id": { type: "string" },
    url: { type: "string", default: defaultOrchestrator },
    model: { type: "string", default: defaultModel }
  } })
  if (values.help) {
    console.log(usage)
    return
  }

  const tenantId = requireId(values["tenant-id"], "--tenant-id")
  const agentId = requireId(values["agent-id"], "--agent-id")
  const revisionId = requireId(values["revision-id"], "--revision-id")
  const agentUrl = new URL(agentId, catalogUrl(values.url))
  const revisionUrl = new URL(`${agentUrl.pathname}/revisions/${revisionId}`, agentUrl)
  const model = values.model.trim()
  if (!model) throw new Error("--model cannot be empty")
  const token = process.env.ADMIN_DEMO_ORCHESTRATOR_MANAGEMENT_TOKEN?.trim()
  if (!token) throw new Error("Set ADMIN_DEMO_ORCHESTRATOR_MANAGEMENT_TOKEN")

  const data = JSON.parse(await readFile(new URL("../enrollment-admin-demo/enrollment-data.json", import.meta.url), "utf8"))
  const prompt = adminPrompt(data)
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "X-Tenant-ID": tenantId
  }

  const agent = await catalogRequest(agentUrl, headers, { name: agentName })
  if (agent.id !== agentId || agent.tenant_id !== tenantId || agent.name !== agentName) {
    throw new Error("The Orchestrator returned an unexpected admin agent")
  }
  await catalogRequest(revisionUrl, headers, { model, system_prompt: prompt, mcp_servers: mcpServers })
  const revision = await catalogRequest(revisionUrl, headers)
  if (revision.id !== revisionId || revision.tenant_id !== tenantId || revision.agent_id !== agentId ||
      revision.model !== model || revision.system_prompt !== prompt ||
      Object.keys(revision.mcp_servers ?? {}).length !== 1 || revision.mcp_servers?.ontology !== mcpServers.ontology) {
    throw new Error("The stored admin agent revision does not match the requested configuration")
  }
  console.log(`Admin agent ${agentId}, revision ${revisionId}, is ready for tenant ${tenantId} with ${model}.`)
}

try {
  await main()
} catch (error) {
  console.error(`Admin catalog setup failed: ${error.message}`)
  process.exitCode = 1
}
