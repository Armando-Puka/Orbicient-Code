import { expect } from "e2e";

import { test, WEB } from "./orbicient.ts";

test(
  "Closing Usage by shortcut restores focus on Issues",
  WEB,
  async ({ orbicient, app, browser, screen }) => {
    await orbicient.project("demo");
    await orbicient.open("/issues");

    await browser.locator('button[aria-label^="Sort issues:"]').click();
    await browser.keyboard.press("ArrowDown");
    await browser.locator('[role="menuitemradio"]:focus').waitFor();

    await browser.keyboard.press("ControlOrMeta+u");
    const usage = screen.getByRole("dialog", "Usage");
    await usage.waitFor();
    await browser.keyboard.press("ControlOrMeta+u");
    await usage.waitFor({ state: "hidden" });

    await app.screenshot("after-usage-closes");
    await expect(browser.locator("main:focus, main :focus")).toHaveCount(1);
  },
);
