import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: process.env.APP_VARIANT }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.orbicient.code", "orbicient", "Orbicient Code"],
  ["development", "com.orbicient.code.dev", "orbicient-dev", "Orbicient Code Dev"],
  ["preview", "com.orbicient.code.preview", "orbicient-preview", "Orbicient Code Preview"],
  ["production", "com.orbicient.code", "orbicient", "Orbicient Code"],
])(
  "uses Orbicient's identifiers, scheme and name for APP_VARIANT=%j",
  async (value, identifier, scheme, name) => {
    const config = await loadConfig(value);
    expect(config.ios?.bundleIdentifier).toBe(identifier);
    expect(config.android?.package).toBe(identifier);
    expect(config.scheme).toBe(scheme);
    expect(config.name).toBe(name);
    expect(config.slug).toBe("orbicient-code");
  },
);
