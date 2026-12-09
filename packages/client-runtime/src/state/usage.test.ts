import { EnvironmentId, ProviderInstanceId, ProviderSetupError } from "@orbicient/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { refreshUsageLimits, resetCreditFailureText } from "./usage.ts";

describe("limits refresh cooldown", () => {
  it("shares an in-flight check and skips duplicate automatic refreshes", async () => {
    const id = EnvironmentId.make("limits-in-flight");
    const oldCheck = Promise.withResolvers<string>();
    const first = refreshUsageLimits(id, () => oldCheck.promise, true);
    const newCheck = vi.fn(async () => "new limits");
    const manual = refreshUsageLimits(id, newCheck);
    expect(await refreshUsageLimits(id, newCheck, true)).toBeUndefined();
    expect(newCheck).not.toHaveBeenCalled();
    oldCheck.resolve("old limits");
    expect(await first).toBe("old limits");
    expect(await manual).toBe("old limits");
    expect(newCheck).not.toHaveBeenCalled();
  });
});

describe("reset credit failure text", () => {
  it("shows the server's reason, falling back only when there is none", () => {
    const refused = new ProviderSetupError({
      instanceId: ProviderInstanceId.make("claude"),
      operation: "consume-reset-credit",
      detail: "This provider is disabled.",
    });
    expect(resetCreditFailureText(AsyncResult.failure(Cause.fail(refused)))).toBe(
      "This provider is disabled.",
    );
    expect(resetCreditFailureText(AsyncResult.failure(Cause.die("Socket closed")))).toBe(
      "Socket closed",
    );
    for (const cause of [Cause.fail({}), Cause.interrupt()]) {
      expect(resetCreditFailureText(AsyncResult.failure(cause))).toBe(
        "Could not use the reset credit.",
      );
    }
  });
});
