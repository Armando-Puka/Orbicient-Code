import { expect } from "e2e";

import { test, WEB } from "./orbicient.ts";

test(
  "An invalid host filter keeps the Issues page open",
  WEB,
  async ({ orbicient, app, browser }) => {
    await orbicient.project("demo");
    await orbicient.open("/issues?host=true");

    await app.screenshot("issues-invalid-host");
    await expect(browser.locator("h1")).toHaveText("Issues");
  },
);
