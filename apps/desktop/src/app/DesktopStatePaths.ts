import { DEFAULT_BASE_DIR_NAME } from "@orbicient/shared/dataFolder";
import * as Option from "effect/Option";

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(orbicientHome: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(orbicientHome)) {
    return Option.none();
  }
  const trimmed = orbicientHome.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly orbicientHome: Option.Option<string>;
}): string {
  return Option.getOrElse(normalizeConfiguredBaseDir(input.orbicientHome), () =>
    input.joinPath(input.homeDirectory, DEFAULT_BASE_DIR_NAME),
  );
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly orbicientHome: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment && Option.isNone(normalizeConfiguredBaseDir(input.orbicientHome));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
