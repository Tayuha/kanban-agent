import { existsSync } from "node:fs"
import { defineConfig } from "@playwright/test"

const systemChrome = "/usr/bin/google-chrome"

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  use: {
    headless: true,
    ...(existsSync(systemChrome)
      ? { launchOptions: { executablePath: systemChrome } }
      : {}),
    trace: "retain-on-failure",
  },
})
