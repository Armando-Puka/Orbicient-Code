import { EnvironmentId } from "@orbicient/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  SshConnectionProfile,
  SshConnectionRegistration,
} from "../connection/catalog.ts";
import {
  BearerConnectionTarget,
  ConnectionTransientError,
  PrimaryConnectionTarget,
  SshConnectionTarget,
} from "../connection/model.ts";
import {
  PullRequestRoutingPermissions,
  makePullRequestRoutingPermissions,
} from "../connection/pullRequestRoutingPermissions.ts";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  catalogRoutes,
  setRoutesInCatalog,
  registerConnectionInCatalog,
  removeConnectionFromCatalog,
  setConnectionEnabledInCatalog,
} from "./storageDocument.ts";

const decodeConnectionCatalogDocument = Schema.decodeUnknownEffect(ConnectionCatalogDocument);

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const decodeCatalogDocument = Schema.decodeUnknownSync(ConnectionCatalogDocument);
const encodeBearerTarget = Schema.encodeSync(BearerConnectionTarget);
const encodeBearerProfile = Schema.encodeSync(BearerConnectionProfile);

const BEARER_TARGET = new BearerConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Remote",
  connectionId: "bearer-1",
});
const BEARER_PROFILE = new BearerConnectionProfile({
  connectionId: BEARER_TARGET.connectionId,
  environmentId: ENVIRONMENT_ID,
  label: BEARER_TARGET.label,
  httpBaseUrl: "https://remote.example.test",
  wsBaseUrl: "wss://remote.example.test",
});
const BEARER_CREDENTIAL = new BearerConnectionCredential({
  token: "bearer-token",
});
const SSH_TARGET = new SshConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Remote",
  connectionId: "ssh-1",
});
const SSH_PROFILE = new SshConnectionProfile({
  connectionId: SSH_TARGET.connectionId,
  environmentId: ENVIRONMENT_ID,
  label: SSH_TARGET.label,
  target: { alias: "work", hostname: "work.example.test", username: "maria", port: 22 },
});
const SSH_CREDENTIAL = new BearerConnectionCredential({ token: "ssh-token" });

