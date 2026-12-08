import { readFile } from "node:fs/promises"
import { parseArgs } from "node:util"

const agentName = "Local Trellis Admin"
const defaultModel = "claude-sonnet-4-6"
const defaultOrchestrator = "http://127.0.0.1:35925/orchestrator/"
const aidCohortQuery = "SELECT aid_status, COUNT(*) AS admitted, SUM(deposited) AS deposited FROM enrollment_deposit_cohorts WHERE term = 'fall-2025' AND campus = 'north' GROUP BY aid_status ORDER BY aid_status"
const mcpServers = {
  ontology: "admin-synthetic-ontology",
  trellis: "admin-synthetic-trellis",
  tinybird: "admin-synthetic-tinybird",
  slate: "admin-synthetic-slate",
  salesforce: "admin-synthetic-salesforce",
  databricks: "admin-synthetic-databricks"
}
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"])

const usage = `Usage: node examples/shared/provision-admin-agent.mjs \
--tenant-id TENANT --agent-id UUID --revision-id UUID [--url URL] [--model MODEL] [--core] [--artifacts]

Set ADMIN_DEMO_ORCHESTRATOR_MANAGEMENT_TOKEN to the local catalog credential.
The IDs must match the shared synthetic Rails app's agent and revision binding.
Use --core for the enrollment dataset and typed questions without MCP bindings.
Use --artifacts to enable files and artifact publication in the synthetic sandbox.`

function connectorInstructions() {
  return [
    "When the user asks for the seeded record or protected MCP read, call mcp__ontology__query_ontology with data_schema studentlife, sql exactly SELECT id FROM students WHERE id = 4242 LIMIT 1, and max_rows 1. Report the returned student ID only after the tool succeeds. If the tool fails, say so. Keep ontology requests read-only and within the synthetic fixture.",
    [
      "When asked about deposit conversion by financial-aid status or where North Campus should focus next cycle, check the selected term and campus.",
      "For Fall 2025 and North Campus, retrieve the cohorts using mcp__ontology__query_ontology with data_schema studentlife, max_rows 2, and this exact SQL:",
      aidCohortQuery,
      "Compare the deposit rates using the returned admitted and deposited counts. Give one practical recommendation for the next cycle and one measure of success. Treat any difference as an association.",
      "Name the source as the enrollment ontology for Fall 2025, North Campus. Give a concise answer that fits in the dashboard side panel. The dashboard data below does not contain the aid cohorts.",
      "The aid breakdown is available only for Fall 2025 and North Campus. If the tool fails or the user selects a different scope, say the breakdown is unavailable for that request."
    ].join("\n"),
    [
      'When the user asks to "Run the admin MCP connector check", make all six read calls for this turn.',
      'Call mcp__trellis__list_agents, mcp__slate__list_tables, and mcp__salesforce__getUserInfo with {}.',
      'Call mcp__tinybird__call_endpoint with {"endpoint_name":"agents__activity"}.',
      'Call mcp__databricks__databricks_demo_sql with {"statement":"SELECT 416 AS demo_marker"}.',
      'Call mcp__ontology__query_ontology with the seeded record query above.',
      'After the calls complete, give one short line per connector with its observed result or error. Continue checking the other connectors if one fails.'
    ].join("\n")
  ]
}

function adminPrompt(data, core) {
  return [
    core
      ? "You are the local Trellis admin assistant. Answer questions about the synthetic enrollment dashboard."
      : "You are the local Trellis admin assistant. You can read the synthetic admin MCP fixtures or answer questions about the synthetic enrollment dashboard.",
    ...(core ? [] : connectorInstructions()),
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

async function revisionToolPolicy(servers, artifacts) {
  const policy = { AskUserQuestion: "approval_required" }
  if (artifacts) {
    policy["mcp__attachments__read_attachment"] = "auto_run"
    policy.Write = "auto_run"
    policy.mcp__artifacts__show_artifact = "auto_run"
  }
  if (Object.keys(servers).length) {
    const registry = JSON.parse(await readFile(new URL("./admin-agent-mcp-registry.json", import.meta.url), "utf8"))
    for (const [alias, reference] of Object.entries(servers)) {
      const entry = registry[reference]
      if (!Array.isArray(entry?.allowed_tools)) throw new Error(`Missing demo read tools for ${alias}`)
      for (const tool of entry.allowed_tools) policy[`mcp__${alias}__${tool}`] = "auto_run"
    }
  }
  return policy
}

function entriesMatch(stored, requested) {
  return stored && Object.keys(stored).length === Object.keys(requested).length &&
    Object.entries(requested).every(([key, value]) => stored[key] === value)
}

function apiUrl(value) {
  const url = new URL(value)
  if (!loopbackHosts.has(url.hostname) || !["http:", "https:"].includes(url.protocol) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error("Use a loopback Orchestrator URL without credentials, a query, or a fragment")
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/"
  return new URL("api/v2/", url)
}

async function request(url, headers, method, body) {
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
  if (!response.ok) {
    throw new Error(`${method} ${url.pathname} returned HTTP ${response.status}`)
  }
  return response
}

async function main() {
  const { values } = parseArgs({ options: {
    help: { type: "boolean", short: "h" },
    core: { type: "boolean", default: false },
    artifacts: { type: "boolean", default: false },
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
  const api = apiUrl(values.url)
  const tenantUrl = new URL(`tenants/${tenantId}`, api)
  const bindingsUrl = new URL(`tenants/${tenantId}/bindings`, api)
  const agentUrl = new URL(`agents/${agentId}`, api)
  const revisionUrl = new URL(`agents/${agentId}/revisions/${revisionId}`, api)
  const model = values.model.trim()
  if (!model) throw new Error("--model cannot be empty")
  const token = process.env.ADMIN_DEMO_ORCHESTRATOR_MANAGEMENT_TOKEN?.trim()
  if (!token) throw new Error("Set ADMIN_DEMO_ORCHESTRATOR_MANAGEMENT_TOKEN")

  const data = JSON.parse(await readFile(new URL("../enrollment-admin-demo/enrollment-data.json", import.meta.url), "utf8"))
  const prompt = adminPrompt(data, values.core)
  const servers = values.core ? {} : mcpServers
  const toolPolicy = await revisionToolPolicy(servers, values.artifacts)
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "X-Tenant-ID": tenantId
  }

  await request(tenantUrl, headers, "PUT")
  if (Object.keys(servers).length) {
    await request(bindingsUrl, headers, "PUT", {
      mcp_servers: Object.values(servers), webhook_destinations: [], usage_destinations: []
    })
  }
  const agent = await (await request(agentUrl, headers, "PUT", { name: agentName })).json()
  if (agent.id !== agentId || agent.tenant_id !== tenantId || agent.name !== agentName) {
    throw new Error("The Orchestrator returned an unexpected admin agent")
  }
  await request(revisionUrl, headers, "PUT", {
    model, system_prompt: prompt, mcp_servers: servers, tool_policy: toolPolicy
  })
  const revision = await (await request(revisionUrl, headers, "GET")).json()
  const storedServers = revision.mcp_servers ?? {}
  if (revision.id !== revisionId || revision.tenant_id !== tenantId || revision.agent_id !== agentId ||
      revision.model !== model || revision.system_prompt !== prompt ||
      !entriesMatch(storedServers, servers) || !entriesMatch(revision.tool_policy, toolPolicy)) {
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
