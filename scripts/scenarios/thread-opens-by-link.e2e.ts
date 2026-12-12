import { expect } from "e2e";

import { test, WEB } from "./orbicient.ts";

test(
  "A seeded thread opens by its link and shows its history",
  WEB,
  async ({ orbicient, app, screen }) => {
    const project = await orbicient.project("demo");
    const thread = await orbicient.thread({
      project,
      title: "Earlier work",
      messages: ["first", "second"],
    });
    await orbicient.open(thread);

    await expect(screen.getByText("second fixture turn complete", { exact: false })).toBeVisible();
    await app.screenshot("thread");
  },
);
