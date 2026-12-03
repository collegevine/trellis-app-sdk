# Local admin agent for both demos

Both demos use one synthetic Rails app, Orchestrator agent and immutable
revision. The revision combines the synthetic enrollment dataset with a managed
read-only ontology MCP tool. Each browser still owns its conversation IDs and
storage. The demos send requests through their local SDK-backed servers.

## Configure the local stack

Start the local Rails, Trellis Tools, and Orchestrator fixture. Use Docker
(`VM_MODE=local`) and the Harness's standard Anthropic provider with a development
`ANTHROPIC_API_KEY` in the Orchestrator process. Configure the Orchestrator with
[`admin-agent-mcp-registry.json`](admin-agent-mcp-registry.json) as
`V2_MCP_SERVERS`. That registry grants the synthetic tenant and Rails origin
access to `query_ontology` only.

The Docker Harness needs the local TLS CA and the following `V2_PROTECTED_MCP`
configuration. The TLS router forwards the exchange to the shared synthetic
Rails instance and the tool request to the local Trellis Tools instance.

```json
{
  "alias": "ontology",
  "resource": "https://host.docker.internal/admin-tools/mcp",
  "exchange_url": "https://host.docker.internal/admin/trellis/api/v1/internal/orchestrator/mcp/token",
  "read_scope": "ontology:query:read"
}
```

Bind the Rails fixture to a new agent and revision ID. Set
`ADMIN_DEMO_ORCHESTRATOR_MANAGEMENT_TOKEN` to the local catalog credential,
then register those IDs. The provisioner verifies the stored revision.

```sh
node examples/shared/provision-admin-agent.mjs \
  --tenant-id "$TENANT_ID" --agent-id "$AGENT_ID" --revision-id "$REVISION_ID"
```

Use the same `AGENTS_DEMO_FIXTURE` manifest for both apps. The matching operator
and deployment credentials stay beside the public manifest outside
this repository. Try **Show the seeded record** in either app to exercise the
authorized MCP call for synthetic student ID `4242`.

## How admin chat gets MCP in local development

The Rails admin chat builds MCP configuration from the agent's product, school,
and user. The `cv up agent` profile starts the local Harness, Orchestrator,
Trellis Tools, and Trellis MCP. The `cv up tinybird` profile starts Tinybird
Local and loads the reporting workspace. Rails pulls the workspace token from
the local service to mint a scoped, short-lived Tinybird JWT for each session.
Slate uses a Rails MCP endpoint with the product's Slate credential and a
read-only Direct SQL connection. Salesforce and Databricks have their own
credential or provisioning requirements.

The current v2 registry accepts scoped HTTPS references. The protected runtime
exchange supports the ontology read scopes. Adding live Slate or Tinybird to
this v2 agent needs an integration for their session and product credentials.
The local example exercises the protected Trellis Tools route with synthetic
data and a real native model invocation.
