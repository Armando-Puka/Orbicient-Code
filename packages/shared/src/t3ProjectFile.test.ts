import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  parseT3ProjectFile,
  readsLegacyProjectFile,
  T3ProjectFileFromJson,
} from "./t3ProjectFile.ts";

const decodeJson = Schema.decodeUnknownSync(T3ProjectFileFromJson);

describe("T3ProjectFileFromJson", () => {
  it("decodes lenient JSONC with comments and trailing commas", () => {
    const decoded = decodeJson(`{
      // team scripts
      "iconPath": "assets/logo.svg",
      "scripts": [
        { "name": "Dev", "command": "pnpm dev", "stopOnSettle": true, },
      ],
    }`);

    expect(decoded.iconPath).toBe("assets/logo.svg");
    expect(decoded.scripts?.[0]).toEqual({ name: "Dev", command: "pnpm dev", stopOnSettle: true });
  });
});

describe("parseT3ProjectFile", () => {
  it("reads project defaults from JSONC with a URL in a block comment", () => {
    expect(
      parseT3ProjectFile(`{
        /* See https://t3.codes/schema/t3.json */
        "defaultThreadEnvMode": "worktree"
      }`),
    ).toEqual({ defaultThreadEnvMode: "worktree" });
  });
});

describe("readsLegacyProjectFile", () => {
  it("reads orbicient.json first and t3.json when it is absent", () => {
    expect(readsLegacyProjectFile({ exists: false })).toBe(true);
    expect(readsLegacyProjectFile({ exists: true })).toBe(false);
    // Older servers omit `exists`; a file they returned is there.
    expect(readsLegacyProjectFile({})).toBe(false);
    // A pending or failed read of orbicient.json never falls back.
    expect(readsLegacyProjectFile(undefined)).toBe(false);
    expect(readsLegacyProjectFile(null)).toBe(false);
  });
});
