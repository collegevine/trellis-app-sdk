import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { appDatabase } from "../db.js"
import { startTestDatabase, type TestDatabase } from "./test-database.js"

const STRUCTURE_SQL = `
  CREATE TABLE starships (
    id serial PRIMARY KEY,
    name text NOT NULL
  );
  CREATE TABLE crew (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    starship_id integer NOT NULL REFERENCES starships (id),
    name text NOT NULL
  );
  -- Mixed case, so reset() has to quote this table and its sequence.
  CREATE TABLE "CaptainsLog" (
    id serial PRIMARY KEY,
    entry text NOT NULL
  );
  CREATE SEQUENCE stardates;
`

// Starts a test database for an app whose package root has `structureSql` in
// its structure.sql, or has no structure.sql when it's undefined.
async function startWith(structureSql: string | undefined): Promise<TestDatabase> {
  const root = await mkdtemp(join(tmpdir(), "sdk-test-database-"))
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(root)
  try {
    if (structureSql !== undefined) await writeFile(join(root, "structure.sql"), structureSql)
    return await startTestDatabase()
  } finally {
    cwd.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
}

async function names(sql: string): Promise<string[]> {
  const { rows } = await appDatabase().query<{ name: string }>(sql)
  return rows.map((row) => row.name)
}

beforeEach(() => {
  // Unsetting this var ensures that the mock DB doesn't try to use it.
  vi.stubEnv("AWS_REGION", undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("a running test database", () => {
  let db: TestDatabase

  beforeAll(async () => {
    db = await startWith(STRUCTURE_SQL)
  })
  afterAll(() => db.stop())
  beforeEach(() => db.reset())

  it("runs the app's queries against the tables in structure.sql", async () => {
    await appDatabase().query("INSERT INTO starships (name) VALUES ($1), ($2)", [
      "Enterprise",
      "Defiant"
    ])

    const { rows } = await appDatabase().query("SELECT id, name FROM starships ORDER BY id")

    expect(rows).toEqual([
      { id: 1, name: "Enterprise" },
      { id: 2, name: "Defiant" }
    ])
  })

  it("lets the app change rows but not tables, as production does", async () => {
    await expect(appDatabase().query("CREATE TABLE tribbles (id integer)")).rejects.toThrow(
      "permission denied for schema app"
    )
    await expect(appDatabase().query("DROP TABLE starships")).rejects.toThrow(
      "must be owner of table starships"
    )
    await expect(appDatabase().query("TRUNCATE starships")).rejects.toThrow(
      "permission denied for table starships"
    )
  })

  it("sorts text in English order, as production does", async () => {
    await appDatabase().query(
      "INSERT INTO starships (name) VALUES ('enterprise'), ('Voyager'), ('Équinox'), ('Defiant')"
    )

    expect(await names("SELECT name FROM starships ORDER BY name")).toEqual([
      "Defiant",
      "enterprise",
      "Équinox",
      "Voyager"
    ])
  })

  it("reset() empties every table and restarts every sequence", async () => {
    await appDatabase().query("INSERT INTO starships (name) VALUES ('Enterprise')")
    await appDatabase().query("INSERT INTO crew (starship_id, name) VALUES (1, 'Jean-Luc Picard')")
    await appDatabase().query(`INSERT INTO "CaptainsLog" (entry) VALUES ('Stardate 41153.7')`)
    await appDatabase().query("SELECT nextval('stardates')")

    await db.reset()

    expect(await names("SELECT name FROM crew")).toEqual([])
    const starship = await appDatabase().query(
      "INSERT INTO starships (name) VALUES ('Voyager') RETURNING id"
    )
    const crewman = await appDatabase().query(
      "INSERT INTO crew (starship_id, name) VALUES (1, 'Kathryn Janeway') RETURNING id"
    )
    const logEntry = await appDatabase().query(
      `INSERT INTO "CaptainsLog" (entry) VALUES ('Stardate 48315.6') RETURNING id`
    )
    const stardate = await appDatabase().query("SELECT nextval('stardates') AS value")
    expect(starship.rows).toEqual([{ id: 1 }])
    expect(crewman.rows).toEqual([{ id: 1 }])
    expect(logEntry.rows).toEqual([{ id: 1 }])
    expect(stardate.rows).toEqual([{ value: "1" }])
  })

  it("refuses to start a second database while one runs", async () => {
    await expect(startTestDatabase()).rejects.toThrow(
      "A test database is already running. Stop it before starting another."
    )
  })
})

it("stop() closes the app's connections and restores DATABASE_URL, so another database can start", async () => {
  vi.stubEnv("DATABASE_URL", "postgresql://bilbo@bag-end.example/shire")
  const first = await startWith("CREATE TABLE rings (name text);")
  await appDatabase().query("INSERT INTO rings (name) VALUES ('One Ring')")

  await first.stop()

  expect(process.env.DATABASE_URL).toBe("postgresql://bilbo@bag-end.example/shire")

  const second = await startWith("CREATE TABLE rings (name text);")
  try {
    await first.stop()
    expect(await names("SELECT name FROM rings")).toEqual([])
  } finally {
    await second.stop()
  }
})

it("names the structure.sql line that Postgres rejects", async () => {
  await expect(
    startWith("CREATE TABLE hobbits (name text);\nCREATE TABEL dwarves (name text);")
  ).rejects.toThrow('structure.sql line 2: syntax error at or near "TABEL"')
})

it("says where structure.sql belongs when the app has none", async () => {
  await expect(startWith(undefined)).rejects.toThrow(
    /found no structure\.sql at .+structure\.sql\. The DB structure should be in structure\.sql at the package root/
  )
})