describe("ConnectionCatalogDocument", () => {
  it("drops relay targets and T3 Connect learned routes written by older builds", () => {
    const decoded = decodeCatalogDocument({
      schemaVersion: 1,
      targets: [
        { _tag: "RelayConnectionTarget", environmentId: "env-r", label: "Relay" },
        {
          _tag: "BearerConnectionTarget",
          environmentId: "env-l",
          label: "Learned",
          connectionId: "learned:env-l:https://lan",
        },
        {
          _tag: "BearerConnectionTarget",
          environmentId: "env-b",
          label: "Bearer",
          connectionId: "bearer:env-b",
        },
        {
          _tag: "SshConnectionTarget",
          environmentId: "env-s",
          label: "SSH",
          connectionId: "ssh:env-s",
        },
      ],
      profiles: [
        {
          _tag: "BearerConnectionProfile",
          connectionId: "learned:env-l:https://lan",
          environmentId: "env-l",
          label: "Learned",
          httpBaseUrl: "https://lan",
          wsBaseUrl: "wss://lan",
          learned: true,
          authorization: "t3-connect",
        },
        {
          _tag: "BearerConnectionProfile",
          connectionId: "bearer:env-b",
          environmentId: "env-b",
          label: "Bearer",
          httpBaseUrl: "https://bearer.example.test",
          wsBaseUrl: "wss://bearer.example.test",
        },
        {
          _tag: "SshConnectionProfile",
          connectionId: "ssh:env-s",
          environmentId: "env-s",
          label: "SSH",
          target: { alias: "devbox", hostname: "devbox.example.test", username: "me", port: 22 },
        },
      ],
      credentials: [],
      remoteDpopTokens: [],
      disabledEnvironmentIds: ["env-r", "env-b"],
      githubRoutingPermissions: [
        { environmentId: "env-r", connectionKey: "relay", permission: "read" },
        { environmentId: "env-b", connectionKey: "bearer:env-b", permission: "read" },
      ],
    });

    expect(decoded.targets.map((target) => target.environmentId)).toEqual(["env-b", "env-s"]);
    expect(decoded.profiles.map((profile) => profile.connectionId)).toEqual([
      "bearer:env-b",
      "ssh:env-s",
    ]);
    expect(decoded.disabledEnvironmentIds).toEqual(["env-b"]);
    expect(decoded.githubRoutingPermissions?.map((grant) => grant.environmentId)).toEqual([
      "env-b",
    ]);
  });

  it.effect("persists explicit GitHub trust and forgets it when a connection is removed", () =>
    Effect.gen(function* () {
      let document = EMPTY_CONNECTION_CATALOG_DOCUMENT;
      const entry = { target: BEARER_TARGET, profile: Option.some(BEARER_PROFILE), enabled: true };
      const storage = {
        read: Effect.sync(() => document.githubRoutingPermissions ?? []),
        write: (githubRoutingPermissions: NonNullable<typeof document.githubRoutingPermissions>) =>
          Effect.gen(function* () {
            document = yield* decodeConnectionCatalogDocument({
              ...document,
              githubRoutingPermissions,
            }).pipe(Effect.orDie);
          }),
      };
      const permissions = yield* makePullRequestRoutingPermissions(storage);
      expect(yield* permissions.get(entry)).toBe("off");
      yield* permissions.set(entry, "read");
      const restarted = yield* makePullRequestRoutingPermissions(storage);
      expect(yield* restarted.get(entry)).toBe("read");

      const changedEndpoint = {
        ...entry,
        profile: Option.some(
          new BearerConnectionProfile({
            ...BEARER_PROFILE,
            httpBaseUrl: "https://different.example.test",
          }),
        ),
      };
      expect(yield* restarted.get(changedEndpoint)).toBe("off");
      expect(
        yield* restarted.get({
          ...entry,
          profile: Option.some(
            new BearerConnectionProfile({
              ...BEARER_PROFILE,
              wsBaseUrl: "wss://different.example.test",
            }),
          ),
        }),
      ).toBe("off");
      expect(
        yield* restarted.get({
          target: SSH_TARGET,
          profile: Option.some(SSH_PROFILE),
          enabled: true,
        }),
      ).toBe("off");
      yield* restarted.set(entry, "read-write");
      expect(yield* restarted.get(entry)).toBe("read-write");
      yield* restarted.forget(ENVIRONMENT_ID);
      expect(yield* restarted.get(entry)).toBe("off");
      const afterRemoval = yield* makePullRequestRoutingPermissions(storage);
      expect(yield* afterRemoval.get(entry)).toBe("off");

      yield* permissions.set(entry, "read");
      document = removeConnectionFromCatalog(document, ENVIRONMENT_ID);
      const afterCatalogRemoval = yield* makePullRequestRoutingPermissions(storage);
      expect(yield* afterCatalogRemoval.get(entry)).toBe("off");
    }),
  );

  it.effect("requires explicit trust for primary and SSH connections independently", () =>
    Effect.gen(function* () {
      const permissions = yield* makePullRequestRoutingPermissions({
        read: Effect.succeed([]),
        write: () => Effect.void,
      });
      const entries = [
        {
          target: new PrimaryConnectionTarget({
            environmentId: ENVIRONMENT_ID,
            label: "Local",
            httpBaseUrl: "http://localhost:3000",
            wsBaseUrl: "ws://localhost:3000",
          }),
          profile: Option.none(),
          enabled: true,
        },
        {
          enabled: true,
          target: new SshConnectionTarget({
            environmentId: ENVIRONMENT_ID,
            label: "SSH",
            connectionId: "ssh-1",
          }),
          profile: Option.some(
            new SshConnectionProfile({
              environmentId: ENVIRONMENT_ID,
              label: "SSH",
              connectionId: "ssh-1",
              target: { alias: "work", hostname: "work.example.test", username: "maria", port: 22 },
            }),
          ),
        },
      ];
      for (const entry of entries) {
        expect(yield* permissions.get(entry)).toBe("off");
        yield* permissions.set(entry, "read");
        expect(yield* permissions.get(entry)).toBe("read");
        yield* permissions.set(entry, "off");
        expect(yield* permissions.get(entry)).toBe("off");
      }
    }),
  );

  it.effect("does not enable GitHub routing when permission persistence fails", () =>
    Effect.gen(function* () {
      const entry = { target: BEARER_TARGET, profile: Option.some(BEARER_PROFILE), enabled: true };
      expect(yield* (yield* PullRequestRoutingPermissions).get(entry)).toBe("off");
      const permissions = yield* makePullRequestRoutingPermissions({
        read: Effect.succeed([]),
        write: () =>
          Effect.fail(
            new ConnectionTransientError({
              reason: "remote-unavailable",
              detail: "storage unavailable",
            }),
          ),
      });
      yield* permissions.set(entry, "read-write").pipe(Effect.flip);
      expect(yield* permissions.get(entry)).toBe("off");
    }),
  );

  it("replaces obsolete connection metadata when the route changes kind", () => {
    const bearer = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new BearerConnectionRegistration({
        target: BEARER_TARGET,
        profile: BEARER_PROFILE,
        credential: BEARER_CREDENTIAL,
      }),
    );
    const ssh = registerConnectionInCatalog(
      bearer,
      new SshConnectionRegistration({
        target: SSH_TARGET,
        profile: SSH_PROFILE,
        credential: SSH_CREDENTIAL,
      }),
    );

    expect(ssh.targets).toEqual([SSH_TARGET]);
    expect(ssh.profiles).toEqual([SSH_PROFILE]);
    expect(ssh.credentials).toEqual([
      { connectionId: SSH_TARGET.connectionId, credential: SSH_CREDENTIAL },
    ]);
  });

  it("removes every catalog record owned by an explicit disconnect", () => {
    const registered = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new BearerConnectionRegistration({
        target: BEARER_TARGET,
        profile: BEARER_PROFILE,
        credential: BEARER_CREDENTIAL,
      }),
    );

    expect(removeConnectionFromCatalog(registered, ENVIRONMENT_ID)).toEqual(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
    );
  });

  it("drops the relay tokens older builds saved and keeps every other record", () => {
    const decoded = decodeCatalogDocument({
      schemaVersion: 1,
      targets: [encodeBearerTarget(BEARER_TARGET)],
      profiles: [encodeBearerProfile(BEARER_PROFILE)],
      credentials: [
        {
          connectionId: BEARER_TARGET.connectionId,
          credential: { _tag: "BearerConnectionCredential", token: "bearer-token" },
        },
      ],
      remoteDpopTokens: [
        {
          environmentId: ENVIRONMENT_ID,
          accountId: "account-1",
          label: "Remote",
          endpoint: {
            httpBaseUrl: "https://remote.example.test",
            wsBaseUrl: "wss://remote.example.test",
            providerKind: "cloudflare_tunnel",
          },
          accessToken: "dpop-token",
          expiresAtEpochMs: 1_000_000,
          dpopThumbprint: "thumbprint",
        },
      ],
      disabledEnvironmentIds: [],
    });

    expect(decoded).not.toHaveProperty("remoteDpopTokens");
    expect(decoded.targets).toEqual([BEARER_TARGET]);
    expect(decoded.profiles).toEqual([BEARER_PROFILE]);
    expect(decoded.credentials).toEqual([
      { connectionId: BEARER_TARGET.connectionId, credential: BEARER_CREDENTIAL },
    ]);
  });

  it("decodes a document written before the disabled list existed", () => {
    const decoded = decodeCatalogDocument({
      schemaVersion: 1,
      targets: [],
      profiles: [],
      credentials: [],
      remoteDpopTokens: [],
    });

    expect(decoded.disabledEnvironmentIds).toEqual([]);
  });

  it("switches a saved environment off and back on without touching its records", () => {
    const registered = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new BearerConnectionRegistration({
        target: BEARER_TARGET,
        profile: BEARER_PROFILE,
        credential: BEARER_CREDENTIAL,
      }),
    );

    const disabled = setConnectionEnabledInCatalog(registered, ENVIRONMENT_ID, false);
    expect(disabled.disabledEnvironmentIds).toEqual([ENVIRONMENT_ID]);
    expect(disabled.targets).toEqual(registered.targets);
    expect(disabled.credentials).toEqual(registered.credentials);
    expect(
      setConnectionEnabledInCatalog(disabled, ENVIRONMENT_ID, false).disabledEnvironmentIds,
    ).toEqual([ENVIRONMENT_ID]);

    expect(
      setConnectionEnabledInCatalog(disabled, ENVIRONMENT_ID, true).disabledEnvironmentIds,
    ).toEqual([]);
    expect(
      registerConnectionInCatalog(
        disabled,
        new BearerConnectionRegistration({
          target: BEARER_TARGET,
          profile: BEARER_PROFILE,
          credential: BEARER_CREDENTIAL,
        }),
      ).disabledEnvironmentIds,
    ).toEqual([ENVIRONMENT_ID]);
    expect(removeConnectionFromCatalog(disabled, ENVIRONMENT_ID).disabledEnvironmentIds).toEqual(
      [],
    );
  });

  it("persists the normalized SSH profile and its paired token beside its target", () => {
    const target = new SshConnectionTarget({
      environmentId: ENVIRONMENT_ID,
      label: "SSH",
      connectionId: "ssh-1",
    });
    const profile = new SshConnectionProfile({
      connectionId: target.connectionId,
      environmentId: target.environmentId,
      label: target.label,
      target: {
        alias: "devbox",
        hostname: "devbox.example.test",
        username: "developer",
        port: 22,
      },
    });
    const document = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new SshConnectionRegistration({ target, profile, credential: BEARER_CREDENTIAL }),
    );

    expect(document.targets).toEqual([target]);
    expect(document.profiles).toEqual([profile]);
    expect(document.credentials).toEqual([
      { connectionId: target.connectionId, credential: BEARER_CREDENTIAL },
    ]);
    // Removing the route forgets its token too.
    expect(removeConnectionFromCatalog(document, ENVIRONMENT_ID).credentials).toEqual([]);
  });

  it("keeps every route of an environment and drops only a removed route's records", () => {
    const withBearer = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new BearerConnectionRegistration({
        target: BEARER_TARGET,
        profile: BEARER_PROFILE,
        credential: BEARER_CREDENTIAL,
      }),
    );
    const withSsh = registerConnectionInCatalog(
      withBearer,
      new SshConnectionRegistration({
        target: SSH_TARGET,
        profile: SSH_PROFILE,
        credential: SSH_CREDENTIAL,
      }),
      [BEARER_TARGET, SSH_TARGET],
    );
    expect(catalogRoutes(withSsh, ENVIRONMENT_ID)).toEqual([BEARER_TARGET, SSH_TARGET]);
    expect(withSsh.credentials).toHaveLength(2);

    const sshOnly = setRoutesInCatalog(withSsh, ENVIRONMENT_ID, [SSH_TARGET]);
    expect(sshOnly.targets).toEqual([SSH_TARGET]);
    expect(sshOnly.profiles).toEqual([SSH_PROFILE]);
    expect(sshOnly.credentials.map((value) => value.connectionId)).toEqual([
      SSH_TARGET.connectionId,
    ]);

    const bearerOnly = setRoutesInCatalog(withSsh, ENVIRONMENT_ID, [BEARER_TARGET]);
    expect(bearerOnly.credentials.map((value) => value.connectionId)).toEqual([
      BEARER_TARGET.connectionId,
    ]);
  });

  it("keeps an environment's position in the catalog when its routes change", () => {
    const other = new BearerConnectionTarget({
      environmentId: EnvironmentId.make("environment-2"),
      label: "Other",
      connectionId: "other",
    });
    const document = {
      ...EMPTY_CONNECTION_CATALOG_DOCUMENT,
      targets: [SSH_TARGET, other],
    };
    expect(
      setRoutesInCatalog(document, ENVIRONMENT_ID, [BEARER_TARGET, SSH_TARGET]).targets,
    ).toEqual([BEARER_TARGET, SSH_TARGET, other]);
  });
});
