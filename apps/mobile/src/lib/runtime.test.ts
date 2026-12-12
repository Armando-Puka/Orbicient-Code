/// <reference types="node" />

import * as NodeCrypto from "node:crypto";

import { afterAll, vi } from "vite-plus/test";
import { assert, it } from "@effect/vitest";
import { Dpop } from "@orbicient/client-runtime/authorization";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { layer, runtime } from "./runtime";

vi.mock("./protectedData", () => ({ whenProtectedDataAvailable: () => Promise.resolve() }));
vi.mock("../persistence/layer", async () => ({
  layer: (await import("effect/Layer")).empty,
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  getRandomBytes: (byteCount: number) => new Uint8Array(NodeCrypto.randomBytes(byteCount)),
  getRandomBytesAsync: (byteCount: number) =>
    Promise.resolve(new Uint8Array(NodeCrypto.randomBytes(byteCount))),
  digest: (algorithm: string, data: Uint8Array) =>
    Promise.resolve(new Uint8Array(NodeCrypto.createHash(algorithm).update(data).digest()).buffer),
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: () => Promise.resolve(null),
  setItemAsync: () => Promise.resolve(),
  deleteItemAsync: () => Promise.resolve(),
}));

afterAll(() => runtime.dispose());

// Direct pairing reads the signer with Effect.serviceOption, so losing it silently falls back to bearer tokens.
it.effect("the mobile runtime provides the DPoP signer direct pairing uses", () =>
  Effect.gen(function* () {
    const context = yield* Layer.build(layer);

    assert.isTrue(Option.isSome(Context.getOption(context, Dpop.DpopSigner)));
  }).pipe(Effect.scoped),
);

it.effect("the mobile runtime builds no relay service", () =>
  Effect.gen(function* () {
    const context = yield* Layer.build(layer);

    assert.deepStrictEqual(
      [...context.mapUnsafe.keys()].filter((key) => key.toLowerCase().includes("relay")),
      [],
    );
  }).pipe(Effect.scoped),
);
