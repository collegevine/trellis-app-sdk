# @collegevine/trellis-app-sdk

Server-side SDK for Trellis Apps. Calls the Trellis API on your
behalf, transparently switching between two authentication modes
chosen at deploy time.

The package root is server-only. Use `/client` and `/agent-ui` from
browser code. Keep credentials and SDK API calls in your server routes.

## API reference

The full API reference is generated from the source and published at
<https://collegevine.github.io/trellis-app-sdk/>. It is the authoritative,
always-current list of every function and type, with parameters, return
values, thrown error codes, and examples.

## Install

```bash
npm install github:collegevine/trellis-app-sdk
```

## Required environment

Every Trellis App, regardless of mode, gets these:

| Variable                        | Purpose                              |
| ------------------------------- | ------------------------------------ |
| `TRELLIS_API_URL`               | Base URL of the Trellis API.         |
| `TRELLIS_APP_AUTH_MODE`         | `anonymous` or `authenticated`.      |
| `TRELLIS_APP_UPLOADS_BUCKET`    | S3 bucket that end-user file uploads |
|                                 | land in.                             |
| `TRELLIS_APP_UPLOADS_PREFIX`    | This app's own subdirectory in that  |
|                                 | bucket.                              |
| `TRELLIS_APP_UPLOADS_MAX_BYTES` | Per-file cap, signed into each       |
|                                 | presigned upload so S3 enforces it.  |
| `AWS_REGION`                    | Set by the Lambda runtime.           |
| `TRELLIS_APP_COOKIE_SIGNING_KEY`| HMAC key (64 hex chars) for signed   |
|                                 | cookies, unique to the app.          |
| `TRELLIS_APP_COOKIE_NAME_PREFIX`| The per-app unique prefix for cookie |
|                                 | names, to protect from overlapping   |
|                                 | cookies via subdomains.              |

Anonymous-mode apps additionally get:

| Variable                | Purpose                                  |
| ----------------------- | ---------------------------------------- |
| `TRELLIS_APP_API_SECRET`| Per-deployment bearer secret.            |

Authenticated-mode apps additionally get:

| Variable                    | Purpose                                |
| --------------------------- | -------------------------------------- |
| `TRELLIS_APP_API_SECRET`    | Deployment secret for OAuth exchange   |
|                             | and authenticated server API calls.    |
| `TRELLIS_APP_AUTHORIZE_URL` | URL of the Rails authorize endpoint,   |
|                             | with `app_id` already baked into the   |
|                             | query string.                          |

Database-enabled apps additionally get:

| Variable       | Purpose                                            |
| -------------- | -------------------------------------------------- |
| `DATABASE_URL` | Passwordless connection string for the app's       |
|                | private Postgres database, reached through the      |
|                | Trellis RDS Proxy. The password is an IAM token the |
|                | SDK mints per connection, so it is absent here.    |

These are injected automatically into Vercel-deployed Trellis Apps;
supply them yourself when running locally.

## Authentication modes

### Anonymous

The SDK uses `TRELLIS_APP_API_SECRET` on every call. The deployed app
serves all visitors without sign-in.

### Authenticated

End users sign in through the main CollegeVine Rails app. Middleware gates
access to pages. For agent calls the SDK reads the current request’s signed,
unexpired session and sends its access token as the bearer together with
`X-Deployment-Secret`. Rails verifies that the token and the serving deployment
belong to the same app and that the subject has access. Keep the deployment secret
on the server. Return only the execution-scoped stream grant to browser code.

