import { createMemoryHistory } from "@tanstack/react-router";
import { ProviderInstanceId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  dispatchedCommands,
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

async function openBootstrapThread(
  codex: Record<string, unknown>,
  thread = { ...threadWithHistory("thread-bootstrap", 0), title: "New thread" },
) {
  const environment = installFakeEnvironment([thread], {
    providers: [codex, CLAUDE_PROVIDER],
    acceptCommands: true,
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  return {
    [Symbol.asyncDispose]: async () => {
      await app[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

// `orbicient` in a folder makes one empty thread there on Codex, whether or not Codex is installed.
it("the empty thread the server made on Codex uses the agent that is set up", async () => {
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    message: "Codex CLI (`codex`) is not installed or not on PATH.",
    setup: { canAuthenticate: true, canInstall: true },
  });

  await expect.element(page.getByRole("button", { name: /Opus 4\.6/ })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "GPT-5.4", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText(/Codex is not set up/)).not.toBeInTheDocument();

  // The first message goes to the agent the composer shows.
  const editor = page.getByTestId("composer-editor");
  // The send needs the project, which arrives with the shell snapshot.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("hello{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        modelSelection: expect.objectContaining({ instanceId: CLAUDE_PROVIDER.instanceId }),
      }),
    ),
  );
});

it("keeps Codex while it is still being checked", async () => {
  // The first status before a check reads as not installed, but is not known yet.
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
  });

  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
});

const reasoningProvider = {
  ...CODEX_PROVIDER,
  models: CODEX_PROVIDER.models.map((model) => ({
    ...model,
    supportsEffortUpdates: true as const,
    capabilities: {
      optionDescriptors: [
        {
          type: "select",
          id: "reasoningEffort",
          label: "Reasoning",
          currentValue: "xhigh",
          options: ["low", "medium", "high", "xhigh"].map((id) => ({ id, label: id })),
        },
      ],
    },
  })),
};

it("auto reasoning sends the opening choice together with the original selection and prompt", async () => {
  await import("~/index.css");
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await using _app = await openBootstrapThread(reasoningProvider);
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Shadow Mode", exact: true }).first().click();
  const toggle = page.getByRole("switch", { name: "Auto reasoning" });
  await expect.element(toggle).not.toBeChecked();
  await toggle.click();
  await expect.element(toggle).toBeChecked();
  await page.getByRole("combobox", { name: "Quick model" }).click();
  await page.getByRole("option", { name: "GPT-5.5" }).click();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("What is a cache hit?{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        text: "What is a cache hit?",
        modelSelection: expect.objectContaining({
          model: "gpt-5.4",
          instanceId: CODEX_PROVIDER.instanceId,
        }),
        turnEffort: { id: "reasoningEffort", value: "low", model: "gpt-5.5" },
      }),
    ),
  );
  expect(
    dispatchedCommands().filter((command) => command.type === "thread.model-selection.set"),
  ).toHaveLength(0);
});

it("returns from the quick model to the original model for complex work after reopening", async () => {
  await import("~/index.css");
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("quick-then-work", 1, {
    instanceId: ProviderInstanceId.make(CODEX_PROVIDER.instanceId),
    model: "gpt-5.5",
    options: [{ id: "reasoningEffort", value: "low" }],
  });
  await using _app = await openBootstrapThread(reasoningProvider, {
    ...thread,
    runs: [
      {
        ...thread.runs[0]!,
        autoEffort: { id: "reasoningEffort", manual: "xhigh", manualModel: "gpt-5.4" },
      },
    ],
  });
  await expect.element(page.getByRole("button", { name: /Auto · Low/ }).first()).toBeVisible();
  await page.getByRole("button", { name: "Shadow Mode", exact: true }).first().click();
  const toggle = page.getByRole("switch", { name: "Auto reasoning" });
  await expect.element(toggle).toBeVisible();
  if (toggle.element().getAttribute("aria-checked") !== "true") await toggle.click();
  await expect.element(toggle).toBeChecked();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("Now implement a complex feature{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        modelSelection: expect.objectContaining({ model: "gpt-5.5" }),
        turnEffort: { id: "reasoningEffort", value: "xhigh", model: "gpt-5.4", upgrade: true },
      }),
    ),
  );
});

it("resuming after low cache reuse lets a quick question use Low while the chat stays at Extra high", async () => {
  await import("~/index.css");
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const selection = {
    instanceId: ProviderInstanceId.make(CODEX_PROVIDER.instanceId),
    model: "gpt-5.4",
    options: [{ id: "reasoningEffort", value: "xhigh" }],
  };
  const thread = threadWithHistory("temporary-effort", 2, selection);
  const key = "orbicient:shadow:v1:" + JSON.stringify([ENVIRONMENT_ID, PROJECT_ID]);
  const prior = localStorage.getItem(key);
  using _history = {
    [Symbol.dispose]() {
      if (prior === null) localStorage.removeItem(key);
      else localStorage.setItem(key, prior);
    },
  };
  localStorage.setItem(
    key,
    JSON.stringify(
      [thread.runs[1]!.id, "earlier-miss"].map((run) => ({
        run,
        thread: run === "earlier-miss" ? "earlier-thread" : thread.id,
        ordinal: 2,
        at: Date.parse("2026-03-17T20:12:00Z"),
        applied: "low",
        singleTurn: true,
        usage: { input: 44000, cached: 31512, output: 812, reasoning: 131 },
        instance: selection.instanceId,
        model: selection.model,
        selected: "xhigh",
        suggested: "low",
        reason: "lookup",
        state: "completed",
        cache: { input: 12000, cached: 512, outcome: "low" },
      })),
    ),
  );
  await using _app = await openBootstrapThread(reasoningProvider, {
    ...thread,
    runs: [
      thread.runs[0]!,
      {
        ...thread.runs[1]!,
        modelSelection: { ...selection, options: [{ id: "reasoningEffort", value: "low" }] },
        autoEffort: { id: "reasoningEffort", manual: "xhigh", singleTurn: true },
      },
    ],
  });
  await page
    .getByRole("button", { name: /Auto · Low/ })
    .first()
    .click();
  await expect.element(page.getByText(/Lower effort for this answer only/)).toBeVisible();
  await expect.element(page.getByText("First request")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await page.getByRole("button", { name: "Shadow Mode", exact: true }).first().click();
  const toggle = page.getByRole("switch", { name: "Auto reasoning" });
  await expect.element(toggle).toBeVisible();
  if (toggle.element().getAttribute("aria-checked") !== "true") await toggle.click();
  await expect.element(page.getByText(/Automatic reductions are paused/)).toBeVisible();
  await page.getByRole("button", { name: "Resume automatic reductions" }).click();
  await expect.element(page.getByText(/Auto can lower effort/)).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("What is a cache hit?{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        modelSelection: expect.objectContaining({
          model: "gpt-5.4",
          options: expect.arrayContaining([{ id: "reasoningEffort", value: "xhigh" }]),
        }),
        turnEffort: { id: "reasoningEffort", value: "low", singleTurn: true },
      }),
    ),
  );
});
