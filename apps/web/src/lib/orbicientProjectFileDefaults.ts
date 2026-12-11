import {
  LEGACY_PROJECT_FILE_NAME,
  PROJECT_FILE_NAME,
  type EnvironmentId,
  type ProjectReadFileResult,
  type OrbicientProjectFile,
} from "@orbicient/contracts";
import {
  parseOrbicientProjectFile,
  readsLegacyProjectFile,
} from "@orbicient/shared/orbicientProjectFile";
import { executeAtomQuery } from "@orbicient/client-runtime/state/runtime";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import {
  getProjectFileQueryAtom,
  resolveProjectFileQueryData,
} from "~/components/files/projectFilesQueryState";
import { appAtomRegistry } from "~/rpc/atomRegistry";

function toOrbicientProjectFile(data: ProjectReadFileResult | null): OrbicientProjectFile | null {
  if (data === null || data.exists === false || data.truncated) return null;
  return parseOrbicientProjectFile(data.contents);
}

// Matches the destination read bound used when a draft changes project or machine.
const REFRESH_WAIT_MS = 5_000;

async function readProjectFileQuery(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  fileName: string,
  signal: AbortSignal | undefined,
): Promise<ProjectReadFileResult | null> {
  const query = getProjectFileQueryAtom(environmentId, workspaceRoot, fileName);
  // A refresh that fails, or stalls on a reconnecting host, keeps the last file read.
  const lastRead = Option.getOrNull(AsyncResult.value(appAtomRegistry.get(query)));
  const refreshWait = AbortSignal.timeout(REFRESH_WAIT_MS);
  const result = await executeAtomQuery(appAtomRegistry, query, {
    reportDefect: false,
    reportFailure: false,
    signal:
      lastRead === null ? signal : AbortSignal.any(signal ? [signal, refreshWait] : [refreshWait]),
  });
  return resolveProjectFileQueryData(
    environmentId,
    workspaceRoot,
    fileName,
    result._tag === "Success" ? result.value : lastRead,
  );
}

export async function readOrbicientProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<OrbicientProjectFile | null> {
  const primary = await readProjectFileQuery(
    environmentId,
    workspaceRoot,
    PROJECT_FILE_NAME,
    signal,
  );
  return toOrbicientProjectFile(
    readsLegacyProjectFile(primary)
      ? await readProjectFileQuery(environmentId, workspaceRoot, LEGACY_PROJECT_FILE_NAME, signal)
      : primary,
  );
}

function peekProjectFileQuery(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  fileName: string,
): ProjectReadFileResult | null | undefined {
  const result = appAtomRegistry.get(
    getProjectFileQueryAtom(environmentId, workspaceRoot, fileName),
  );
  return AsyncResult.isSuccess(result) && !result.waiting
    ? resolveProjectFileQueryData(environmentId, workspaceRoot, fileName, result.value)
    : undefined;
}

/** The project's settled file, or `undefined` while none has loaded or a refresh is in flight. */
export function peekOrbicientProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): OrbicientProjectFile | null | undefined {
  const primary = peekProjectFileQuery(environmentId, workspaceRoot, PROJECT_FILE_NAME);
  const data = readsLegacyProjectFile(primary)
    ? peekProjectFileQuery(environmentId, workspaceRoot, LEGACY_PROJECT_FILE_NAME)
    : primary;
  return data === undefined ? undefined : toOrbicientProjectFile(data);
}
