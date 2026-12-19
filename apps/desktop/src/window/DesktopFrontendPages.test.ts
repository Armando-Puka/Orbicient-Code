import { describe, expect, it } from "vite-plus/test";

import { pickerHtml } from "./DesktopFrontendPages.ts";

describe("the custom frontend picker", () => {
  it("links to no website, since Orbicient has none to host a guide", () => {
    expect(pickerHtml("")).not.toMatch(/href="https?:/);
  });
});
