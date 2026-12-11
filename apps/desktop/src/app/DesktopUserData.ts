import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** Resolves Electron's profile folder under its own name, so it never opens T3 Code's profile. */
export const resolveUserDataPath = Effect.fn("desktop.userData.resolveUserDataPath")(
  function* (input: { readonly appDataDirectory: string; readonly isDevelopment: boolean }) {
    const path = yield* Path.Path;
    const profileName = input.isDevelopment ? "orbicient-dev" : "orbicient";
    return path.join(input.appDataDirectory, profileName);
  },
);

const GPU_CACHE_DIRECTORIES = [
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUPersistentCache",
];

// Keyed on Electron, not Chromium: Electron patches ship Chromium backports under the same Chrome version.
export const clearStaleGpuCaches = Effect.fn("desktop.userData.clearStaleGpuCaches")(
  function* (input: { readonly userDataPath: string; readonly electronVersion: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const markerPath = path.join(input.userDataPath, "gpu-cache-electron-version");
    const cachedVersion = yield* fs.readFileString(markerPath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    );
    if (cachedVersion?.trim() === input.electronVersion) return;
    for (const name of GPU_CACHE_DIRECTORIES) {
      yield* fs.remove(path.join(input.userDataPath, name), { recursive: true, force: true });
    }
    yield* fs.makeDirectory(input.userDataPath, { recursive: true });
    yield* fs.writeFileString(markerPath, input.electronVersion);
  },
  (effect, input) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning("could not clear stale GPU caches", {
          userDataPath: input.userDataPath,
          electronVersion: input.electronVersion,
          error: error.message,
        }),
      ),
    ),
);

const LEGACY_PREVIEW_PARTITION_PREFIX = "t3code-preview-";
const PREVIEW_PARTITION_PREFIX = "orbicient-preview-";
const LEGACY_CERTIFICATE_APPROVALS_FILE = "t3code-certificate-approvals.json";
/** Kept beside a preview profile's cookies, so it lives and dies with them. */
export const CERTIFICATE_APPROVALS_FILE = "orbicient-certificate-approvals.json";

const moveIfFree = Effect.fn("desktop.userData.moveIfFree")(
  function* (from: string, to: string) {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(from)) || (yield* fs.exists(to))) return;
    yield* fs.rename(from, to);
  },
  (effect, from) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning("could not move a preview partition file", {
          from,
          error: error.message,
        }),
      ),
    ),
);

/**
 * Preview sign-ins and certificate approvals live in persist:t3code-preview-* partitions in
 * profiles that predate the rename; move them before any preview session opens. A name
 * that is already taken keeps the old folder or file where it is.
 */
export const movePreviewPartitions = Effect.fn("desktop.userData.movePreviewPartitions")(
  function* (input: { readonly userDataPath: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const partitionsPath = path.join(input.userDataPath, "Partitions");
    const names = yield* fs.readDirectory(partitionsPath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed([]),
      ),
    );
    for (const name of names) {
      const folder = name.startsWith(LEGACY_PREVIEW_PARTITION_PREFIX)
        ? `${PREVIEW_PARTITION_PREFIX}${name.slice(LEGACY_PREVIEW_PARTITION_PREFIX.length)}`
        : name;
      if (!folder.startsWith(PREVIEW_PARTITION_PREFIX)) continue;
      yield* moveIfFree(path.join(partitionsPath, name), path.join(partitionsPath, folder));
      yield* moveIfFree(
        path.join(partitionsPath, folder, LEGACY_CERTIFICATE_APPROVALS_FILE),
        path.join(partitionsPath, folder, CERTIFICATE_APPROVALS_FILE),
      );
    }
  },
  (effect, input) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning("could not move preview partitions", {
          userDataPath: input.userDataPath,
          error: error.message,
        }),
      ),
    ),
);
