import { Dpop } from "@orbicient/client-runtime/authorization";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { layer } from "./runtime";

// Direct pairing reads the signer with Effect.serviceOption, so losing it silently falls back to bearer tokens.
it.effect("the web runtime provides the DPoP signer direct pairing uses", () =>
  Effect.gen(function* () {
    const context = yield* Layer.build(layer);

    assert.isTrue(Option.isSome(Context.getOption(context, Dpop.DpopSigner)));
  }).pipe(Effect.scoped),
);

it.effect("the web runtime builds no relay service", () =>
  Effect.gen(function* () {
    const context = yield* Layer.build(layer);

    assert.deepStrictEqual(
      [...context.mapUnsafe.keys()].filter((key) => key.toLowerCase().includes("relay")),
      [],
    );
  }).pipe(Effect.scoped),
);
