import { afterEach, expect, it, vi } from "vite-plus/test";

import { printCliVersion } from "./cliVersion.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each([
  { name: "a colour terminal", forceColor: "1" },
  { name: "plain output", forceColor: "0" },
])("prints the orbicient command's version in $name", ({ forceColor }) => {
  vi.stubEnv("FORCE_COLOR", forceColor);
  vi.stubEnv("NO_COLOR", "");
  vi.stubEnv("TERM", "xterm-256color");
  const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

  printCliVersion();

  const printed = String(write.mock.calls[0]?.[0]).replace(/\x1b\[[\d;]*m/g, "");
  expect(printed).toMatch(/^orbicient v\S+\n$/);
});
