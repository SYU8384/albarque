import { defineConfig, devices } from "@playwright/test";

const defaultE2EBaseURL = "http://127.0.0.1:3100";
const e2eBaseURL = process.env.PLAYWRIGHT_BASE_URL ?? defaultE2EBaseURL;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: e2eBaseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure"
  },
  projects: [
    {
      name: "chromium-desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 }
      }
    },
    {
      name: "chromium-laptop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1100, height: 720 }
      }
    },
    {
      name: "chromium-tablet",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 768, height: 1024 }
      }
    },
    {
      name: "chromium-mobile",
      use: {
        ...devices["Pixel 5"],
        viewport: { width: 393, height: 851 }
      }
    }
  ],
  webServer: {
    command: process.env.PLAYWRIGHT_BASE_URL ? "npm run dev" : "npm run dev -- --port 3100",
    url: e2eBaseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000
  }
});