The agent does not write `middleware.ts`. Trellis injects it into the
deployed file set (on top of the agent's tarball) whenever an app is
deployed in authenticated mode. The injected content is just a single
re-export from this package, equivalent to:

```ts
export { middleware, config } from "@collegevine/trellis-app-sdk/auth/middleware"
```

The middleware:

- Gates every non-static path: a missing, expired, edited, or unsigned
  session cookie redirects to the auth flow. Session and sign-in state
  cookies are signed with the app's key and verified on every request.
- Serves the three OAuth control paths (`login`, `callback`, `logout`)
  itself; no extra route handlers needed.

Anonymous-mode apps do not get a `middleware.ts` at all.

To read the signed-in user from a server component or route handler:

```ts
import { getTrellisUser } from "@collegevine/trellis-app-sdk/auth/server"

export default async function Page() {
  const user = await getTrellisUser()
  return <p>Hello, {user?.name ?? "there"}</p>
}
```

The user shape is `{ name: string | null }`. The SDK deliberately does
not surface user id or email to the deployed app; the API call itself
is already scoped to the signed-in user on the server side, so the
app does not need to identify them. `getTrellisUser()` returns `null`
when there is no live, correctly signed session, and always in
anonymous mode; in authenticated mode the middleware will have
redirected before the page renders.

A "Sign out" link is just a link to `/api/trellis-auth/logout`.

## Usage

### Config

Settings and secrets the app reads at run time, such as which program to
show or a passcode, go in the `config_values` of the `deploy_app` MCP tool
rather than in the source. Every value is a string; encode numbers and lists
as strings and parse them in the app. The values are stored encrypted.

```ts
import { getAppConfig } from "@collegevine/trellis-app-sdk"

const program = (await getAppConfig()).PROGRAM ?? "MBA"
```

`getAppConfig()` fetches the values from the platform and caches them for the
life of the process. A failed fetch is not cached. The values may hold secrets,
so call it on the server and never send them to the browser.

### Signed cookies

Store small values the visitor must not be able to change. Values are
signed, not encrypted: the visitor can read them, but any edit makes
them read back as `null`. The key and cookie name prefix come from the
platform.

```ts
import {
  clearedCookieHeader,
  readSignedCookie,
  signedCookieHeader
} from "@collegevine/trellis-app-sdk"

export async function loader({ request }: { request: Request }) {
  return { prefs: readSignedCookie<{ theme: string }>(request, "prefs") }
}

export async function action() {
  return new Response(null, {
    status: 302,
    headers: {
      Location: "/",
      "Set-Cookie": signedCookieHeader({
        name: "prefs",
        value: { theme: "dark" },
        maxAgeSeconds: 86400
      })
    }
  })
}
```

`clearedCookieHeader("prefs")` deletes the cookie. Names may contain
letters, digits, `_` and `-`.

### Tinybird

```ts
import { queryTinybirdPipe } from "@collegevine/trellis-app-sdk"

const { data } = await queryTinybirdPipe("agents__activity", {
  q: `SELECT toDate(created_at) AS day, count() AS opens FROM _
      WHERE action_or_event_id = 'email-opened'
        AND created_at >= now() - INTERVAL 30 DAY
      GROUP BY day ORDER BY day`
})

console.log(data)
```

`agents__activity` returns the school's agent activity rows, and `q` is
ClickHouse SQL run over them, referenced as `_`.

- `q`: required. Always filter on `created_at` and prefer aggregates.
  An unfiltered query goes over Tinybird's 100 MiB limit and fails.
- `target_agent_instance_ids`: optional, comma-separated agent ids
  (`"25038,25041"`). Defaults to the app's own agent.

Read the JSON columns with `JSONExtractString(col, 'key')`, not
`col.key`. School and agent scope are set server-side, so do not pass
`school_id`, `agent_instance_id`, or `reachable_agent_instance_ids`.

### Slate

For deployments backed by an agent whose product has Slate credentials
configured, run a read-only SQL query against the school's Slate CRM:

```ts
import { querySlate } from "@collegevine/trellis-app-sdk"

const { columns, rows } = await querySlate(
  "SELECT TOP 100 first_name, last_name FROM person"
)

console.log(columns) // ["first_name", "last_name"]
console.log(rows[0]) // ["Frodo", "Baggins"]
```

`rows` come back as arrays in `columns` order. For typed access, pass a
tuple type:

```ts
const { rows } = await querySlate<[string, string]>(
  "SELECT first_name, last_name FROM person"
)
```

Queries are aborted after 25 seconds. The Slate Direct SQL endpoint is
read-only on the Slate side. Deployments without an agent or whose
product has no Slate credential receive `slate_not_configured` (HTTP
422).

### Ontology

Run a read-only SQL query against the school's ontology. Access is
governed: a signed-in HQ or school user queries as themselves and sees
only what their own permission groups grant, while an anonymous or
constituent session queries as the app, whose own permission groups are
the grant. A constituent's identity is additionally bound as the
`constituent_id` caller attribute that constituent-scoped data schemas
filter rows by. Every query targets a named data schema.

```ts
import { queryOntology } from "@collegevine/trellis-app-sdk"

const { columns, rows, truncated } = await queryOntology({
  dataSchema: "ontology_v2",
  sql: "SELECT id, name FROM core_person",
  maxRows: 500
})

console.log(columns) // [{ name: "id", type: "BIGINT" }, ...]
console.log(rows[0]) // ["1", "Paul Atreides"]
```

`rows` come back as arrays in `columns` order; every non-null cell is a
string, whatever its SQL type. `truncated` is true when `maxRows` (or the
service's default cap) was hit. Discover the data schemas available to a
school with the `list_ontology_data_schemas` MCP tool, and a schema's
tables and columns with `describe_ontology_effective_schema`, during
development.

A query for data the acting principal's permissions do not cover
receives `ontology_forbidden` (HTTP 403); a school with no ontology
configured receives `ontology_not_configured` (HTTP 422).

Submit a published ontology Action with `executeAction`. This requires an
authenticated App deployment and a signed-in session. Staff callers may provide
a `constituentId`; without one the Action runs with only the App's permissions,
not the user's. Constituent sessions use their own identity.

```ts
import { randomUUID } from "node:crypto"
import { executeAction } from "@collegevine/trellis-app-sdk"

const submissionId = randomUUID()
const receipt = await executeAction({
  action: { dataSchema: "ontology_v1", key: "app_contract_post_note" },
  arguments: {
    subject: "person-id",
    params: { note: "Submitted by the app", submission: submissionId },
    idempotencyKey: submissionId
  },
  constituentId: 1
})

console.log(receipt.complete, receipt.succeeded, receipt.guarantee)
```

HTTP 200 returns a receipt, even when the effect is pending or failed. Inspect
`complete`, `succeeded`, `state`, and `guarantee`. The SDK does not retry Action
submissions. If a submission times out or its outcome is uncertain, retry with
the same `idempotencyKey` so the server can deduplicate it. API errors retain
their HTTP status and body in `TrellisAppApiError`.

With the seeded Monza fixture running locally, set `TRELLIS_E2E_ACCESS_TOKEN`
to a valid staff `tau_` token, `TRELLIS_E2E_DEPLOYMENT_SECRET` to the `tas_`
deployment secret of that token's App, and `TRELLIS_E2E_SUBJECT_ID` to the
seeded Banner person ID, then run `npm run test:e2e:actions`. The test sends a
fresh synthetic submission and checks the local Banner mock for one
authenticated request after repeating the same idempotency key.

### LLM inference

Run a single LLM inference. The app supplies a free-form message array
and gets back the completion text:

```ts
import { runLlmInference } from "@collegevine/trellis-app-sdk"

const { text } = await runLlmInference([
  { role: "system", content: "You are a helpful assistant." },
  { role: "user", content: "Summarize the Treaty of Versailles in one sentence." }
])

console.log(text)
```

The model is chosen server-side; the app does not pick it. Each call is
stateless, so pass the full conversation every time. Roles are
`system`, `user`, or `assistant`. Token usage is metered to the school
that owns the deployment.

There is no per-app quota, but the combined message content is capped:
oversized input returns `input_too_large` (HTTP 400), a malformed
message array returns `bad_request` (HTTP 400), and the upstream
provider's rate limit surfaces as `llm_rate_limited` (HTTP 429).

### Files (images and PDFs)

To send an image or PDF to the model, first upload the bytes with
`uploadFile`, then pass the returned `upload_id` in the `uploadIds` argument
to `runLlmInference`. Message `content` stays a plain string; uploads are a
separate top-level list:

```ts
import { runLlmInference, uploadFile } from "@collegevine/trellis-app-sdk"

const { upload_id } = await uploadFile(pdfBytes, "application/pdf", "Q3-report.pdf")

const { text } = await runLlmInference(
  [{ role: "user", content: "What does this report conclude?" }],
  [upload_id]
)
```

`uploadFile` takes the raw bytes (`Uint8Array`), a content type, and a
filename. Only `image/jpeg`, `image/png`, `image/gif`, `image/webp`, and
`application/pdf` are accepted; anything else returns
`unsupported_file_type` (HTTP 400), and a file over the size cap returns
`file_too_large` (HTTP 400). The filename is required, but may or may not be passed to the underlying LLM, depending on the model capabilities. Omitting the filename returns
`bad_request` (HTTP 400), and an empty file returns `invalid_file` (HTTP 400).
Referencing an unknown or expired upload returns `upload_not_found` (HTTP 400),
and an `uploadIds` value that is not a list of id strings returns `bad_request`
(HTTP 400).

This is only for uploading files that the app happens to already have somehow -
e.g. generated by the app or downloaded from elsewhere. For user-uploaded files,
see [User file uploads](#user-file-uploads). These work differently, via S3
pre-signed URLs, in order to work around AWS Lambda's limit on request size.

### User file uploads

Files a user picks in the browser do not go through the app server at all.
Posting bytes to one of the app's own actions fails above roughly 4.5MB,
because the request has to fit inside a Lambda invocation payload; that
failure is why this path exists.

In the browser, import `uploadFile` from `/client`. It asks the app's server
for a presigned URL using a route the SDK handles, then uploads the file
directly to S3. For a [chat attachment](#attach-a-file-to-an-agent-turn),
pass `agentSessionId` when uploading. Regular uploads do not belong to a chat.

```tsx
import { uploadFile } from "@collegevine/trellis-app-sdk/client"

const { s3Key } = await uploadFile(file, {
  onProgress: ({ loaded, total }) => setPercent((loaded / total) * 100)
})
await fetch("/receipts", { method: "POST", body: JSON.stringify({ s3Key }) })
```

The app stores the `s3Key` and nothing else. To show the file back to a user,
resolve the key in a loader with `fileUrl` and pass the URL down:

```ts
import { fileUrl } from "@collegevine/trellis-app-sdk"

export async function loader() {
  return { url: await fileUrl(receipt.s3_key) }
}
```

Such read URLs returned by `fileUrl` expire in five minutes, so mint them per
render rather than storing them long-term.

To send such a file to the model, adopt it: the platform copies the bytes into
its own storage on its side and hands back an upload id, which is what
`runLlmInference` takes. The bytes still never pass through the app.

```ts
import { adoptFile, runLlmInference } from "@collegevine/trellis-app-sdk"

export async function action({ request }: ActionFunctionArgs) {
  const { s3Key, filename } = await request.json()
  const uploadId = await adoptFile(s3Key, filename)
  const { text } = await runLlmInference(
    [{ role: "user", content: "Summarize this." }],
    [uploadId]
  )
  return { text }
}
```

Adopting leaves the stored file alone, so `fileUrl` keeps working for it. Only
the types `runLlmInference` accepts can be adopted, and the check is made
against the file's own bytes rather than the content type the browser declared
at upload time.

The SDK serves the presigning endpoint itself, at the reserved path
`POST /_trellis/uploads`; an app does not write a route for it.

Every app gets its own S3 location, isolated from other apps. So apps cannot
mess with each other's user uploads.

A refused claim comes back as `UploadError` with `body.error` set to
`file_too_large`, `unsupported_file_type` (missing content type, or one
carrying parameters such as `; charset=`), or `invalid_file` (blank filename
or a size that is not a positive integer). `fileUrl` and `adoptFile` throw
`TrellisAppApiError` with `file_not_found` (HTTP 404) for a key belonging to
another app, and `bad_request` (HTTP 400) for a missing key; `adoptFile` also
throws `file_not_found` (HTTP 404, nothing stored under that key),
`file_too_large` (HTTP 400, over the 20MB cap), `unsupported_file_type` (HTTP
400, the bytes are not an accepted type), and `bad_request` (HTTP 400, no
filename).

### Exports

Exports are files the app produces for school staff to download from the
platform, such as reports. They are write-only: the app can write and delete
them, and change when they expire, but cannot list or read them back.

```ts
import {
  deleteExports,
  exportUserUpload,
  setExportExpiration,
  writeExport
} from "@collegevine/trellis-app-sdk"

await writeExport("/reports/2026-q3.csv", csv, "text/csv")
await exportUserUpload(s3Key, "/transcripts/hermione.pdf", {
  expiresAt: new Date("2027-06-01")
})
await setExportExpiration({ prefix: "/transcripts/" }, new Date("2027-01-31"))
await deleteExports({ prefix: "/reports/" })
```

`writeExport` takes a path, the bytes (`Uint8Array`, or a string sent as
UTF-8), and a content type; each file is capped at 20MB. `exportUserUpload`
copies a user-uploaded file from [User file uploads](#user-file-uploads) by its `s3Key` to the export namespace. Both return the file's record. Writing to a path that already holds a file
replaces it.

Paths are case-sensitive, start with `/`, have no empty, `.` or `..` segments,
no control characters, and are at most 900 bytes. Folders are implicit.
`deleteExports({ path })` deletes one file, and `deleteExports({ prefix })`
deletes every file under a prefix ending in `/`. It returns the number of files
deleted. Exactly one of `path` and `prefix` must be present, not both.

A file expires 30 days after it is written unless `expiresAt` says otherwise,
and at most 365 days after. `setExportExpiration` changes the expiration of one
file or every file under a prefix, and returns the number of files changed. The
new time has to be after each file's last write and at most 365 days after the
last write; when it's outside that range for any one file, the whole operation
is aborted.

### Agent conversations

Apps that use the conversation SDK need an ordinary app setting called
`CHAT_AGENT_ID`. A school administrator can use `list_app_agents` in Admin Chat
to find an Orchestrator agent with a published default. Pass its UUID in
`config_values.CHAT_AGENT_ID` to `deploy_app`. The numeric `agent_id` identifies
the Rails owner of the app.

The SDK accepts nonzero, hyphenated UUIDs in any letter case and sends them
in lowercase. Attachment IDs that differ only in case count as duplicates.
Idempotency keys, source filters and history cursors retain their exact case.

The SDK uses `TRELLIS_API_URL` for all three routes. For example, with
`https://example.com/trellis/api/v1/` as the base, `getAppConfig()` reads
`apps-runtime/config-values`, OAuth exchanges use `apps-runtime/oauth/token`,
and chats use `orchestrator_agents/:orchestrator_agent_id/sessions`.
Keep the deployment secret in `TRELLIS_APP_API_SECRET` on the server.

Rails checks access to the requested agent at runtime. `CHAT_AGENT_ID` grants
no permissions and does not restrict which agents the app can request.
Keep settings on the server and choose the agent there.

Deployment applies the usual settings rules without validating the agent.
Omit the key to inherit its value or pass JSON `null` to remove it. No
migration is needed. Apps can omit this setting entirely if they do not use
the conversation SDK. A missing or invalid UUID causes the SDK to return
`422 agent_not_configured` before it contacts the conversation API.

Orchestrator assigns a session UUID to each chat. The first accepted turn uses
the agent's current default revision in the school's catalog. Later turns keep
that revision. Publishing another default affects new chats automatically.
The same person can resume a chat from another authorized app at the same
school using the same agent. Signing in again or deploying an update keeps
the chat available. Rails checks access on every request. Each new turn
and approval uses the current caller's permissions. Saved history can include
results from tools that this app cannot call.

Read conversations in a server loader or action. Submit turns and make other
agent changes from a same-origin server action. The conversation API uses the
deployment secret and a signed-in HQ user, school user or constituent allowed
by the live deployment. Anonymous and impersonated sessions cannot use agent
conversations.

The agent revision defines which MCP servers the agent can use and which
tools require approval. Trellis Tools checks data access for the app and the
signed-in user or constituent. Rails requires administrator access to issue
credentials for Trellis MCP, Tinybird, Slate, Salesforce and Databricks.
The agent can still chat when no tools are available.

Create a session before uploading files or sending the first turn. Keep its
`session_id` in the app's chat URL or server-side state. Generate and persist a
fresh random key with `crypto.randomUUID()` for each session creation and
each new turn. Save the key before calling the API. All apps for this person
and agent share creation keys, so local counters can collide. Reuse a key
only when retrying the same operation.

```ts
import {
  createAgentSession,
  getAgentConversationHistory,
  listAgentSessions,
  submitAgentExecution
} from "@collegevine/trellis-app-sdk"

const { session_id: sessionId } = await createAgentSession({ idempotencyKey: createKey })
const receipt = await submitAgentExecution(sessionId, {
  text: "Summarize the rows for this term.",
  idempotencyKey: turnId
})

const history = await getAgentConversationHistory(sessionId, { limit: 20 })
const page = await listAgentSessions({ limit: 25 })
```

`listAgentSessions()` includes all creation sources after a session's first
accepted turn. Use `listAgentSessions({ source: "current" })` to show chats
started in this app, or pass a specific source such as `app:<uuid>`.
The filter only narrows the list. Continuing a chat leaves its original source
unchanged. Each item contains `session_id` and `created_at`.
The default page size is 25 and the maximum is 50. When `page.next` is present,
pass it as `after` with the same filter to read the next page. To open a saved chat, pass its
`session_id` to `getAgentConversationHistory`.

### Attach a file to an agent turn

For a browser file, create or select a chat first. Call
[`uploadFile`](#user-file-uploads) with its session UUID. The SDK signs a
fresh storage key for this app and session. The browser sends the bytes
directly to S3. Only the key and metadata go through the app server, so the
file does not have to fit inside a Lambda request.

Use a supported content type for both the upload and adoption. If
`File.type` is empty, `uploadFile` falls back to `application/octet-stream`,
which the agent can reject. For a PDF, set the type explicitly.

```ts
import { uploadFile } from "@collegevine/trellis-app-sdk/client"

const file = new File([selectedPdf], selectedPdf.name, { type: "application/pdf" })
const { s3Key } = await uploadFile(file, { agentSessionId: sessionId })
const staged = {
  attachmentId: crypto.randomUUID(),
  s3Key,
  filename: file.name,
  contentType: file.type
}

// Keep staged and retry just this request if the response is lost.
const response = await fetch(`/chat/${sessionId}/attachments`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(staged)
})
if (!response.ok) throw new Error("Could not attach file")
const attachment = await response.json()
```

In your authenticated `POST /chat/:sessionId/attachments` action, call
`adoptAgentAttachment`. The platform checks the signed-in user's access to
the selected session and requires a key scoped to this app and session. A
regular upload or a file staged for another session cannot be adopted.
If your app has additional file permissions, check them before adoption.
For an existing private file, look it up using the current user and chat.
Never use a browser-supplied key as proof of ownership. The staged
object remains in app storage under the normal Apps retention policy after
adoption and after the chat closes.

```ts
import { adoptAgentAttachment } from "@collegevine/trellis-app-sdk"

export async function action({ request, params }: ActionFunctionArgs) {
  const { attachmentId, s3Key, filename, contentType } = await request.json()
  const attachment = await adoptAgentAttachment(params.sessionId!, {
    attachmentId, s3Key, filename, contentType
  })
  return Response.json(attachment)
}
```

For files generated on the server, `uploadAgentAttachment` accepts raw
bytes. Both helpers return the same attachment reference. Pass its ID in
`attachmentIds` when submitting the turn.

```ts
import { submitAgentExecution, uploadAgentAttachment } from "@collegevine/trellis-app-sdk"

const file = await uploadAgentAttachment(sessionId, {
  attachmentId: crypto.randomUUID(),
  filename: "synthetic-census.csv",
  contentType: "text/csv",
  bytes: new TextEncoder().encode("term,count\n2027,19\n")
})
await submitAgentExecution(sessionId, {
  text: "What does the census say about enrollment?",
  idempotencyKey: crypto.randomUUID(),
  attachmentIds: [file.id]
})
```

For an attachment retry, reuse the UUID, metadata and staged key or bytes.
For a turn retry, keep the same idempotency key and attachment IDs in the
same order. Unsent files belong to the app that uploaded them in this
session. Reuse the IDs after redeploying the same app. Switching to another
app before sending requires fresh uploads and UUIDs.

A turn accepts up to five nonempty files totaling 10 MiB. Browser uploads
also respect the app's file size limit. The agent revision
must allow `mcp__attachments__read_attachment` to read
admitted files. Conversation history includes attachment names and media types.

Keep the same session ID for the chat and use a new idempotency key of 1–128
visible ASCII characters for each turn. Retry the same text with the same key.
If the API returns `429`,
`TrellisAppApiError.retryAfter` carries its `Retry-After` header when present.

Use `resubmitAgentExecution(sessionId, executionId, options)` for a
deliberate new turn based on a terminal chat execution in the selected history.
Pass `mode: "resend"` to reuse the original text, or `mode: "edit"` with
replacement `text`. Both preserve the authorized attachments. Use a new
idempotency key for a new resubmission and reuse that key if the same request
fails in transit. The original execution stays in history. New entries expose
`event.resubmission.source_execution_id` and `event.resubmission.mode`.
Pass `onResubmit` to `AgentChat` to show Edit and Resend after a user turn
and its continuations have settled.

The API rejects an active source or one with unresolved input, an ambiguous
tool effect, or an unknown runtime outcome. After a deployment change or a
switch to another authorized app, a user can edit or resend a completed
turn with its authorized files. The new turn uses the session's original
agent revision and the current caller's tool permissions.

A person can continue the same chat from another device. If a receipt is
lost, retry the identical message with its original key. A new login alone
does not change the result. If the server reports a conflict, check
`getAgentConversationHistory(sessionId)` before submitting a fresh turn.

Call agent actions from same-origin POST, PUT, PATCH, or DELETE routes. The SDK
checks the incoming request's Fetch Metadata or Origin headers before
creating a session, submitting, uploading, resubmitting, responding, cancelling,
closing, resetting, or issuing a stream grant. The SDK throws a 403 error when a request lacks
same-origin evidence or identifies another site or app. Preserve the original
request URL, method, and headers if you use a custom server adapter.

The browser can stream directly from Orchestrator while the app's existing
session controls access. Expose a same-origin, authenticated POST that takes
the session and execution IDs. Return the grant JSON with `Cache-Control:
no-store`. The grant expires quickly and authorizes a read of one execution.

```ts
import { createAgentExecutionStreamGrant } from "@collegevine/trellis-app-sdk"

// Inside an authenticated app route for sessionId and executionId.
const grant = await createAgentExecutionStreamGrant(sessionId, executionId, {
  signal: request.signal
})

return Response.json(grant, { headers: { "Cache-Control": "no-store" } })
```

In the browser, keep the grant in memory. `openAgentExecutionStream` sends
its token in the `Authorization` header. Allow the configured Orchestrator
origin in the app's `connect-src` Content Security Policy, if the app sets one.

```ts
import { openAgentExecutionStream, readAgentExecutionEvents } from "@collegevine/trellis-app-sdk/client"

const response = await openAgentExecutionStream(grant, { lastEventId, signal })
if (response.status === 200 && response.body) {
  for await (const event of readAgentExecutionEvents(response.body)) {
    // Append output or reconcile the terminal result or input.
    handleEvent(event)
  }
}
```

Append `output` preview text as it arrives. After a disconnect, request a
fresh grant and resume from the last processed event ID in `lastEventId`.
If Orchestrator rejects an expired grant with HTTP `401`, request a fresh
grant once. If the app's grant route returns `401` or `403`, stop and restore
the user's app session or access. Fetch the current input state
with `listAgentInputRequests` when a `user_input_request` event arrives.
Replay can report `resolved` if someone already responded on another device.
Offer response controls only for requests that are still `pending`.
Fetch the saved result with `getAgentExecution` on a terminal event or HTTP
`204`. If the preview replay expires, the API sends HTTP `410` or a
`replay_expired` event. Use the saved result and current input state, and
reopen the stream without the expired cursor if the turn is still active.

`getAgentExecution` reads the status once. The saved reply is available in
`result.text` when the API returns it. The history page contains accepted
events, saved output, and pending input summaries. Send `next_before` as
`before` to read older entries in the same session.

To restore pending questions and approvals after signing in or switching
devices, read `pending_input_requests`. The summary shows the 20 oldest
pending requests across the session, including turns outside the current
page. For each distinct `execution_id`, call
`listAgentInputRequests(sessionId, executionId)` from the app server. Merge
the results by request ID and pass the full details to `AgentChat` as
`{ executionId, request }`. Summaries alone cannot render the form.

After a decision or HTTP 409, refresh the request and history. If
`has_more_pending_input_requests` is true, resolving requests makes room
for the next ones. Paging through older turns repeats the same summary.

Explicitly published files appear in each history entry's `output.artifacts`.
Call `downloadAgentArtifact(sessionId, artifactId)`
from an authenticated app route. The SDK returns a private binary attachment
response that the route can return to the browser. Pass the app route's URL
through the UI kit's `artifactHref` callback to link the saved file in chat.

Rails and the SDK download endpoint accept files up to 10 MiB. The SDK's
buffered AWS Lambda adapter base64-encodes binary bodies. Lambda's 6 MB
response envelope limits these downloads to less than 4.5 MiB after encoding
and headers. Serve larger files through a server route that can deliver the
full binary attachment. [AWS Lambda quotas](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html)

Use `respondToAgentInputRequest(sessionId, executionId, requestId,
response)` to answer or dismiss a question or to approve or deny a
tool request. For `answered`, send an `answers` object with one string value
per question ID. Either device can respond. The first decision wins.
An identical retry returns the saved response. If another device already
recorded a different decision, refresh the request after HTTP 409 using
`listAgentInputRequests(sessionId, executionId)`. Follow the recorded
`continuation_execution_id` in the same session. Pending questions and
approvals stay open until someone explicitly answers, dismisses, approves
or denies them. Sending a message or restarting a sandbox leaves them open.

A tool request with `tool_approval.confirmation_required` needs a separate review
step. Send `{ outcome: "confirmed" }` after explicit confirmation. The saved
response is `approved`, and the chat UI offers this review step automatically.
An approved tool request can also include a stable `tool_effect.id`. Its status
tracks the attempted tool invocation separately from the decision. For example,
an approved request can have an `ambiguous` effect when execution could not be
confirmed. Read the input request or conversation history for the latest status.

While a turn runs, `tool_progress` frames report a public tool ID, name, and
status. The UI Kit renders them when the host places the latest frame per tool
ID in the active entry's `output.tools`. Saved widgets are available through
`result.widgets` and `output.widgets` after completion. `AgentChat` renders
the declarative widgets and adds the selected follow-up prompt to its draft.
`cancelAgentExecution(sessionId, executionId)`
cancels a turn. Pending questions and tool requests remain actionable.
Resolve each one before calling `closeAgentConversation(sessionId)`.
`AgentChat` disables Close chat while a known request awaits a decision.
A resolved approval allows closing even if the tool is still running.
If a new request arrives during close, the server returns HTTP 409
(`pending_inputs`) and keeps the session open. Refresh the pending requests
before trying again. A closed session retains readable history.

Use `resetAgentConversationSandbox(sessionId, { idempotencyKey })`
to replace the sandbox while keeping the selected session, history, and saved
context. Reuse the key for a retry of the same reset. Generate a new key for a
separate reset request.

### Agent UI Kit

Import the React 19 kit from `@collegevine/trellis-app-sdk/agent-ui`. The kit
uses shadcn React primitives for its transcript, composer, and tool approvals.
`AgentCard` provides an agent entry point and `AgentChat` works in a panel or
full-page chat. Compose your own
layout with `AgentTranscript`, `AgentComposer`, and `AgentInputCard`.
Import the stylesheet for scoped defaults that pick up the app's shadcn theme
variables. The stylesheet works in apps that use plain CSS as well as Tailwind.

```tsx
import { AgentChat } from "@collegevine/trellis-app-sdk/agent-ui"
import "@collegevine/trellis-app-sdk/agent-ui.css"

<AgentChat
  key={sessionId}
  agent={{ name: "Enrollment assistant", description: "Ask about this dashboard." }}
  entries={conversation.entries}
  inputRequests={conversation.inputRequests}
  closed={conversation.closed}
  onSend={sendMessage}
  uploadAttachment={uploadAttachment}
  onCancel={stopExecution}
  onClose={closeConversation}
  onLoadEarlier={conversation.hasEarlier ? loadEarlier : undefined}
  onRespond={respondToInput}
  suggestions={["How are applications tracking?"]}
/>
```

To enable the file picker, provide `uploadAttachment(file)` using the
[browser flow above](#attach-a-file-to-an-agent-turn). Return the adopted
attachment reference to the composer. In `onSend(text, attachments)`, pass
`attachments?.map(file => file.id)` as `attachmentIds` to your submit
action. The composer sets the file's content type from its extension and
accepts photos, PDFs, Word documents, spreadsheets, archives and text files.

The `agent` prop supplies display information. Your server SDK reads
`CHAT_AGENT_ID` from the app's settings. Keep those settings out of React
props and accept only the intended conversation inputs from the browser.

Pass `entries` in chronological order. SDK history pages arrive newest first,
so reverse each page before prepending it to the transcript. Pass live typed
input details as `{ executionId, request }` to either `AgentChat` or
`AgentTranscript` so Edit and Resend account for unresolved requests.
After responding, refresh the request and open a stream for any continuation
with the same `session_id`. Refresh both requests and history when that
continuation reaches a terminal state. Drop a kept request once history
contains the settled decision, continuation, and any tool effect.
Use the session ID as the React `key` to clear the draft and local form
state when the panel switches chats.

On HTTP 409, refresh the request. Use the recorded decision if it has
settled. Keep a pending request available for an explicit response.
If `onRespond` or `onClose` rejects, preserve the numeric `status` on the
error so the UI can distinguish a conflict from a retryable failure.
Omit `onRespond` to display all input cards as read-only. `sendDisabled` pauses
sends and resubmissions while leaving input decisions available.

The app owns its endpoints, selected session, idempotency keys, history,
and stream connections. Call the server SDK from those endpoints. Resolve a UI
callback after updating the relevant app state, and reject it to show a retry
message. `renderEvent` can add app-owned context to each user message, and
`renderReply` can render saved agent replies as Markdown or rich text.
The default renderer displays plain text. Treat model output as untrusted in
a custom renderer. Disable raw HTML, restrict link schemes and block remote
images unless you explicitly trust their origin.

### Tasks

Tasks are instructions an agent carries out for the constituents its filters
select. The Task functions need an authenticated deployment and a signed-in
operator (an HQ or school user, not a constituent). The App's agent must have a
product, and the agent you name must be in the App's scope and visible to the
operator. Writes also need write access.

```ts
import { createTask, listTasks, publishTask, updateTask } from "@collegevine/trellis-app-sdk"

const draft = await createTask(agentId, {
  title: "FAFSA check-in",
  instructionText: "Ask each student whether their FAFSA is submitted.",
  startTime: new Date("2026-11-10T14:00:00Z")
})
await updateTask(agentId, draft.task_id, { endTime: null }) // creates a new version
await publishTask(agentId, draft.task_id)

const { items, meta } = await listTasks(agentId, { limit: 50, offset: 0 })
console.log(meta.pagination?.total)
```

Inputs are camelCase. Responses keep the API's snake_case fields.
`additionalFilters`, `goalFilters` and `metadata` are sent as given. Tasks that
run a mission reject changes with 409 `mission_task`. Use the Mission functions
for those.

### Missions

Missions live in the App agent's product. There are two kinds, and their ids
are separate sequences. Workflow missions use `getWorkflowMission`,
`updateWorkflowMission`, `deleteWorkflowMission`, `checkWorkflowMissionLaunch`,
`launchWorkflowMission` and `pauseWorkflowMission`. Task missions use
`getTaskMission`, `updateTaskMission`, `checkTaskMissionLaunch`,
`launchTaskMission` and `cancelTaskMission`. Pick the function by the `kind`
of a `MissionSummary`.

The operator needs the `tester` platform role at the school to read missions
and `user` to change them. Missions must be enabled for the school and the
operator. Task missions also need the school's task-missions flag.

```ts
import {
  checkWorkflowMissionLaunch,
  createWorkflowMission,
  getMissionOptions,
  launchWorkflowMission,
  listMissions
} from "@collegevine/trellis-app-sdk"

const { senders } = await getMissionOptions()
const mission = await createWorkflowMission({
  channel: "email",
  name: "Deposit nudge",
  instructions: "Remind admitted students the deposit is due.",
  segmentUid: "seg_admitted_fall_2027",
  permissionGroupId: 501,
  senderId: senders.email?.[0]?.id,
  goalFilters: [{ type: "string_match", propertyKey: "deposit_status", value: ["paid"] }],
  endsAt: "2026-12-15"
})

const { problems } = await checkWorkflowMissionLaunch(mission.id)
if (problems.length === 0) {
  const { launch } = await launchWorkflowMission(mission.id)
  // "started", "already_running", or "pending_approval" (HTTP 202, not an error)
}

const { items, meta } = await listMissions({ tab: "drafts", perPage: 25 })
if (meta.has_more) { /* fetch page 2 */ }
```

`listMissions` returns `has_more` but no total. Multichannel missions are not
listed, and the per-mission functions reject them with 422
`unsupported_mission`.

### Segments

`createSegmentFromEmails` saves a segment that selects every constituent who
holds one of the given addresses, under any of their email tags. Its `uid` is
the `segmentUid` of a mission. It needs an authenticated deployment and an
operator with the `user` platform role at the school. The operator and the App
must both be allowed to read every email property of constituents.

```ts
import { createSegmentFromEmails, TrellisAppApiError } from "@collegevine/trellis-app-sdk"

const emails = ["frodo@shire.example", "sam@shire.example"]
try {
  const segment = await createSegmentFromEmails({ name: "Deposit outreach", emails })
  if (segment.constituent_count < emails.length) { /* some matched nobody */ }
} catch (err) {
  if (err instanceof TrellisAppApiError && err.status === 422) {
    // err.body.details.invalid_emails: { count, examples }
  }
  throw err
}
```

The SDK sends `name` and `emails` as given and does not validate them. The API
trims, lowercases and de-duplicates the addresses, and accepts 1 to 7500 of
them. An address that no constituent holds is not an error. Names are unique
within the school: a taken name fails with 409 `conflict`. The call is never
retried, because repeating a request that did save fails with that 409.

### Database

Apps deployed with a database get a private Postgres schema and a
`DATABASE_URL`. `appDatabase()` returns a connection pool that
authenticates to the RDS Proxy with a short-lived IAM token, minted
fresh on every new connection — there is no static password anywhere.

```ts
import { appDatabase } from "@collegevine/trellis-app-sdk"

const { rows } = await appDatabase().query(
  "SELECT id, title FROM notes ORDER BY created_at DESC LIMIT 10"
)
```

The pool is created lazily on first use and reused across invocations.
Use it directly for queries, for transactions via
`appDatabase().connect()`, or as the driver for an ORM (Drizzle,
Kysely, and the like). The connection's `search_path` is pinned to the
app's own schema, so unqualified table names resolve there; you create
and migrate your own tables.

Only database-enabled apps get a `DATABASE_URL`; calling
`appDatabase()` without one throws. Request a database at deploy time
with `database_enabled`.

## Errors

Any non-2xx response throws `TrellisAppApiError`:

```ts
import { TrellisAppApiError } from "@collegevine/trellis-app-sdk"

try {
  await queryTinybirdPipe("not_a_real_pipe")
} catch (err) {
  if (err instanceof TrellisAppApiError) {
    console.error(err.status, err.body)
  }
}
```

In authenticated mode, a 401 from the SDK with no body indicates the
session cookie was missing or expired; the middleware should have
redirected the user to `/api/trellis-auth/login` before the API call
reached the SDK, so seeing this error usually means the middleware was
not mounted or the page was reached through some path the matcher
excludes.

## Development

```bash
npm install
npm test
npm run build
```

### End-to-end tests against Rails

The Tasks and Missions suites (`e2e/tasks.test.mjs`, `e2e/missions.test.mjs`)
run the flows from the Rails `AppTaskMissionLifecycle` live test through the
SDK, as a deployed authenticated App would. `e2e/support.mjs` runs each SDK
call with a signed session cookie holding one of the fixture's real `tau_`
tokens, and with the deployment secret of that token's App.

They read the same fixture as the Rails test. Point `APP_TASKS_MISSIONS_FIXTURE`
at the `.env.app-tasks-missions-fixture.json` that the Rails seed writes, or
copy that file to this repo's root (it is gitignored). The fixture has three
actors (`operator`, `no_team`, `property_granted`), each with its App's token
and deployment secret, the host and owner agents, two segments, a sender, the
App's team, and a constituent property key. The suites publish tasks and launch
missions, so they refuse to run unless the fixture is the local synthetic Monza
one: Monza's school id, an `http://localhost` Rails URL, a sender domain ending
in `.invalid`, and different owner and host agents.

```bash
APP_TASKS_MISSIONS_FIXTURE=/path/to/.env.app-tasks-missions-fixture.json \
  npm run test:e2e:tasks-missions
```

Run both files with `test:e2e:tasks-missions`, which runs them one at a time.
If the files run in parallel, a task mission creates a task on the host agent
while the Tasks suite is checking that a rejected create added no task. The
permission tests skip when the fixture lacks the `no_team` or
`property_granted` actor.

The Segments suite (`e2e/segments.test.mjs`) reads environment variables
instead of a fixture, and loads `.env.app-email-list-segments` at this repo's
root when it exists (it is gitignored). It needs `TRELLIS_E2E_ACCESS_TOKEN`, a `tau_` token of a staff
member with the `user` role, and `TRELLIS_E2E_DEPLOYMENT_SECRET`, the `tas_`
secret of that token's App. The staff member and the App must both be allowed
to read every email property of constituents. The header of the file lists the
optional variables; the tests that need one skip without it. With
`TRELLIS_E2E_MISSION_TEAM_ID` the suite also launches a workflow mission
against a new segment, then pauses and deletes it; it refuses unless the
sender's domain ends in `.invalid` and the addresses cannot receive mail. Set
`TRELLIS_E2E_KEEP_MISSION` to leave that mission live. The API cannot
delete a segment, so every run leaves its segments behind and the suite runs
only against `http://localhost`.

```bash
npm run test:e2e:segments
```

The Rails test also posts a foreign `product_id` and expects Rails to ignore it.
The SDK cannot send that field, so `src/missions.test.ts` checks that request
bodies carry named inputs only.

The SDK transport test uses a loopback HTTP server for compressed artifact
downloads and action origins. Run it after building with
`node --test e2e/agent-http-loopback.test.mjs`.

The agent conversation suite exercises the SDK against the local Rails,
Orchestrator, Docker Harness, and Trellis Tools pilot. Start the synthetic
pilot with the scripted model, set `CHAT_AGENT_ID` on the pilot app to the
fixture agent's UUID and point the test at its `fixture-public.json`.
Keep `fixture-credentials.json` alongside it, outside the repository. The test
requires the synthetic pilot school and a loopback Rails URL.

```bash
APP_AGENT_CONVERSATION_FIXTURE=/path/to/fixture-public.json npm run test:e2e:agents
```

Set `APP_AGENT_CONVERSATION_CANCEL_READY` to the scripted model's ready marker
to confirm the model received the turn before cancellation. To exercise
approval decisions, set `APP_AGENT_CONVERSATION_APPROVAL_SEEDER` to the local
proposal seeder and `APPS_LOCAL_TEST_DATABASE_URL` to the disposable
Orchestrator database it uses.
