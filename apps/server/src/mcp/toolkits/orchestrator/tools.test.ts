import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";

import { OrchestratorToolkit } from "./tools.ts";

// Oversized page sizes clamp on decode, so the schema has no `maximum`; Codex also drops
// bounds from its TypeScript view. The description is the only place a model sees a limit.
it("states orbicient_thread_read page size limits in the parameter descriptions", () => {
  const schema = Tool.getJsonSchema(OrchestratorToolkit.tools.orbicient_thread_read) as {
    readonly properties: Readonly<Record<string, { readonly description?: string }>>;
  };
  const limits = { limit: "100", runLimit: "50", maxCharsPerItem: "20000" };
  for (const [name, maximum] of Object.entries(limits)) {
    expect(schema.properties[name]?.description, name).toContain(maximum);
  }
});

it("refuses a orbicient_thread_update whose fields do not fit its action", () => {
  const decode = Schema.decodeUnknownExit(
    OrchestratorToolkit.tools.orbicient_thread_update.parametersSchema,
  );
  expect(Exit.isFailure(decode({ action: "rename" }))).toBe(true);
  expect(Exit.isFailure(decode({ action: "regenerate_title", title: "New" }))).toBe(true);
  expect(Exit.isSuccess(decode({ action: "rename", title: "New", environmentId: undefined }))).toBe(
    true,
  );
});

it("titles the thread tools as an Orbicient thread", () => {
  const titles = {
    orbicient_thread_read: "Read an Orbicient thread",
    orbicient_thread_send: "Send to an Orbicient thread",
    orbicient_thread_wait: "Wait for an Orbicient thread",
    orbicient_thread_interrupt: "Interrupt an Orbicient thread",
  } as const;
  for (const [name, title] of Object.entries(titles)) {
    const tool = OrchestratorToolkit.tools[name as keyof typeof titles];
    expect(Context.getUnsafe(tool.annotations, Tool.Title), name).toBe(title);
  }
});
