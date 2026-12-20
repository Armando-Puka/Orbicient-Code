import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const branding = vi.hoisted(() => ({ APP_VERSION: "0.0.34" }));
vi.mock("./branding", () => branding);
import { manualServerUpdateCommand, resolveVersionMismatch } from "./versionSkew";

const MISMATCH_HINT =
  "Version mismatch. Try syncing the client and server to the same Orbicient Code version.";

describe("versionSkew", () => {
  it("offers a command only for Orbicient's own launcher, and safely quotes its paths", () => {
    expect(
      manualServerUpdateCommand("0.0.45", {
        kind: "t3-launcher",
        launcher: "orbicient",
        baseDir: "/home/u/.orbicient",
      }),
    ).toBe("'orbicient' update --base-dir '/home/u/.orbicient' 0.0.45");
    expect(
      manualServerUpdateCommand("0.0.45", {
        kind: "t3-launcher",
        launcher: "/opt/maria's bin/orbicient",
        baseDir: "/data/orbicient home",
      }),
    ).toBe("'/opt/maria'\\''s bin/orbicient' update --base-dir '/data/orbicient home' 0.0.45");
  });
  it("never offers a command that runs or installs T3's npm package", () => {
    for (const installation of [
      { kind: "npm-global", prefix: "/opt/node" },
      { kind: "npx" },
      { kind: "pnpm-dlx" },
      { kind: "bunx" },
      undefined,
    ] as const) {
      expect(manualServerUpdateCommand("0.0.45", installation), installation?.kind).toBeNull();
    }
  });
  beforeEach(() => {
    branding.APP_VERSION = "0.0.34";
  });

  it("returns a mismatch when the server is behind the client", () => {
    expect(resolveVersionMismatch("0.0.33")).toEqual({
      clientVersion: "0.0.34",
      serverVersion: "0.0.33",
      hint: MISMATCH_HINT,
    });
  });

  it("does not warn when the server is ahead of the client", () => {
    expect(resolveVersionMismatch("0.0.35")).toBeNull();
    expect(resolveVersionMismatch("9.9.9")).toBeNull();
  });

  it.each(["0.0.34-nightly.20260823.1124"])(
    "warns when nightly server %s is behind a nightly client on the same release",
    (serverVersion) => {
      branding.APP_VERSION = "0.0.34-nightly.20260824.1125";

      expect(resolveVersionMismatch(serverVersion)).toEqual({
        clientVersion: "0.0.34-nightly.20260824.1125",
        serverVersion,
        hint: MISMATCH_HINT,
      });
    },
  );
});
