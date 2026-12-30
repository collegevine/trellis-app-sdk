import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { browserExecutablePath } from "./browser.js"

let browsers: string

beforeEach(() => {
  browsers = mkdtempSync(join(tmpdir(), "ms-playwright-"))
  vi.stubEnv("PLAYWRIGHT_BROWSERS_PATH", browsers)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(browsers, { recursive: true, force: true })
})

function install(path: string): string {
  const file = join(browsers, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, "")
  return file
}

it("finds the newest Chromium that Playwright downloaded, whichever layout its version uses", () => {
  install("chromium-1224/chrome-linux/chrome")
  const newest = install("chromium-1260/chrome-linux64/chrome")
  install("chromium_headless_shell-1300/chrome-headless-shell-linux64/chrome-headless-shell")
  mkdirSync(join(browsers, "chromium-1301", "chrome-linux64"), { recursive: true })

  expect(browserExecutablePath()).toBe(newest)
})

it("finds Chromium in the app bundle that Playwright downloads on macOS", () => {
  const app = install(
    "chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
  )

  expect(browserExecutablePath()).toBe(app)
})
