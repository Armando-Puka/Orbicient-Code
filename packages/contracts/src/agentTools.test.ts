import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { McpServerName } from "./agentTools.ts";

const decodeServerName = Schema.decodeResult(McpServerName);
const accepts = (name: string) => decodeServerName(name)._tag === "Success";

describe("McpServerName", () => {
  it("user MCP servers named orbicient, orbicient-direct or orbicient_direct are refused", () => {
    for (const name of [
      "orbicient",
      "orbicient-direct",
      "orbicient_direct",
      "t3-code",
      "t3-code-direct",
    ]) {
      expect(accepts(name), name).toBe(false);
    }
    for (const name of ["orbicient-docs", "docs", "t3"]) expect(accepts(name), name).toBe(true);
  });
});
