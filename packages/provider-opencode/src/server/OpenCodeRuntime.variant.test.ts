import { ProviderInstanceId } from "@orbicient/contracts";
import { createModelSelection, DEFAULT_VARIANT_CHOICE_ID } from "@orbicient/shared/model";
import { describe, expect, it } from "vite-plus/test";

import { openCodeVariant } from "./OpenCodeRuntime.ts";

const withVariant = (value: string) => ({
  ...createModelSelection(ProviderInstanceId.make("opencode"), "ling"),
  options: [{ id: "variant", value }],
});

describe("openCodeVariant", () => {
  it("names the default choice after Orbicient and never sends it to OpenCode", () => {
    expect(DEFAULT_VARIANT_CHOICE_ID).toBe("orbicient:default");
    expect(openCodeVariant(withVariant(DEFAULT_VARIANT_CHOICE_ID))).toBeUndefined();
  });

  it("never sends an old t3:default selection to OpenCode as a variant", () => {
    expect(openCodeVariant(withVariant("t3:default"))).toBeUndefined();
    expect(openCodeVariant(withVariant("high"))).toBe("high");
  });
});
