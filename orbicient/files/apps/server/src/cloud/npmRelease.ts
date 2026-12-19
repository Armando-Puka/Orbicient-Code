import {
  ServerNpmReleaseError,
  type ServerNpmRelease,
  type ServerNpmReleaseInput,
} from "@t3tools/contracts";
import { NO_RELEASE_SOURCE_MESSAGE } from "@t3tools/shared/cliRelease";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

// Orbicient publishes no npm package; T3's `t3` package is not looked up.
export class NpmRelease extends Context.Service<
  NpmRelease,
  {
    readonly get: (
      input: ServerNpmReleaseInput,
    ) => Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError>;
  }
>()("t3/cloud/npmRelease") {}

export const make = Effect.fn("NpmRelease.make")(function* () {
  return NpmRelease.of({
    get: () => Effect.fail(new ServerNpmReleaseError({ reason: NO_RELEASE_SOURCE_MESSAGE })),
  });
});

export const layer = Layer.effect(NpmRelease, make());
