import { describe, expect, it } from "vite-plus/test";
import {
  fitsMcpToolNameLimit,
  hermesMcpToolNameLimit,
  parseMcpToolNameLimit,
  withAgentDeviceEnvironment,
} from "./mcpSession.ts";

describe("device CLI environment", () => {
  it("preserves provider credentials and commands while routing devices to the owned daemon", () => {
    const environment = withAgentDeviceEnvironment(
      { PATH: "/provider/bin:/usr/bin", PROVIDER_KEY: "fixture" },
      {
        agentDeviceEnvironment: {
          PATH: "/t3/device/bin",
          PATH_SEPARATOR: ":",
          AGENT_DEVICE_DAEMON_BASE_URL: "http://127.0.0.1:9000",
          AGENT_DEVICE_DAEMON_AUTH_TOKEN: "fixture-device",
        },
      },
    );
    expect(environment).toEqual({
      PATH: "/t3/device/bin:/provider/bin:/usr/bin",
      PROVIDER_KEY: "fixture",
      AGENT_DEVICE_DAEMON_BASE_URL: "http://127.0.0.1:9000",
      AGENT_DEVICE_DAEMON_AUTH_TOKEN: "fixture-device",
    });
  });

  it("does not grant CLI access when device access was not supplied", () => {
    const environment = { PATH: "/usr/bin", PROVIDER_KEY: "fixture" };
    expect(withAgentDeviceEnvironment(environment, undefined)).toBe(environment);
    expect(withAgentDeviceEnvironment(environment, {})).toBe(environment);
  });
});

describe("tool name limit", () => {
  it("a provider leaves out a tool whose full name would exceed 64 characters", () => {
    const names = [
      "orbicient_environment_preferences_update",
      "orbicient_attachment_prepare_upload",
      "orbicient_thread_send_attachments",
      "orbicient_thread_read",
      "delegate_task",
    ];
    const limit = hermesMcpToolNameLimit("orbicient");
    expect(`mcp__editor_orbicient_0123abcd__`.length + limit).toBe(64);
    expect(names.filter((name) => fitsMcpToolNameLimit(name, limit))).toEqual([
      "orbicient_thread_read",
      "delegate_task",
    ]);
    expect(names.filter((name) => fitsMcpToolNameLimit(name, undefined))).toEqual(names);
    expect(hermesMcpToolNameLimit("t3-code")).toBe(34);
    expect(parseMcpToolNameLimit("32")).toBe(32);
    for (const value of [undefined, "", "0", "-1", "3.5", "x"]) {
      expect(parseMcpToolNameLimit(value)).toBeUndefined();
    }
  });
});
