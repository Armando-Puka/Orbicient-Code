import { expect, it } from "@effect/vitest";

import {
  IssueProjectRequiredError,
  IssueTargetIncompleteError,
  IssueThreadRequiredError,
} from "./tools.ts";

it("tells an agent outside an Orbicient thread which target to pass", () => {
  expect(new IssueTargetIncompleteError().message).toBe(
    "Pass either url, or key (with projectId when not running inside an Orbicient thread).",
  );
  expect(new IssueProjectRequiredError().message).toBe(
    "Pass projectId: this MCP client is not running inside an Orbicient thread.",
  );
  expect(new IssueThreadRequiredError().message).toBe(
    "Pass threadId: this MCP client is not running inside an Orbicient thread.",
  );
});
