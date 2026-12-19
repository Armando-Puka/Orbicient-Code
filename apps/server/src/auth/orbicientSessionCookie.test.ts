import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import { orbicientSessionCookieName } from "./orbicientSessionCookie.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";

const layerEnvironmentAuth = (overrides: Partial<ServerConfig.ServerConfig["Service"]>) =>
  EnvironmentAuth.layer.pipe(
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(
      Layer.effect(
        ServerConfig.ServerConfig,
        Effect.map(ServerConfig.ServerConfig, (config) => ({ ...config, ...overrides })),
      ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "orbicient-cookie-" }))),
    ),
  );

const request = (cookies: Record<string, string>) =>
  ({ cookies, headers: {} }) as unknown as Parameters<
    EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
  >[0];

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))(
  "Orbicient session cookie",
  (it) => {
    it.effect.each([
      { mode: "web", host: "192.168.1.50" },
      { mode: "desktop", host: "127.0.0.1" },
    ] as const)("a $mode sign-in under the first fork's cookie name still counts", (config) =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const issued = yield* serverAuth.issueSession();
        const oldName = orbicientSessionCookieName(sessions.cookieName);
        expect(oldName).toMatch(/^orbicient_session_/);
        const signedIn = request({ [oldName ?? ""]: issued.token });

        const verified = yield* serverAuth.authenticateHttpRequest(signedIn);
        expect(verified.sessionId).toBe(issued.sessionId);
        // The session endpoint re-issues a legacy cookie under the current name.
        expect(
          EnvironmentAuth.selectRequestCredential(
            signedIn,
            sessions.cookieName,
            sessions.legacyCookieName,
          )?.source,
        ).toBe("legacy-cookie");
      }).pipe(Effect.provide(layerEnvironmentAuth(config))),
    );

    it.effect("the current cookie wins over the first fork's", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const current = yield* serverAuth.issueSession();
        const verified = yield* serverAuth.authenticateHttpRequest(
          request({
            [sessions.cookieName]: current.token,
            [orbicientSessionCookieName(sessions.cookieName) ?? ""]: "stale",
          }),
        );
        expect(verified.sessionId).toBe(current.sessionId);
        expect(orbicientSessionCookieName("other_cookie")).toBeUndefined();
      }).pipe(Effect.provide(layerEnvironmentAuth({ mode: "web", host: "192.168.1.50" }))),
    );
  },
);
