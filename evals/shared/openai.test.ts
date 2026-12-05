import { describe, expect, it, vi } from "vite-plus/test";
import { openaiConfig } from "./openai.ts";

describe("openaiConfig", () => {
  it("fails without OPENAI_API_KEY", () => {
    using _env = { [Symbol.dispose]: () => vi.unstubAllEnvs() };
    vi.stubEnv("OPENAI_API_KEY", "");
    expect(() => openaiConfig()).toThrow(/OPENAI_API_KEY/);
  });
});
