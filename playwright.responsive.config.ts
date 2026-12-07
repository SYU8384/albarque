import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/responsive",
  fullyParallel: false,
  retries: 0,
  workers: process.env.ALBARQUE_LOCAL_BROWSER_WORKERS === "2" ? 2 : 1,
  reporter: [["list"]],
  projects: [{
    name: "chromium-responsive",
    use: { ...devices["Desktop Chrome"] }
  }]
});
