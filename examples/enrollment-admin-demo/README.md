# Enrollment admin demo

The dashboard and the Enrollment Admin agent use the same synthetic
enrollment dataset. The agent's immutable Orchestrator revision holds the
dataset in its system prompt. A React side panel uses the SDK's Agent UI Kit.
The demo submits each question with the selected term and campus, streams the
reply directly from Orchestrator, and reads the saved result after the turn
finishes. The Docker Harness calls Anthropic through its standard provider.
The campus comparison chart
keeps all campuses in view for the selected term and highlights your selection.

## Run locally

Start the [shared local admin agent](../shared/admin-agent.md). Use a new
revision ID and update the Rails binding after changing `enrollment-data.json`.
Give the demo server the `fixture-public.json` for its Rails fixture, with
the matching `fixture-credentials.json` beside it outside this repository.

```sh
AGENTS_DEMO_FIXTURE=/path/to/fixture-public.json npm run demo:enrollment
```

Open [http://127.0.0.1:4174](http://127.0.0.1:4174). The listener is bound to
loopback. Set `AGENTS_DEMO_PORT` to use a different port.
The Rails fixture must use the demo's exact web origin as its canonical app
origin. Set `AGENTS_DEMO_STREAM_ORIGIN` if the local Orchestrator uses an
origin other than `http://127.0.0.1:35925`.

## Try the assistant

- Ask **How are applications tracking?** to compare with the prior cycle.
- Ask **Where are we losing applicants?** to see the biggest funnel drop.
- Ask **Which campus needs attention?** to compare deposit conversion.
- Select **Fall 2025** and **North Campus**, then ask **Where should North
  Campus focus next cycle?** The agent reads synthetic aid cohorts through
  the protected enrollment ontology, compares their deposit rates, and
  recommends an outreach priority. The shared Access fixture must include
  the enrollment cohort query for this walkthrough.
