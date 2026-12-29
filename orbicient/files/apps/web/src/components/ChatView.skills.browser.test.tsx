// oxlint-disable t3code/no-mock-soup-in-tests -- the ChatView fake environment swaps the connection driver by module mock, as every ChatView browser test on the legacy allowlist does.
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it("checks a combination before inserting mentions, preserves the draft and never submits on Enter in search", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("dashboard", 1);
  const skills = [
    {
      name: "frontend-design",
      displayName: "Frontend design",
      description: "Build a responsive layout with a clear visual hierarchy.",
    },
    {
      name: "ui-polish",
      displayName: "UI polish",
      description: "Refine spacing, typography and color.",
    },
    {
      name: "review",
      displayName: "Code review",
      description: "Check a change for bugs and regressions.",
    },
    { name: "blocked", userInvocable: false },
    { name: "turned-off" },
    ...Array.from({ length: 50 }, (_, i) => ({
      name: "example-" + i,
      description: "Example skill for testing a longer catalog.",
    })),
  ].map((skill) => ({ ...skill, path: "/repo/" + skill.name + "/SKILL.md", enabled: true }));
  const claude = threadWithHistory("claude-review", 1, {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus-4-6",
  });
  const userItem = claude.items.find((item) => item.type === "user_message")!;
  const active = {
    ...claude,
    runs: claude.runs.map((run) => ({ ...run, status: "running" as const, completedAt: null })),
    items: [
      userItem,
      {
        ...userItem,
        id: TurnItemId.make("review-in-progress"),
        ordinal: 3,
        type: "dynamic_tool" as const,
        status: "running" as const,
        completedAt: null,
        toolName: "Skill",
        input: { skill: "review" },
      },
    ],
  };
  using _environment = installFakeEnvironment([thread, active], {
    settings: { disabledSkills: ["TURNED-OFF"] },
    providers: [
      { ...CODEX_PROVIDER, skills },
      {
        ...CLAUDE_PROVIDER,
        slashCommands: [
          { name: "review", description: "Check this change for regressions." },
          { name: "test-app" },
        ],
      },
    ],
    acceptCommands: true,
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const draft = () => useComposerDraftStore.getState().getComposerDraft(ref)?.prompt;
  const prompt = "Design a dashboard";
  useComposerDraftStore.getState().setPrompt(ref, prompt);
  const router = getRouter(
    createMemoryHistory({ initialEntries: ["/" + ENVIRONMENT_ID + "/" + thread.id] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const open = page.getByRole("button", { name: "Skills", exact: true });
  const checkbox = (name: string) => page.getByRole("checkbox", { name, exact: true });
  await open.click();
  await expect.element(checkbox("blocked")).not.toBeInTheDocument();
  await expect.element(checkbox("turned-off")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Pin Code review" }).click();
  await checkbox("Frontend design").click();
  const search = page.getByRole("searchbox", { name: "Search skills" });
  await search.fill("polish");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByRole("alert").filter({ hasText: "Design rules may conflict" }))
    .toBeVisible();
  expect(draft()).toBe(prompt);
  await search.fill("");
  await vi.waitFor(() => {
    const popup = page.getByRole("dialog", { name: "Skills" }).element().getBoundingClientRect();
    const trigger = open.element().getBoundingClientRect();
    expect(popup.bottom).toBeLessThanOrEqual(trigger.top + 1);
    expect(Math.abs(popup.right - trigger.right)).toBeLessThan(8);
  });
  await page.getByRole("button", { name: "Add anyway" }).click();
  await vi.waitFor(() => expect(draft()).toBe(prompt + " $frontend-design $ui-polish "));
  expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);
  await expect.element(search).not.toBeInTheDocument();
  await page.viewport(390, 844);
  await open.click();
  await expect.element(page.getByRole("button", { name: "Unpin Code review" })).toBeVisible();
  await expect.element(checkbox("UI polish")).toBeDisabled();
  await search.fill("example-49");
  await expect.element(checkbox("example-49")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
  await page.viewport(1280, 800);
  const claudeRef = scopeThreadRef(ENVIRONMENT_ID, claude.id);
  useComposerDraftStore.getState().setPrompt(claudeRef, "this change");
  await act(() => router.navigate({ to: "/" + ENVIRONMENT_ID + "/" + claude.id }));
  await expect
    .element(page.getByRole("status", { name: "Skills" }))
    .toHaveTextContent("reviewRunning");
  await open.click();
  await checkbox("/review").click();
  await page.getByRole("button", { name: "Add to draft" }).click();
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getComposerDraft(claudeRef)?.prompt).toBe(
      "/review this change",
    ),
  );
});
