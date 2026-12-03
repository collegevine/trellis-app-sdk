# Local agent demo

This browser demo uses the built SDK to submit turns to the synthetic Apps
pilot, stream replies, read conversation history, and respond to typed input.
The shared Agent UI Kit renders the chat, composer, and input cards. The demo owns
conversation navigation and the workflow shortcuts. The local demo server
signs a fixture session and uses the SDK's authenticated Rails client to
request a grant. The browser streams directly from Orchestrator, resumes
interrupted streams using the last event ID, and reads the saved reply once
after the turn finishes.

## Start the app

Start the [shared local admin agent](../shared/admin-agent.md). Give the demo
server the `fixture-public.json` for its Rails fixture. Keep the matching
`fixture-credentials.json` beside it, outside this repository.

From the SDK repository root:

```sh
AGENTS_DEMO_FIXTURE=/path/to/fixture-public.json npm run demo:agents
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). Set `AGENTS_DEMO_PORT`
to use another port. The demo accepts connections on loopback only.
The Rails fixture must use the demo's exact web origin as its canonical app
origin. Set `AGENTS_DEMO_STREAM_ORIGIN` if the local Orchestrator uses an
origin other than `http://127.0.0.1:35925`.

## Demo walkthrough

- Choose **Run the admin MCP connector check** to exercise all six synthetic
  MCP reads through the shared agent.
- Choose **Show the seeded record** to run a protected ontology read against
  the local synthetic data.
- Choose **Ask me which campus to use**, select an answer, and watch the
  continuation appear in the conversation.
- Choose **Compare enrollment conversion across campuses**, then use **Stop**
  while the turn is running if you want to try cancellation.
- Close the conversation to end the server-side session. You can still read
  its history or start a fresh conversation.

The Docker Harness uses the standard Anthropic provider. Approval controls
appear when the runtime supplies a tool approval request.
