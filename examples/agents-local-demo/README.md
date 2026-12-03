# Local agent demo

This browser demo uses the built SDK to submit turns to the synthetic Apps
pilot, read results and conversation history, and respond to typed input. The
shared Agent UI Kit renders the chat, composer, and input cards. The demo owns
conversation navigation and the workflow shortcuts. The browser only calls
the local demo server, which signs a fixture session and uses the SDK's
authenticated Rails client.

## Start the app

Start a local Rails, Orchestrator, Docker Harness, and Trellis Tools pilot
configured for synthetic school `20000000-0000-4000-8000-000000000007`. Give the
demo server the pilot's `fixture-public.json`. Keep the matching
`fixture-credentials.json` beside it, outside this repository.

From the SDK repository root:

```sh
AGENTS_DEMO_FIXTURE=/path/to/fixture-public.json npm run demo:agents
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). Set `AGENTS_DEMO_PORT`
to use another port. The demo accepts connections on loopback only.

## Demo walkthrough

- Choose **Show the seeded record** to run a protected ontology read against
  the local synthetic data.
- Choose **Ask me which campus to use**, select an answer, and watch the
  continuation appear in the conversation.
- Choose **Run a long task**, then use **Stop** while the turn is running.
- Close the conversation to end the server-side session. You can still read
  its history or start a fresh conversation.

The shortcuts use the local scripted model. With that fixture, free-form
messages get a deterministic demo reply and approval controls appear when the
runtime supplies a tool approval request.
