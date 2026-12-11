import { describe, expect, it } from "vite-plus/test";

import { clientPresentationMetadata } from "./clientMetadata.ts";

const identity = {
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  platform: "MacIntel",
  maxTouchPoints: 0,
};

describe("clientPresentationMetadata", () => {
  it("labels new browser and desktop sessions Orbicient Code", () => {
    expect(
      clientPresentationMetadata({ appVersion: "0.1.13", identity, desktopBridge: undefined })
        .label,
    ).toBe("Orbicient Code Web");
    expect(
      clientPresentationMetadata({
        appVersion: "0.1.13",
        identity,
        desktopBridge: { getClientPlatform: () => "darwin" },
      }).label,
    ).toBe("Orbicient Code Desktop");
  });
});
