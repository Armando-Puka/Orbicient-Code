import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ModelManifest from "./ModelManifest.ts";

const REMOTE_MANIFEST: ModelManifest.ModelManifestData = {
  ...ModelManifest.BUNDLED_MODEL_MANIFEST,
  updatedAt: "2099-01-01T00:00:00Z",
};

const layerService = (fetches: { count: number }) =>
  ServerConfig.layerTest(process.cwd(), { prefix: "model-manifest-bundled-test" }).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(ServerSettings.layerTest({})),
    Layer.provideMerge(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) => {
          fetches.count += 1;
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, Response.json(REMOTE_MANIFEST)),
          );
        }),
      ),
    ),
  );

describe("ModelManifest service", () => {
  it.effect("serves the bundled manifest and fetches nothing", () => {
    const fetches = { count: 0 };
    return Effect.gen(function* () {
      const service = yield* ModelManifest.ModelManifest;
      assert.deepStrictEqual(yield* service.refresh, ModelManifest.BUNDLED_MODEL_MANIFEST);
      assert.deepStrictEqual(yield* service.forceRefresh, ModelManifest.BUNDLED_MODEL_MANIFEST);
      assert.strictEqual(fetches.count, 0);
    }).pipe(
      Effect.provide(ModelManifest.layer.pipe(Layer.provide(layerService(fetches)))),
      Effect.scoped,
    );
  });
});
