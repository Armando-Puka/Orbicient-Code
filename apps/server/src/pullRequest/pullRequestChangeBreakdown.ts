import type { PullRequestChangeBreakdown } from "@orbicient/contracts";
import { summarizeChangedFiles } from "@orbicient/shared/changedFileKind";
import type { ProviderFileStats } from "@orbicient/source-control-core/server/PullRequestProvider";

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}
