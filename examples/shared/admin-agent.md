# Local admin agent for both demos

Both demos can share one Orchestrator agent and immutable revision. The
revision uses synthetic enrollment data and six read-only MCP bindings. Each
demo keeps its own browser conversation history and sends requests through its
local SDK-backed server.

## Configure the local stack

Start the synthetic Rails, Trellis Tools, and Orchestrator fixture. Use the
matching Rails and Trellis Tools candidates that implement typed Apps ontology
grants and admin deployment trust. Use Docker (`VM_MODE=local`) and the Harness’s
standard Anthropic provider with a development `ANTHROPIC_API_KEY` in the
Orchestrator process. Set `V2_MCP_SERVERS` to the contents of
[`admin-agent-mcp-registry.json`](admin-agent-mcp-registry.json) and
`TRELLIS_API_URL` to `https://host.docker.internal/trellis/api/v1`.

Set the Rails `TRELLIS_V2_ADMIN_MCP_RESOURCES` map to the exact URLs of the
five `rails_admin` entries, keyed by their aliases `trellis`, `tinybird`,
`slate`, `salesforce`, and `databricks`. The TLS router sends those paths to
the synthetic Rails instance. Set Rails
`TRELLIS_V2_ADMIN_MCP_TRUSTED_DEPLOYMENT_UIDS` to a JSON array containing the
exact UID of each demo deployment that should have admin reads. Sign in as an
internal admin or a school platform admin at the fixture school. Ordinary
staff and constituent callers can exercise ontology through the same revision.
Enable the fixture connector credentials and Databricks reader. For the
Databricks connector check, configure the synthetic Rails fixture's school as
demo-eligible and route the check to the demo reader. Use matching Rails and
Databricks MCP builds so the connector uses the current token check and
`databricks_demo_sql` tool.

Configure Rails `TRELLIS_V2_MCP_READ_SCOPE` and Trellis Tools
`MCP_V2_READ_SCOPE` as `ontology:query:read`. The Docker Harness needs
the local TLS CA and the following
`V2_PROTECTED_MCP` configuration. The router sends the exchange to synthetic
Rails and the tool call to local Trellis Tools.

```json
{
  "alias": "ontology",
  "resource": "https://host.docker.internal/admin-mcp-demo-tools/mcp",
  "exchange_url": "https://host.docker.internal/admin-mcp-demo/trellis/api/v1/internal/orchestrator/mcp/token",
  "read_scope": "ontology:query:read"
}
```

Bind the Rails fixture to a new agent and revision ID. Set
`ADMIN_DEMO_ORCHESTRATOR_MANAGEMENT_TOKEN` to the local catalog credential,
then register those IDs. The provisioner enrolls the synthetic tenant, binds
the six configured MCP servers to it, and verifies the stored revision and
its exact tool policy. It allows the configured MCP reads and typed questions.
Use `--artifacts` only for the isolated synthetic fixture that exercises file
publication from the sandbox.

```sh
node examples/shared/provision-admin-agent.mjs \
  --url "$ORCHESTRATOR_URL" --tenant-id "$TENANT_ID" \
  --agent-id "$AGENT_ID" --revision-id "$REVISION_ID"
```

Each browser origin must match the canonical origin configured by its Rails
fixture. If you run both demos on their default ports at once, use a separate
Rails app deployment and manifest for each origin. Trust each deployment UID
separately. A redeploy or rollback needs a new trust entry. Each manifest
declares `mcp_enabled` as a boolean. Keep the matching operator and deployment
credentials beside the public manifest outside this repository. To enable direct browser
streams locally, configure Orchestrator's `V2_BROWSER_STREAM_PUBLIC_URL`
with its loopback base URL (including `/orchestrator` if configured) and
`V2_BROWSER_STREAM_SIGNING_KEY` with a dedicated, base64-encoded 32-byte key.

In the Agents demo, choose **Run the admin MCP connector
check** to run these reads with the model. In Enrollment Admin, select
**Fall 2025** and **North Campus**, then ask where to focus next cycle. The
enrollment analysis requires the synthetic Access fixture to serve
`enrollment_deposit_cohorts` through the protected ontology query.

| Connector | Demo tool |
| --- | --- |
| Trellis MCP | `list_agents` |
| Tinybird | `call_endpoint` with `agents__activity` |
| Slate | `list_tables` |
| Salesforce | `getUserInfo` |
| Databricks | `databricks_demo_sql` |
| Trellis Tools | `query_ontology` with synthetic student ID `4242` |

## How admin chat gets MCP in local development

The Rails admin chat builds MCP configuration from the agent's product, school,
and user. The `cv up agent` profile starts the local Harness, Orchestrator,
Trellis Tools, and Trellis MCP. The `cv up tinybird` profile starts Tinybird
Local and loads the reporting workspace. Rails pulls the workspace token from
the local service to mint a scoped, short-lived Tinybird JWT for each session.
Slate uses a Rails MCP endpoint with the product's Slate credential and a
read-only Direct SQL connection. Salesforce and Databricks have their own
credential or provisioning requirements.

The demo connector check uses synthetic upstream responses. Rails validates
the runtime grant, live role, and deployment UID. The protected ontology read
runs through local Trellis Tools with the same signed user or verified
constituent scope as a direct Apps read. Use the Harness tool events and
upstream fixture logs to verify what ran in a turn. The separate role matrix
exercised `list_agents`, `query_ontology`, and revocation on one pinned
revision. [Verification results](https://linear.app/collegevine/document/verification-results-appendix-74685cc152e0)
