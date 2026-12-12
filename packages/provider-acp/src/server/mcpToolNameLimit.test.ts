import { describe, expect, it } from "vite-plus/test";

import { withMcpToolNameLimit } from "./AcpSessionRuntime.ts";

describe("withMcpToolNameLimit", () => {
  it("adds the tool-name limit to the app's own stdio and http entries only", () => {
    const stdio = { name: "orbicient", command: "node", args: ["bridge"], env: [] };
    const http = { type: "http" as const, name: "orbicient", url: "http://x/mcp", headers: [] };
    const user = { name: "docs", command: "docs-mcp", args: [], env: [] };

    expect(withMcpToolNameLimit(stdio, 32)).toEqual({
      ...stdio,
      env: [{ name: "ORBICIENT_ACP_MCP_TOOL_NAME_LIMIT", value: "32" }],
    });
    expect(withMcpToolNameLimit(http, 32)).toEqual({
      ...http,
      headers: [{ name: "orbicient-tool-name-limit", value: "32" }],
    });
    expect(withMcpToolNameLimit(user, 32)).toBe(user);
  });
});
