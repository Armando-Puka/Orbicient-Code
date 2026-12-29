import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageService from "./UsageService.ts";

it.effect(
  "fetches no price table from the network, so prices stay off until the owner turns them on",
  () => {
    const requested: Array<string> = [];
    const layer = UsageService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.sync(() => requested.push(request.url)).pipe(
                Effect.andThen(Effect.die("no request expected")),
              ),
            ),
          ),
          ServerConfig.layerTest(process.cwd(), { prefix: "usage-rates-" }),
          ServerSettings.layerTest(),
          SqlitePersistence.layerMemory,
        ),
      ),
      Layer.provideMerge(NodeServices.layer),
    );
    return Effect.gen(function* () {
      const usage = yield* UsageService.UsageService;
      const pricing = yield* usage.refreshRates;

      assert.deepEqual(requested, []);
      assert.strictEqual(pricing.knownModels, 0);
    }).pipe(Effect.provide(layer));
  },
);
