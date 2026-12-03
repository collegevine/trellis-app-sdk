# Enrollment admin demo

The dashboard and the Enrollment Admin agent use the same synthetic
enrollment dataset. The agent's immutable Orchestrator revision holds the
dataset in its system prompt. A React side panel uses the SDK's Agent UI Kit.
The demo submits each question with the selected term and campus, then polls
for the reply. The Docker Harness calls Anthropic through its standard
provider. The campus comparison chart keeps all campuses in view for the
selected term and highlights your selection.

## Run locally

Start the [shared local admin agent](../shared/admin-agent.md). Use a new
revision ID and update the Rails binding after changing `enrollment-data.json`.
Give the demo server the same `fixture-public.json` used by the local agent
demo, with the matching `fixture-credentials.json` beside it outside this
repository.

```sh
AGENTS_DEMO_FIXTURE=/path/to/fixture-public.json npm run demo:enrollment
```

Open [http://127.0.0.1:4174](http://127.0.0.1:4174). The listener is bound to
loopback. Set `AGENTS_DEMO_PORT` to use a different port.

## Try the assistant

- Ask **How are applications tracking?** to compare with the prior cycle.
- Ask **Where are we losing applicants?** to see the biggest funnel drop.
- Ask **Which campus needs attention?** to compare deposit conversion.
- Ask **Show the seeded record** to run the protected synthetic ontology read.
- Filter to one campus and repeat a question to see the answer change.
