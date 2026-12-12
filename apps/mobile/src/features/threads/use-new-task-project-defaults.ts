import { resolveFilesystemReadAccess } from "@orbicient/client-runtime/state/filesystem";
import { isScratchProject } from "@orbicient/client-runtime/state/projects";
import type { EnvironmentProject } from "@orbicient/client-runtime/state/shell";
import type { ProjectReadFileResult } from "@orbicient/contracts";
import {
  DEFAULT_SERVER_SETTINGS,
  LEGACY_PROJECT_FILE_NAME,
  PROJECT_FILE_NAME,
} from "@orbicient/contracts";
import { resolveNewThreadEnvMode, resolveProjectSettings } from "@orbicient/shared/projectSettings";
import {
  parseOrbicientProjectFile,
  readsLegacyProjectFile,
} from "@orbicient/shared/orbicientProjectFile";

import { m } from "../../i18n/messages";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useProjectHasThreads } from "../../state/project-has-threads";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";

/**
 * A project's new-task defaults: server settings merged with its project file. The
 * new-task flow and the home pending-drafts list both read the default
 * workspace mode here, so a draft that never picked one shows what it sends.
 * Every read is a shared per-environment or per-project atom.
 */
export function useNewTaskProjectDefaults(project: EnvironmentProject | null) {
  const serverConfig = useEnvironmentServerConfig(project?.environmentId ?? null);
  const isScratch =
    project !== null && isScratchProject(project, serverConfig?.scratchWorkspaceRoot);
  const hasWorkspace = project !== null && project.workspaceRoot !== "";
  const fileAccessSession = useEnvironmentQuery(
    hasWorkspace ? environmentSession.sessionStateAtom(project.environmentId) : null,
  );
  const fileEnvironment = useEnvironmentPresentation(project?.environmentId ?? null);
  const fileAccess = resolveFilesystemReadAccess(
    {
      isCatalogReady: fileEnvironment.isReady,
      connection: fileEnvironment.presentation?.connection ?? null,
      session: fileAccessSession.data,
      sessionError: fileAccessSession.error,
    },
    m,
  );
  const fileAccessPending = hasWorkspace && fileAccess.isPending;
  const readProjectFile = (relativePath: string) =>
    fileAccess.canReadFiles && hasWorkspace
      ? projectEnvironment.readFile({
          environmentId: project.environmentId,
          input: { cwd: project.workspaceRoot, relativePath, allowMissing: true },
        })
      : null;
  const primaryQuery = useEnvironmentQuery(readProjectFile(PROJECT_FILE_NAME));
  const readsLegacy = readsLegacyProjectFile(primaryQuery.data as ProjectReadFileResult | null);
  const legacyQuery = useEnvironmentQuery(
    readsLegacy ? readProjectFile(LEGACY_PROJECT_FILE_NAME) : null,
  );
  const orbicientProjectFileQuery = readsLegacy ? legacyQuery : primaryQuery;
  const orbicientProjectFileData = orbicientProjectFileQuery.data as ProjectReadFileResult | null;
  const orbicientProjectFile =
    orbicientProjectFileData === null ||
    orbicientProjectFileData.exists === false ||
    orbicientProjectFileData.truncated
      ? null
      : parseOrbicientProjectFile(orbicientProjectFileData.contents);
  const projectSettings = resolveProjectSettings(
    serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
    project?.id ?? null,
    project,
    orbicientProjectFile,
  );
  const projectHasThreads = useProjectHasThreads(project);
  const defaultWorkspaceMode = isScratch
    ? "local"
    : resolveNewThreadEnvMode({
        projectSettings,
        workspaceRoot: project?.workspaceRoot ?? null,
        newProjectsRoot: serverConfig?.newProjectsRoot,
        projectHasThreads,
      });
  // While the project file loads, the environment default is provisional; the file may replace it.
  const defaultWorkspaceModeSettled =
    projectSettings.sources.defaultThreadEnvMode !== "environment" ||
    (!orbicientProjectFileQuery.isPending && !fileAccessPending);
  return {
    serverConfig,
    isScratch,
    projectSettings,
    defaultWorkspaceMode,
    defaultWorkspaceModeSettled,
  };
}
