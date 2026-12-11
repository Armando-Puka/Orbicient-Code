import {
  LEGACY_PROJECT_FILE_NAME,
  PROJECT_FILE_NAME,
  type EnvironmentId,
  type OrbicientProjectFile,
  type OrbicientProjectFileScript,
} from "@orbicient/contracts";
import { parseOrbicientProjectFile } from "@orbicient/shared/orbicientProjectFile";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<OrbicientProjectFileScript> = [];

export interface OrbicientProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: OrbicientProjectFile | null;
  scripts: ReadonlyArray<OrbicientProjectFileScript>;
  refresh: () => void;
}

export function useOrbicientProjectFileState(
  environmentId: EnvironmentId,
  cwd: string | null,
): OrbicientProjectFileState {
  const primary = useProjectFileQuery(environmentId, cwd ?? "", PROJECT_FILE_NAME, cwd !== null);
  // t3.json is read only once orbicient.json came back absent (readsLegacyProjectFile).
  const legacy = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    LEGACY_PROJECT_FILE_NAME,
    cwd !== null && primary.isMissing,
  );
  const query = primary.isMissing ? legacy : primary;
  const contents = query.data && !query.data.truncated ? query.data.contents : null;
  const isPending = query.isPending;
  const refresh = () => {
    primary.refresh();
    legacy.refresh();
  };
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
      refresh,
    } as const;
  }
  const file = parseOrbicientProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS, refresh } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS, refresh } as const;
}
