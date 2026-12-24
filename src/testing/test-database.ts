// A real Postgres for app tests. It has the tables from the app's
// structure.sql, and `appDatabase()` connects to it the way the app connects
// in production.

import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer, type AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import type EmbeddedPostgres from "embedded-postgres"
import { Client, DatabaseError, escapeIdentifier } from "pg"
import { closeAppDatabase } from "../db.js"
import { ENV_DATABASE_URL } from "../env.js"
import { setEnv } from "./env.js"

// Postgres 17, the major version Trellis runs. This constant
const EMBEDDED_POSTGRES = "embedded-postgres@17.12.0-beta.19"

const STRUCTURE_SQL = "structure.sql"
const HOST = "127.0.0.1"
const DATABASE = "postgres"
const SUPERUSER = "postgres"

// As in production, the app's login role and its schema share a name, so the
// role's default "$user" search_path resolves to the schema. The role doesn't
// own the schema, so it cannot do DDL.
const APP_ROLE = "app"

// The app role connects without a password. If a password was required,
// `appDatabase()` would attempt to sign an IAM token, which needs AWS
// credentials, so it would crash.
//
// The mock helper itself connects as superuser, and we make it require a
// password, because it can run programs on the machine.
const HBA_CONF =
  [
    `host ${DATABASE} ${APP_ROLE} ${HOST}/32 trust`,
    `host ${DATABASE} ${SUPERUSER} ${HOST}/32 scram-sha-256`
  ].join("\n")

const execFileAsync = promisify(execFile)

/** A Postgres server for an app's tests, started by {@link startTestDatabase}. */
export interface TestDatabase {
  /**
   * Delete the rows of every table and restart every sequence, so the next
   * test starts with empty tables and ids from 1.
   */
  reset(): Promise<void>

  /**
   * Close all connections, stop the server, delete its files, and restore
   * `DATABASE_URL`. Repeated calls are no-op.
   */
  stop(): Promise<void>
}

interface Server {
  port: number
  password: string
  stop(): Promise<void>
}

let running: TestDatabase | undefined

