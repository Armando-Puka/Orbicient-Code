import { ProviderDriverKind } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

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
const isBunBinaryRelease = Effect.fn("PiMaintenance.isBunBinaryRelease")(function* (
  commandPath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hasExportHtml = (binary: string) =>
    fileSystem.realPath(binary).pipe(
      Effect.flatMap((real) => fileSystem.exists(path.join(path.dirname(real), "export-html"))),
      Effect.orElseSucceed(() => false),
    );
  if (yield* hasExportHtml(commandPath)) return true;
  const script = yield* readWrapperScript(commandPath);
  if (!script.startsWith("#!")) return false;
  const match = /^[ \t]*exec[ \t]+(?:"(\/[^"\n]+)"|'(\/[^'\n]+)'|(\/\S+))/m.exec(script);
  const target = match?.[1] ?? match?.[2] ?? match?.[3];
  return target !== undefined && (yield* hasExportHtml(target));
});

const resolvePiProviderMaintenance = Effect.fn("resolvePiProviderMaintenance")(function* (
  context: ProviderMaintenanceResolutionContext | null,
) {
  const capabilities = yield* packageManaged.resolve(context);
  // The package-managed resolver may follow a shim, so check the executable it will run.
  const update = capabilities.update;
  if (
    !context ||
    update?.lockKey !== `${DRIVER_KIND}-native` ||
    !(yield* isBunBinaryRelease(update.executable)) ||
    // Pi also reads a `selfUpdateCommand` from its own settings file, which is Pi's alone to open.
    context.env.PI_SELF_UPDATE_COMMAND?.trim()
  ) {
    return capabilities;
  }
  // `pi update --self` always refuses the bun-binary release.
  return makeManualOnlyProviderMaintenanceCapabilities({
    provider: DRIVER_KIND,
    packageName: NPM_PACKAGE_NAME,
    installPath: context.realCommandPath,
  });
});

export const PiMaintenanceResolver: ProviderMaintenanceCapabilitiesResolver = {
  resolve: resolvePiProviderMaintenance,
};
