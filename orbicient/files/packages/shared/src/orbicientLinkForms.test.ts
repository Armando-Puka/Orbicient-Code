import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { describe, expect, it } from "vite-plus/test";

import {
  collectAssistantCitations,
  formatAssistantCitationHref,
  parseAssistantCitationHref,
} from "./assistantCitations.ts";
import {
  collectComposerContextReferences,
  composerContextProviderTextForDisplay,
  formatComposerContextHref,
  parseComposerContextHref,
  projectComposerContextForProvider,
  threadContextRecord,
} from "./composerContextReferences.ts";
import { isTemporaryWorktreeBranch } from "./git.ts";
import { CHAT_MARKDOWN_REHYPE_PLUGINS, CHAT_MARKDOWN_REMARK_PLUGINS } from "./markdownPipeline.ts";
import { promptLinkAppPath } from "./promptLinks.ts";

const citation: AssistantCitation = {
  version: 1,
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
  messageId: MessageId.make("message-1"),
  text: "A quote.",
  start: 0,
  end: 8,
  prefix: "",
  suffix: "",
};

// Saved messages and drafts from the first Orbicient fork carry its link spellings.
const asFirstFork = (text: string) =>
  text
    .replaceAll("t3-context://", "orbicient-context://")
    .replaceAll("t3-citation://", "orbicient-citation://")
    .replaceAll("t3_context", "orbicient_context");

const renderedLinks = (markdown: string) => {
  const processor = unified()
    .use(remarkParse)
    .use(CHAT_MARKDOWN_REMARK_PLUGINS)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(CHAT_MARKDOWN_REHYPE_PLUGINS);
  const hrefs: Array<unknown> = [];
  const visit = (node: { properties?: { href?: unknown }; children?: ReadonlyArray<unknown> }) => {
    if (node.properties?.href !== undefined) hrefs.push(node.properties.href);
    for (const child of node.children ?? []) visit(child as typeof node);
  };
  visit(processor.runSync(processor.parse(markdown)) as Parameters<typeof visit>[0]);
  return hrefs;
};

describe("links saved by the first Orbicient fork", () => {
  it("an old orbicient:// link still opens", () => {
    expect(promptLinkAppPath("orbicient://new?prompt=Fix%20it")).toBe("/new?prompt=Fix%20it");
  });

  it("orbicient/ worktree branches in the owner's repositories are still the app's", () => {
    expect(isTemporaryWorktreeBranch("orbicient/1a2b3c4d")).toBe(true);
    expect(isTemporaryWorktreeBranch("orbicient-1a2b3c4d")).toBe(true);
  });

  it("reads orbicient-context links in saved messages", () => {
    const href = "orbicient-context://v1/thread/abc";
    expect(parseComposerContextHref(href)).toEqual({ kind: "thread", contextId: "abc" });
    const text = `Look at [Fix the bug](${href}) first.`;
    expect(collectComposerContextReferences(text)).toHaveLength(1);
    expect(renderedLinks(text)).toEqual([href]);
  });

  it("reads orbicient-citation links in saved messages", () => {
    const href = asFirstFork(formatAssistantCitationHref(citation));
    expect(parseAssistantCitationHref(href)).toEqual(citation);
    const text = `About [Assistant quote](${href}), explain.`;
    expect(collectAssistantCitations(text).map((found) => found.citation)).toEqual([citation]);
    expect(renderedLinks(text)).toEqual([href]);
  });

  it("shows a question answer stored with the orbicient_context envelope", () => {
    const record = threadContextRecord(
      { environmentId: EnvironmentId.make("environment-1"), threadId: ThreadId.make("thread-1") },
      "Fix the bug",
    );
    const stored = projectComposerContextForProvider({
      text: `[Fix the bug](${formatComposerContextHref(record.kind, record.contextId)})`,
      records: [record],
    });
    expect(stored).toContain("<t3_context");
    const shown = composerContextProviderTextForDisplay(asFirstFork(stored));
    expect(shown).toBe(composerContextProviderTextForDisplay(stored));
    expect(shown).not.toContain("context");
  });
});