/**
 * Start a Postgres server with the app's tables for the app's tests, and set
 * `DATABASE_URL`, so `appDatabase()` connects to it. For test code only.
 *
 * The server gets the schema from `structure.sql` in the working directory,
 * which is assumed to be the package root. `appDatabase()` connects with the
 * privileges the app has in production: read and write, but no DDL. Like the
 * production database, it is UTF-8 and sorts text in English order.
 *
 * Postgres comes from the `embedded-postgres` package, which the app adds to
 * its devDependencies. Version 17 of the package runs Postgres 17, the version
 * Trellis runs:
 *
 * ```sh
 * npm install --save-dev embedded-postgres@17.12.0-beta.19
 * ```
 *
 * Start the database before all tests in a file, and stop it after them. Each
 * test file gets its own server, so they can run in parallel. To reset the DB
 * between tests in the same file, call {@link TestDatabase.reset}. Starting
 * takes about a second, so don't start a new DB for every test. A test file can
 * run one database at a time: starting a second before stopping the first
 * throws.
 *
 * Postgres refuses to run as root. When the tests run as root, as in CodeBuild,
 * it runs as the `postgres` user, and adds that user to the system if there
 * isn't one. That user reads Postgres from the app's `node_modules`, so the app
 * can't be in a directory that only root can open, such as `/root`.
 *
 * @example
 * ```ts
 * import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"
 * import { appDatabase } from "@collegevine/trellis-app-sdk"
 * import { startTestDatabase, type TestDatabase } from "@collegevine/trellis-app-sdk/testing"
 * import { action } from "./notes"
 *
 * let db: TestDatabase
 * beforeAll(async () => {
 *   db = await startTestDatabase()
 * })
 * afterAll(() => db?.stop())
 * beforeEach(() => db.reset())
 *
 * it("saves the note", async () => {
 *   const request = new Request("https://app.test/notes", {
 *     method: "POST",
 *     body: new URLSearchParams({ title: "Don't panic" })
 *   })
 *
 *   await action({ request, params: {}, context: {} })
 *
 *   const { rows } = await appDatabase().query("SELECT title FROM notes")
 *   expect(rows).toEqual([{ title: "Don't panic" }])
 * })
 * ```
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  if (running) {
    throw new Error("A test database is already running. Stop it before starting another.")
  }

  const structureSql = await readStructureSql()
  const server = await startServer(await loadEmbeddedPostgres())
  const admin = new Client({
    host: HOST,
    port: server.port,
    database: DATABASE,
    user: SUPERUSER,
    password: server.password
  })
  const shutDown = async () => {
    await admin.end()
    await server.stop()
  }

  let resetSql: string | null
  try {
    await admin.connect()
    await createAppSchema(admin, structureSql)
    resetSql = await resetStatement(admin)
  } catch (error) {
    await shutDown()
    throw error
  }

  const restoreEnv = setEnv({
    [ENV_DATABASE_URL]: `postgresql://${APP_ROLE}@${HOST}:${server.port}/${DATABASE}?sslmode=disable`
  })

  const database: TestDatabase = {
    async reset() {
      if (resetSql) await admin.query(resetSql)
    },

    async stop() {
      if (running !== database) return
      running = undefined
      restoreEnv()
      await closeAppDatabase()
      await shutDown()
    }
  }

  running = database
  return database
}

async function readStructureSql(): Promise<string> {
  const path = join(process.cwd(), STRUCTURE_SQL)
  try {
    return await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    throw new Error(
      `The test database found no ${STRUCTURE_SQL} at ${path}. The DB structure should be ` +
        `in ${STRUCTURE_SQL} at the package root, next to package.json. ` +
        "The tests should be run from the package root as well.",
      { cause: error }
    )
  }
}

// Loading the module on demand, so apps don't have to have it installed if they
// don't need DB tests.
async function loadEmbeddedPostgres(): Promise<typeof EmbeddedPostgres> {
  try {
    return (await import("embedded-postgres")).default
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error
    throw new Error(
      "The test database needs the embedded-postgres package. Add it to the app's " +
        `devDependencies: npm install --save-dev ${EMBEDDED_POSTGRES}`,
      { cause: error }
    )
  }
}

async function startServer(Postgres: typeof EmbeddedPostgres): Promise<Server> {
  const isRoot = process.getuid?.() === 0
  if (isRoot) await addPostgresUser() // See comments on `addPostgresUser`

  const port = await freePort()
  const password = randomBytes(16).toString("hex")
  const databaseDir = await mkdtemp(join(tmpdir(), "trellis-test-database-"))
  const log: string[] = []
  const postgres = new Postgres({
    databaseDir,
    port,
    user: SUPERUSER,
    password,
    authMethod: "scram-sha-256",
    persistent: false,
    // npm may skip the install script that links the libraries Postgres loads.
    autoRehydrateSymlinks: true,
    // When the tests run as root, `embedded-postgres` runs Postgres as the
    // `postgres` user, and gives that user the data directory.
    createPostgresUser: isRoot,
    initdbFlags: [
      // This flag turns off flushing the DB files to disk. We don't need that,
      // because this mock database is ephemeral anyway, and skipping the flush
      // improves performance.
      "--no-sync",

      // UTF-8 with English collation - same as we have in production.
      "--encoding=UTF8",
      "--locale=C",
      "--locale-provider=icu",
      "--icu-locale=en-US"
    ],
    postgresFlags: [
      "-c", `listen_addresses=${HOST}`,
      "-c", "unix_socket_directories=", // Turn off UNIX socket.
      "-c", "fsync=off" // Same as `--no-sync` flag above - see comments there.
    ],
    onLog: (message) => log.push(message),
    onError: (error) => log.push(String(error))
  })

  try {
    await postgres.initialise()
    await writeFile(join(databaseDir, "pg_hba.conf"), HBA_CONF)
    await postgres.start()
  } catch (error) {
    await rm(databaseDir, { recursive: true, force: true })
    // embedded-postgres rejects without a reason when Postgres exits before it
    // is ready. The reason is in Postgres's log.
    const reason = error instanceof Error ? error.message : log.join("").trim()
    throw new Error(`Postgres for the test database did not start: ${reason}`, { cause: error })
  }

  return { port, password, stop: () => postgres.stop() }
}

// Postgres refuses to run as root. So when the test itself runs as root,
// `embedded-postgres` will run Postgres as `postgres`. To make that possible,
// we have to ensure such user exists and is a member of the `postgres` group.
async function addPostgresUser(): Promise<void> {
  const username = "postgres"

  // Using `flock` to avoid concurrend `useradd` calls.
  await execFileAsync("flock", [
    join(tmpdir(), "trellis-test-database-user.lock"),
    "sh",
    "-c",
    `id -u ${username} >/dev/null 2>&1 || { getent group ${username} >/dev/null || groupadd ${username}; useradd -g ${username} ${username}; }`
  ])
}

// Each test file starts its own server, so a fixed port would collide when
// files run in parallel.
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once("error", reject)
    probe.listen(0, HOST, () => {
      const { port } = probe.address() as AddressInfo
      probe.close(() => resolve(port))
    })
  })
}

// Applies structure.sql to an empty schema, as the deploy pipeline does, and
// grants the app role right to mess read/write.
async function createAppSchema(admin: Client, structureSql: string): Promise<void> {
  await admin.query(
    `CREATE ROLE ${APP_ROLE} LOGIN; CREATE SCHEMA ${APP_ROLE}; SET search_path TO ${APP_ROLE}`
  )
  try {
    await admin.query(structureSql)
  } catch (error) {
    throw structureSqlError(structureSql, error)
  }
  await admin.query(`
    GRANT USAGE ON SCHEMA ${APP_ROLE} TO ${APP_ROLE};
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${APP_ROLE} TO ${APP_ROLE};
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${APP_ROLE} TO ${APP_ROLE}
  `)
}

function structureSqlError(structureSql: string, error: unknown): unknown {
  if (!(error instanceof DatabaseError)) return error

  // Postgres reports where structure.sql failed as a character offset into the
  // whole file. We convert it to a line number.
  const line =
    error.position === undefined
      ? ""
      : ` line ${structureSql.slice(0, Number(error.position) - 1).split("\n").length}`

  return new Error(`${STRUCTURE_SQL}${line}: ${error.message}`, { cause: error })
}

// The statement that empties every table and restarts every sequence in the
// app's schema, or null when the schema has none of them.
async function resetStatement(admin: Client): Promise<string | null> {
  const { rows: tables } = await admin.query<{ name: string }>(
    "SELECT tablename AS name FROM pg_tables WHERE schemaname = $1",
    [APP_ROLE]
  )
  const { rows: sequences } = await admin.query<{ name: string }>(
    "SELECT sequencename AS name FROM pg_sequences WHERE schemaname = $1",
    [APP_ROLE]
  )

  const qualifiedName = ({ name }: { name: string }) => `${APP_ROLE}.${escapeIdentifier(name)}`
  const statements = [
    ...(tables.length > 0 ? [`TRUNCATE TABLE ${tables.map(qualifiedName).join(", ")}`] : []),
    ...sequences.map((sequence) => `ALTER SEQUENCE ${qualifiedName(sequence)} RESTART`)
  ]
  return statements.length > 0 ? statements.join("; ") : null
}
