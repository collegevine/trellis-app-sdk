import { existsSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"

const PLAYWRIGHT_CHROMIUM_DIR = /^chromium-(\d+)$/
const MACOS_APP_BUNDLE_SUFFIX = ".app"

const GOOGLE_CHROME: Partial<Record<NodeJS.Platform, string>> = {
  linux: "/opt/google/chrome/chrome",
  darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
}

/**
 * The path to a Chromium or Google Chrome that is installed on this machine,
 * for passing to Playwright in `chromium.launch({ executablePath })`. The
 * agent's sandbox has Playwright's own Chromium installed, and the CI test run
 * has Chrome. App tests shouldn't download/install their own browser.
 *
 * It returns the newest Chromium that Playwright has downloaded, whatever the
 * version of Playwright that the app uses, and otherwise Google Chrome. Crashes
 * when neither can be found.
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
