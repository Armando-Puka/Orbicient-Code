// @effect-diagnostics nodeBuiltinImport:off - Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadRepoEnv } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("applies process, root local, and root precedence in that order", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(NodePath.join(repoRoot, ".env"), "APP_VARIANT=root\nPORT=1\n");
    NodeFS.writeFileSync(NodePath.join(repoRoot, ".env.local"), "APP_VARIANT=local\n");

    expect(loadRepoEnv({ baseEnv: {}, repoRoot })).toMatchObject({
      APP_VARIANT: "local",
      PORT: "1",
    });
    expect(loadRepoEnv({ baseEnv: { APP_VARIANT: "ci" }, repoRoot }).APP_VARIANT).toBe("ci");
  });

  it("derives no sign-in or relay variables from the ones it reads", () => {
    const repoRoot = makeTemporaryDirectory();
    const env = loadRepoEnv({
      baseEnv: {
        ORBICIENT_CLERK_PUBLISHABLE_KEY: "pk_ci",
        ORBICIENT_RELAY_URL: "https://relay.test",
      },
      repoRoot,
    });
    expect(env).not.toHaveProperty("VITE_CLERK_PUBLISHABLE_KEY");
    expect(env).not.toHaveProperty("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY");
    expect(env).not.toHaveProperty("VITE_ORBICIENT_RELAY_URL");
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
