import { Signer } from "@aws-sdk/rds-signer"
import { Pool } from "pg"
import { ENV_AWS_REGION, ENV_DATABASE_URL, readEnv } from "./env.js"
import { instrumentQueryLogging } from "./db/query-logs.js"

const DEFAULT_PORT = 5432

/** Connection settings parsed from the injected `DATABASE_URL`. */
export interface DbConnection {
  host: string
  port: number
  user: string
  database: string
  ssl: false | { rejectUnauthorized: boolean }
}

// Parse the passwordless DATABASE_URL that Trellis injects. The credential is
// intentionally absent: the RDS Proxy requires IAM auth, so the password is a
// short-lived token minted per connection (see appDatabase).
export function parseDatabaseUrl(raw: string): DbConnection {
  const url = new URL(raw)
  const sslmode = url.searchParams.get("sslmode")
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : DEFAULT_PORT,
    user: decodeURIComponent(url.username),
    database: decodeURIComponent(url.pathname.replace(/^\//, "")),
    // `sslmode=require` means encrypt without verifying the server certificate,
    // which is what Trellis injects: the proxy is only reachable over the
    // private VPC. `disable` is honored for local development against a plain
    // Postgres.
    ssl: sslmode === "disable" ? false : { rejectUnauthorized: false }
  }
}

// Mint an RDS IAM auth token for the connection. The Signer signs locally with
// the Lambda execution role's credentials (resolved from the default provider
// chain) -- no network round-trip and no static secret. Tokens are valid for
// ~15 minutes, so this runs per new pool connection rather than once.
export function databaseAuthToken({
  conn,
  region
}: {
  conn: DbConnection
  region: string
}): Promise<string> {
  const signer = new Signer({
    hostname: conn.host,
    port: conn.port,
    username: conn.user,
    region
  })
  return signer.getAuthToken()
}

let pool: Pool | undefined

/**
 * The app's private Postgres database, reached through the Trellis RDS Proxy.
 * Server-only.
 *
 * Returns a lazily-created, process-wide connection pool that authenticates
 * with a fresh IAM token on every new connection, so it survives the ~15-minute
 * token lifetime and is reused across Lambda invocations on warm starts. Use it
 * directly for queries (`await appDatabase().query(...)`), for transactions
 * (`appDatabase().connect()`), or as the driver for an ORM. The connection
 * authenticates as the app's own Postgres role, whose default `search_path`
 * resolves to the like-named private schema, so unqualified table names land
 * there and stay isolated from other apps in the school.
 *
 * Only available to apps deployed with `database_enabled`; otherwise the first
 * call throws because `DATABASE_URL` is unset. Declare the schema in a
 * `structure.sql` file at the package root; the deploy pipeline reconciles it
 * before the app serves its first request. In the app's tests,
 * `startTestDatabase` from the `/testing` subpath starts a Postgres with that
 * schema and points `appDatabase()` at it.
 *
 * Every query it runs emits a `debug`-level `DB query` log line carrying the
 * SQL, its parameters, and the returned row count and ids; see {@link DbQueryLog}
 * for the exact shape. Lowering the app's log level to `debug` surfaces the
 * app's database activity.
 *
 * @example
 * ```ts
 * const { rows } = await appDatabase().query(
 *   "SELECT id, title FROM notes ORDER BY created_at DESC LIMIT 50"
 * )
 * ```
 */
export function appDatabase(): Pool {
  pool ??= createPool()
  return pool
}

function createPool(): Pool {
  const conn = parseDatabaseUrl(readEnv(ENV_DATABASE_URL))
  const pool = new Pool({
    host: conn.host,
    port: conn.port,
    user: conn.user,
    database: conn.database,
    ssl: conn.ssl,
    // pg calls this when the server asks a new physical connection for a
    // password, so every connection gets a fresh, unexpired token. The mock
    // database never asks, so tests run without AWS settings.
    password: () => databaseAuthToken({ conn, region: readEnv(ENV_AWS_REGION) })
  })
  return instrumentQueryLogging(pool)
}

// Ends the pool, so the next `appDatabase()` call creates a fresh pool from the
// current `DATABASE_URL`. This function is called by the mock database when it
// stops.
export async function closeAppDatabase(): Promise<void> {
  const ending = pool
  pool = undefined
  await ending?.end()
}
