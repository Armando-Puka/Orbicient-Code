import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

// The first Orbicient fork kept the preview browser's cookies, sign-ins and accepted certificates
// in Partitions/orbicient-preview-* folders; this build opens Partitions/t3code-preview-*.
const ORBICIENT_PARTITION_PREFIX = "orbicient-preview-";
const T3_PARTITION_PREFIX = "t3code-preview-";
const ORBICIENT_APPROVALS_FILE = "orbicient-certificate-approvals.json";
const T3_APPROVALS_FILE = "t3code-certificate-approvals.json";
// Written after the first full copy, so a partition the user clears later is not copied again.
const CARRIED_BACK_MARKER = "orbicient-preview-partitions-carried-back";
// Chromium refills these, and they hold most of a partition's size.
const SKIPPED_CACHES = new Set([
  "Cache",
  "Code Cache",
  "GPUCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
]);

/**
 * Copies each first-fork preview partition to T3's name when that name is free, once per profile;
 * the original stays. Runs before any preview session opens. A failed copy is redone next start.
 */
export const copyBackPreviewPartitions = Effect.fn("desktop.userData.copyBackPreviewPartitions")(
  function* (userDataPath: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const marker = path.join(userDataPath, CARRIED_BACK_MARKER);
    const partitions = path.join(userDataPath, "Partitions");
    if ((yield* fs.exists(marker)) || !(yield* fs.exists(partitions))) return;
    for (const name of yield* fs.readDirectory(partitions)) {
      if (!name.startsWith(ORBICIENT_PARTITION_PREFIX)) continue;
      const source = path.join(partitions, name);
      const target = path.join(
        partitions,
        T3_PARTITION_PREFIX + name.slice(ORBICIENT_PARTITION_PREFIX.length),
      );
      if ((yield* fs.exists(target)) || (yield* fs.stat(source)).type !== "Directory") continue;
      const staging = `${target}.orbicient-copy`;
      yield* fs.remove(staging, { recursive: true, force: true });
      yield* fs.makeDirectory(staging, { recursive: true });
      for (const entry of yield* fs.readDirectory(source)) {
        if (SKIPPED_CACHES.has(entry)) continue;
        yield* fs.copy(
          path.join(source, entry),
          path.join(staging, entry === ORBICIENT_APPROVALS_FILE ? T3_APPROVALS_FILE : entry),
          { preserveTimestamps: true },
        );
      }
      yield* fs.rename(staging, target);
    }
    yield* fs.writeFileString(marker, "");
  },
  (effect, userDataPath) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning("could not copy the first fork's preview partitions", {
          userDataPath,
          error: error.message,
        }),
      ),
    ),
);
