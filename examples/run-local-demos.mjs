import { spawn } from "node:child_process"
import { once } from "node:events"
import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const sdkRoot = fileURLToPath(new URL("../", import.meta.url))
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"])
const syntheticSchool = "20000000-0000-4000-8000-000000000007"
const demos = [
  { name: "Agents", fixture: "agents", entry: "examples/agents-local-demo/server.mjs" },
  { name: "Enrollment Admin", fixture: "enrollment", entry: "examples/enrollment-admin-demo/server.mjs" }
]
const usage = "Usage: npm run demo:local -- <local stack state directory>"
const children = new Set()
let interrupted
let shutdown

async function readJson(path, label) {
  try {
    return JSON.parse(await readFile(path, "utf8"))
  } catch {
    throw new Error(`Cannot read ${label}. Start the local stack to create both demo fixtures.`)
  }
}

function loopbackOrigin(value, label) {
  const url = typeof value === "string" ? URL.parse(value) : null
  if (!url || url.protocol !== "http:" || !loopbackHosts.has(url.hostname) ||
      url.pathname !== "/" || url.username || url.password || url.search || url.hash) {
    throw new Error(`${label} must be a loopback HTTP origin.`)
  }
  return url
}

async function readDemoFixture(stateDir, demo) {
  const directory = join(stateDir, demo.fixture)
  const fixturePath = join(directory, "fixture-public.json")
  const fixture = await readJson(fixturePath, `${demo.fixture}/fixture-public.json`)
  if (fixture?.school_id !== syntheticSchool) {
    throw new Error(`${demo.name} requires the synthetic pilot school fixture.`)
  }
  loopbackOrigin(fixture.rails_base_url, `${demo.name} rails_base_url`)
  const browser = loopbackOrigin(fixture.browser_origin, `${demo.name} browser_origin`)
  if (browser.hostname !== "127.0.0.1" || !browser.port || fixture.browser_origin !== browser.origin) {
    throw new Error(`${demo.name} browser_origin must have the form http://127.0.0.1:<port>.`)
  }

  const credentials = await readJson(join(directory, "fixture-credentials.json"), `${demo.fixture}/fixture-credentials.json`)
  if (typeof credentials?.operator_bearer !== "string" || !/^tau_[\w-]+$/.test(credentials.operator_bearer) ||
      typeof credentials?.deployment_secret !== "string" || !/^tas_[\w-]+$/.test(credentials.deployment_secret)) {
    throw new Error(`${demo.name} needs local operator and deployment credentials. Restart the local stack to refresh them.`)
  }
  return { ...demo, fixturePath, browser, streamOrigin: fixture.orchestrator_browser_origin }
}

function start(command, args, env = process.env) {
  const child = spawn(command, args, { cwd: sdkRoot, env, stdio: "inherit", detached: process.platform !== "win32" })
  const done = once(child, "close").then(([code, signal]) => ({ code, signal }), error => ({ error: error.code }))
  const entry = { child, done }
  children.add(entry)
  void done.then(() => children.delete(entry))
  return done
}

function sendSignal(child, signal) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  try {
    if (process.platform === "win32") child.kill(signal)
    else process.kill(-child.pid, signal)
  } catch (error) {
    if (error.code !== "ESRCH") throw error
  }
}

function interrupt(signal) {
  interrupted ??= signal
  shutdown ??= stopChildren()
}

async function stopChildren() {
  const running = [...children]
  for (const { child } of running) sendSignal(child, "SIGTERM")
  const deadline = setTimeout(() => {
    for (const { child } of running) sendSignal(child, "SIGKILL")
  }, 5_000)
  try {
    await Promise.all(running.map(({ done }) => done))
  } finally {
    clearTimeout(deadline)
  }
}

function outcome({ code, signal, error }) {
  return error ?? signal ?? `exit ${code}`
}

async function run(args) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage)
    return
  }
  if (args.length !== 1 || args[0].startsWith("-")) throw new Error(usage)
  const stateDir = resolve(args[0])
  const fixtures = await Promise.all(demos.map(demo => readDemoFixture(stateDir, demo)))
  if (fixtures[0].browser.port === fixtures[1].browser.port) {
    throw new Error("Agents and Enrollment Admin need distinct browser origins.")
  }
  const configuredOrigin = process.env.AGENTS_DEMO_STREAM_ORIGIN
  const [streamOrigin, enrollmentOrigin] = configuredOrigin === undefined
    ? fixtures.map(demo => loopbackOrigin(demo.streamOrigin, `${demo.name} orchestrator_browser_origin`).origin)
    : [loopbackOrigin(configuredOrigin, "AGENTS_DEMO_STREAM_ORIGIN").origin]
  if (enrollmentOrigin && enrollmentOrigin !== streamOrigin) {
    throw new Error("Both demo fixtures must use the same Orchestrator browser origin.")
  }
  if (interrupted) return

  const npm = process.env.npm_execpath
  const build = await (npm ? start(process.execPath, [npm, "run", "build"]) : start("npm", ["run", "build"]))
  if (interrupted) return
  if (build.code !== 0) throw new Error(`SDK build failed (${outcome(build)}). Run npm ci from the SDK checkout.`)

  const finished = await Promise.race(fixtures.map(demo => start(process.execPath, [demo.entry], {
    ...process.env,
    AGENTS_DEMO_FIXTURE: demo.fixturePath,
    AGENTS_DEMO_PORT: demo.browser.port,
    AGENTS_DEMO_STREAM_ORIGIN: streamOrigin
  }).then(result => ({ name: demo.name, ...result }))))
  if (!interrupted) throw new Error(`${finished.name} stopped (${outcome(finished)}). Stopping both demo servers.`)
}

const onInterrupt = () => interrupt("SIGINT")
const onTerminate = () => interrupt("SIGTERM")
process.on("SIGINT", onInterrupt)
process.on("SIGTERM", onTerminate)
try {
  await run(process.argv.slice(2))
} catch (error) {
  if (!interrupted) {
    console.error(error.message)
    process.exitCode = 1
  }
} finally {
  await (shutdown ??= stopChildren())
  process.off("SIGINT", onInterrupt)
  process.off("SIGTERM", onTerminate)
  if (interrupted) process.exitCode = interrupted === "SIGINT" ? 130 : 143
}
