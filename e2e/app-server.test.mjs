// Drives the app in e2e/app through `startAppServer`, in a browser from
// `launchBrowser`, the way an app's browser tests do. The app imports the built
// SDK as a package, so run it with `npm run test:app-server`, which builds the
// SDK first and runs the test from the app's directory.

import assert from "node:assert/strict"
import { mkdir, rm, symlink } from "node:fs/promises"
import { dirname, join } from "node:path"
import { after, afterEach, before, beforeEach, test } from "node:test"
import { fileURLToPath } from "node:url"
import { fakeTrellisApi, launchBrowser, startAppServer } from "@collegevine/trellis-app-sdk/testing"

const SDK_DIR = join(dirname(fileURLToPath(import.meta.url)), "..")
const APP_MODULES_DIR = join(SDK_DIR, "e2e", "app", "node_modules")
const PEOPLE = {
  columns: [{ name: "name", type: "STRING" }],
  rows: [["Frodo Baggins"], ["Samwise Gamgee"]],
  truncated: false
}

let app
let browser
let trellis

before(async () => {
  // Deleting the app's node_modules also deletes Vite's bundle of the app's
  // browser dependencies, so every run starts without one, as on deploy.
  await rm(APP_MODULES_DIR, { recursive: true, force: true })
  await mkdir(join(APP_MODULES_DIR, "@collegevine"), { recursive: true })
  await symlink(SDK_DIR, join(APP_MODULES_DIR, "@collegevine", "trellis-app-sdk"), "dir")

  app = await startAppServer()
  browser = await launchBrowser()
})

after(async () => {
  await browser?.close()
  await app?.stop()
})

beforeEach(() => {
  trellis = fakeTrellisApi()
  trellis.respond("queryOntology", PEOPLE)
})

afterEach(() => trellis.uninstall())

test("serves a signed-in browser the app's pages and actions", async () => {
  await trellis.runAs({ subjectType: "school_user", name: "Bilbo Baggins" }, async () => {
    const page = await browser.newPage()

    await page.goto(app.url)

    await page.getByRole("heading", { name: "Signed in as Bilbo Baggins" }).waitFor()
    assert.deepEqual(await page.getByRole("listitem").allTextContents(), ["Frodo Baggins", "Samwise Gamgee"])

    await page.getByRole("button", { name: "Second breakfasts: 0" }).click()
    await page.getByRole("button", { name: "Second breakfasts: 1" }).waitFor()

    await page.getByLabel("Name").fill("Pippin")
    await page.getByRole("button", { name: "Greet" }).click()
    await page.getByText("Welcome to the Shire, Pippin").waitFor()

    await page.close()
  })
})

test("signs an open browser in as the user of each runAs in turn, and out after them", async () => {
  const page = await browser.newPage()

  await trellis.runAs({ subjectType: "school_user", name: "Bilbo Baggins" }, async () => {
    await page.goto(app.url)
    await page.getByRole("heading", { name: "Signed in as Bilbo Baggins" }).waitFor()
  })
  await trellis.runAs({ subjectType: "school_user", name: "Frodo Baggins" }, async () => {
    await page.reload()
    await page.getByRole("heading", { name: "Signed in as Frodo Baggins" }).waitFor()
  })
  await page.reload()

  await page.getByRole("heading", { name: "Nobody is signed in" }).waitFor()
  await page.close()
})

test("serves an anonymous deployment to a browser that nobody signed in", async () => {
  const page = await browser.newPage()

  await page.goto(app.url)

  await page.getByRole("heading", { name: "Nobody is signed in" }).waitFor()
  await page.close()
})

test("navigates to a route with a browser dependency of its own without reloading the page", async () => {
  const page = await browser.newPage()
  let loads = 0
  page.on("load", () => loads++)
  await page.goto(app.url)
  await page.getByRole("button", { name: "Second breakfasts: 0" }).click()

  await page.getByRole("link", { name: "To Rivendell" }).click()
  await page.getByRole("heading", { name: "Elrond welcomes you" }).waitFor()
  await page.getByText("Bots wait outside").waitFor()

  // Vite reloads the page as soon as it has bundled a dependency it found late.
  await page.waitForTimeout(1000)
  assert.equal(loads, 1)
  await page.close()
})

test("gives up on a missing element after 10 seconds, on pages from newPage and from newContext", async () => {
  const context = await browser.newContext()
  const pages = [await browser.newPage(), await context.newPage()]

  await Promise.all(
    pages.map(async (page) => {
      await page.setContent("<p>The Shire</p>")
      await assert.rejects(page.getByText("Mordor").waitFor(), /Timeout 10000ms exceeded/)
    })
  )
  await pages[0].close()
  await context.close()
})
