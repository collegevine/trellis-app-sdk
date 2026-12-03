# Enrollment admin demo

The dashboard and the Enrollment Admin agent use the same synthetic
enrollment dataset. The agent's immutable Orchestrator revision holds the
dataset in its system prompt. A React side panel uses the SDK's Agent UI Kit.
The demo submits each question with the selected term and campus, then polls
for the reply. The Docker Harness calls Anthropic through its standard
provider. The campus comparison chart keeps all campuses in view for the
selected term and highlights your selection.

## Run locally

Start the local enrollment Apps pilot with `VM_MODE=local`, a Docker Harness
image using the standard Anthropic provider, and a development
`ANTHROPIC_API_KEY` in the Orchestrator process environment. Bind the fixture
Rails deployment to the enrollment agent and revision. Use `provision-agent.mjs`
to register both IDs with the local Orchestrator. Set
`ENROLLMENT_ORCHESTRATOR_MANAGEMENT_TOKEN` to the local catalog credential.

```sh
node examples/enrollment-admin-demo/provision-agent.mjs \
  --tenant-id "$TENANT_ID" --agent-id "$AGENT_ID" --revision-id "$REVISION_ID"
```

The script reads back and verifies the revision. Use a new revision ID and
update the Rails binding after changing `enrollment-data.json`. Use `--url`
if the enrollment Orchestrator is listening on a different port.

Give the demo server the enrollment pilot's `fixture-public.json`, with the matching
`fixture-credentials.json` beside it and outside this repository.

```sh
AGENTS_DEMO_FIXTURE=/path/to/fixture-public.json npm run demo:enrollment
```

Open [http://127.0.0.1:4174](http://127.0.0.1:4174). The listener is bound to
loopback. Set `AGENTS_DEMO_PORT` to use a different port.

## Try the assistant

- Ask **How are applications tracking?** to compare with the prior cycle.
- Ask **Where are we losing applicants?** to see the biggest funnel drop.
- Ask **Which campus needs attention?** to compare deposit conversion.
- Filter to one campus and repeat a question to see the answer change.
