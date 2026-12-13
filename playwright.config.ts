import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;

export default defineConfig({
  testDir: "tests/e2e",
  workers: 1, // one in-process PGlite is shared by every test
  // iPhone 15 viewport/touch/UA on Chromium: WebKit drops the Secure session cookie on http://localhost.
  use: { ...devices["iPhone 15"], defaultBrowserType: "chromium", baseURL: `http://localhost:${PORT}` },
  webServer: {
    command: `npx next dev -p ${PORT}`,
    url: `http://localhost:${PORT}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      DATABASE_URL: "pglite:memory",
      APP_PASSWORD: "e2e-password-e2e-password",
      SESSION_SECRET: "e2e-session-secret-e2e-session-secret",
      API_TOKEN: "e2e-token-e2e-token-e2e-token-e2e-token",
      ORGANIZER: "fake",
    },
  },
});
