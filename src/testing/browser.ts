import { existsSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import type { Browser } from "playwright-core"

const PLAYWRIGHT_CHROMIUM_DIR = /^chromium-(\d+)$/
const MACOS_APP_BUNDLE_SUFFIX = ".app"

// Shorter than a browser test's own timeout, so that a step waiting for a
// missing element fails with Playwright's error, which names the element,
// rather than with the test's timeout, which doesn't.
const PAGE_TIMEOUT_MS = 10_000

const GOOGLE_CHROME: Partial<Record<NodeJS.Platform, string>> = {
  linux: "/opt/google/chrome/chrome",
  darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
}

/**
 * Launches the Chromium or Google Chrome that is installed on this machine, for
 * driving the app in browser tests with Playwright. The agent's sandbox has
 * Playwright's own Chromium installed, and the CI test run has Chrome, so app
 * tests don't download a browser of their own. The app needs the
 * `playwright-core` package in its devDependencies.
 *
 * Every page that the browser opens waits at most 10 seconds for an element, a
 * navigation, or anything else, instead of Playwright's usual 30. A step that
 * waits for a missing element then fails with Playwright's error, which names
 * the element, before the test's own timeout runs out. Give a step that is slow
 * on purpose its own longer timeout, such as `waitFor({ timeout: 30_000 })`.
 *
 * Crashes when the machine has neither Playwright's Chromium nor Google Chrome.
 */
export async function launchBrowser(): Promise<Browser> {
  const { chromium } = await loadPlaywright()
  const browser = await chromium.launch({ executablePath: browserExecutablePath() })

  // Playwright sets default timeouts on contexts and pages only, not on a whole
  // browser. `newPage` creates its page's context with `newContext`, but setting
  // the timeout in both doesn't depend on that.
  const newContext = browser.newContext.bind(browser)
  browser.newContext = async (options) => {
    const context = await newContext(options)
    context.setDefaultTimeout(PAGE_TIMEOUT_MS)
    return context
  }
  const newPage = browser.newPage.bind(browser)
  browser.newPage = async (options) => {
    const page = await newPage(options)
    page.context().setDefaultTimeout(PAGE_TIMEOUT_MS)
    return page
  }
  return browser
}

// Loading the module on demand, so apps don't have to have it installed if they
// don't need browser tests.
async function loadPlaywright(): Promise<typeof import("playwright-core")> {
  try {
    return await import("playwright-core")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error
    throw new Error(
      "Browser tests need the playwright-core package. Add it to the app's devDependencies: " +
        "npm install --save-dev playwright-core",
      { cause: error }
    )
  }
}

/**
 * The path to a Chromium or Google Chrome that is installed on this machine:
 * the newest Chromium that Playwright has downloaded, whatever the version of
 * Playwright that the app uses, and otherwise Google Chrome. Crashes when
 * neither can be found.
 */
export function browserExecutablePath(): string {
  const found = playwrightChromium() ?? googleChrome()
  if (!found) {
    throw new Error(
      "Found no Chromium or Google Chrome to run browser tests in. Install Google Chrome, " +
        "or download Playwright's Chromium with `npx playwright-core install chromium`."
    )
  }
  return found
}

// Playwright keeps each Chromium it downloads in a `chromium-<revision>`
// directory, and different revisions lay out their files differently.
function playwrightChromium(): string | undefined {
  const root = playwrightBrowsersPath()
  if (!existsSync(root)) return undefined

  return readdirSync(root)
    .flatMap((name) => {
      const match = PLAYWRIGHT_CHROMIUM_DIR.exec(name)
      return match ? [{ dir: join(root, name), revision: Number(match[1]) }] : []
    })
    .sort((a, b) => b.revision - a.revision)
    .map(({ dir }) => chromiumExecutable(dir))
    .find((path) => path !== undefined)
}

function playwrightBrowsersPath(): string {
  const configured = process.env.PLAYWRIGHT_BROWSERS_PATH
  if (configured) return configured
  if (process.platform === "darwin") return join(homedir(), "Library", "Caches", "ms-playwright")
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "ms-playwright")
}

// The executable in a revision's directory: `<platform>/chrome` on Linux, and
// `<platform>/<name>.app/Contents/MacOS/<name>` on macOS.
function chromiumExecutable(revisionDir: string): string | undefined {
  for (const platform of subdirectories(revisionDir)) {
    const linux = join(platform, "chrome")
    if (isFile(linux)) return linux

    for (const bundle of subdirectories(platform).filter((dir) => dir.endsWith(MACOS_APP_BUNDLE_SUFFIX))) {
      const mac = join(bundle, "Contents", "MacOS", basename(bundle, MACOS_APP_BUNDLE_SUFFIX))
      if (isFile(mac)) return mac
    }
  }
  return undefined
}

function googleChrome(): string | undefined {
  const path = GOOGLE_CHROME[process.platform]
  return path && isFile(path) ? path : undefined
}

function subdirectories(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(dir, entry.name))
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
}
