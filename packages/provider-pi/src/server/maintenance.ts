import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  makeManualOnlyProviderMaintenanceCapabilities,
  makePackageManagedProviderMaintenanceResolver,
  readWrapperScript,
  type ProviderMaintenanceCapabilitiesResolver,
  type ProviderMaintenanceResolutionContext,
} from "@t3tools/provider-core/server/maintenanceResolver";

const DRIVER_KIND = ProviderDriverKind.make("pi");
const NPM_PACKAGE_NAME = "@earendil-works/pi-coding-agent";

const packageManaged = makePackageManagedProviderMaintenanceResolver({
  provider: DRIVER_KIND,
  npmPackageName: NPM_PACKAGE_NAME,
  mise: { tool: "pi" },
  nativeUpdate: { args: ["update", "--self"] },
});

/**
 * Pi's standalone bun-binary release ships export-html/ beside the executable (npm installs keep it
 * under dist/). Distro packages launch it from a wrapper script that `exec`s the release binary.
 */
const bunBinaryReleaseDir = Effect.fn("PiMaintenance.bunBinaryReleaseDir")(function* (
  commandPath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const releaseDir = (binary: string) =>
    fileSystem.realPath(binary).pipe(
      Effect.map((real) => path.dirname(real)),
      Effect.flatMap((dir) =>
        fileSystem
          .exists(path.join(dir, "export-html"))
          .pipe(Effect.map((exists) => (exists ? dir : null))),
      ),
      Effect.orElseSucceed(() => null),
    );
  const direct = yield* releaseDir(commandPath);
  if (direct !== null) return direct;
  const script = yield* readWrapperScript(commandPath);
  if (!script.startsWith("#!")) return null;
  const match = /^[ \t]*exec[ \t]+(?:"(\/[^"\n]+)"|'(\/[^'\n]+)'|(\/\S+))/m.exec(script);
  const target = match?.[1] ?? match?.[2] ?? match?.[3];
  return target === undefined ? null : yield* releaseDir(target);
});

const decodeReleaseManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ piConfig: Schema.optional(Schema.Struct({ name: Schema.String })) }),
  ),
);

/** Pi's `piConfig.name` rebrands a build; such a build has its own releases, not Pi's npm ones. */
const isRebrandedRelease = Effect.fn("PiMaintenance.isRebrandedRelease")(function* (
  releaseDir: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const manifest = yield* fileSystem
    .readFileString(path.join(releaseDir, "package.json"))
    .pipe(Effect.orElseSucceed(() => ""));
  const name = Option.getOrUndefined(decodeReleaseManifest(manifest))?.piConfig?.name;
  return name !== undefined && name !== "pi";
});

const resolvePiProviderMaintenance = Effect.fn("resolvePiProviderMaintenance")(function* (
  context: ProviderMaintenanceResolutionContext | null,
) {
  const capabilities = yield* packageManaged.resolve(context);
  const update = capabilities.update;
  if (!context || update?.lockKey !== `${DRIVER_KIND}-native`) return capabilities;
  // The package-managed resolver may follow a shim, so check the executable it will run.
  const releaseDir = yield* bunBinaryReleaseDir(update.executable);
  if (releaseDir === null) return capabilities;
  const packageName = (yield* isRebrandedRelease(releaseDir)) ? null : NPM_PACKAGE_NAME;
  if (context.env.PI_SELF_UPDATE_COMMAND?.trim()) return { ...capabilities, packageName };
  // `pi update --self` always refuses the bun-binary release.
  return makeManualOnlyProviderMaintenanceCapabilities({
    provider: DRIVER_KIND,
    packageName,
    installPath: context.realCommandPath,
  });
});

export const PiMaintenanceResolver: ProviderMaintenanceCapabilitiesResolver = {
  resolve: resolvePiProviderMaintenance,
};
