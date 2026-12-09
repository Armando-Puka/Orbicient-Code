import { INDEXED_DB_MOVES, moveIndexedDbDatabases } from "./indexedDbCarryOver";
import { showBootError } from "./lib/bootError";
import { chunkLoadState, handleChunkLoadErrors } from "./lib/chunkReloadGuard";

handleChunkLoadErrors();

// The app opens these databases as it loads, and a missing device key is replaced at once, so
// the move from their T3 names finishes first. Shared dev chunks need the React refresh preamble
// first. Catch failures before React mounts.
export const boot = moveIndexedDbDatabases(INDEXED_DB_MOVES)
  .catch(() => {})
  .then(() => import("./main"))
  .then(({ startup }) => startup)
  .catch((error: unknown) => {
    if (!chunkLoadState.reloadScheduled) showBootError(error);
  });
