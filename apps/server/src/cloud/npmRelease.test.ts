import { expect, it } from "@effect/vitest";
import { ServerNpmReleaseError } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";

import * as NpmRelease from "./npmRelease.ts";

it.effect("reports that no release source is set without running npm or calling a registry", () =>
  Effect.gen(function* () {
    const release = yield* NpmRelease.NpmRelease;
    const error = yield* release.get({ spec: "latest" }).pipe(Effect.flip);
    expect(error).toBeInstanceOf(ServerNpmReleaseError);
    expect(error.reason).toContain("No release source is set");
  }).pipe(Effect.provide(NpmRelease.layer)),
);
