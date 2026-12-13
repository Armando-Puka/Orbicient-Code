import { runDesktopHandover } from "./desktopHandover";
import { INDEXED_DB_MOVES, moveIndexedDbDatabases } from "./indexedDbCarryOver";
import { showBootError } from "./lib/bootError";
import { chunkLoadState, handleChunkLoadErrors } from "./lib/chunkReloadGuard";

handleChunkLoadErrors();

// Safari has no Symbol.dispose, so a lowered `using` finds no disposer there and throws.
for (const name of ["dispose", "asyncDispose"] as const) {
  if (!(name in Symbol)) {
    Object.defineProperty(Symbol, name, { value: Symbol.for(`Symbol.${name}`) });
  }
}

// The desktop window first takes its storage over from T3 Code's old address and reloads, so
// the inline carry-over sees it. The app opens these databases as it loads, and a missing device
// key is replaced at once, so the move from their T3 names finishes next. Shared dev chunks need
// the React refresh preamble first. Catch failures before React mounts.
export const boot = runDesktopHandover()
  .catch(() => "failed" as const)
  .then((outcome) =>
    outcome === "reloading"
      ? new Promise<never>(() => {})
      : moveIndexedDbDatabases(INDEXED_DB_MOVES).catch(() => {}),
  )
  .then(() => import("./main"))
  .then(({ startup }) => startup)
  .catch((error: unknown) => {
    if (!chunkLoadState.reloadScheduled) showBootError(error);
  });
