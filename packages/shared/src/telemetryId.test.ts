import { describe, expect, it } from "vite-plus/test";

import { hashTelemetryId } from "./telemetryId.ts";

describe("hashTelemetryId", () => {
  it("gives a lowercase SHA-256 digest, never the raw id", () => {
    expect(hashTelemetryId("user_connect")).toMatch(/^[0-9a-f]{64}$/u);
    expect(hashTelemetryId("user_connect")).not.toContain("user_connect");
  });
});
