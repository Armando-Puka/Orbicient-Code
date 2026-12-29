// oxlint-disable t3code/no-mock-soup-in-tests -- the ChatView fake environment swaps the connection driver by module mock, as every ChatView browser test on the legacy allowlist does.
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { readAloudController } from "~/speech/readAloud";
import {
  ENVIRONMENT_ID,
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

vi.mock(import("~/speech/readAloud"), async () => {
  const { createReadAloudController } = await import("@t3tools/client-runtime/read-aloud");
  return {
    warmReadAloud: () => {},
    readAloudController: createReadAloudController(async () => {
      const finished = Promise.withResolvers<void>();
      return {
        play: async () => {},
        pause: () => {},
        stop: () => finished.resolve(),
        finished: finished.promise,
        words: () => () => {},
      };
    }),
  };
});

it("shows Along's reader and none of T3's read-aloud entry points, whatever T3's provider says", async () => {
  const thread = threadWithHistory("reader", 1);
  using _environment = installFakeEnvironment([thread]);
  const readAloud = { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system" as const };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    readAloud,
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: ["/" + ENVIRONMENT_ID + "/" + thread.id] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const reply = page.getByText("Answer 0 for reader.");
  await expect.element(reply).toBeVisible();
  // Reading resolves only when it ends, so the test starts it and moves on.
  const reading = readAloudController.start("elsewhere:reply", "Another reply.", readAloud);
  await vi.waitFor(() => expect(readAloudController.getSnapshot().status).toBe("playing"));

  await expect.element(page.getByRole("button", { name: "Along", exact: true })).toBeVisible();
  await expect.element(page.getByRole("toolbar", { name: "Read aloud" })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: /^(Read aloud|Stop reading|Resume reading)$/ }))
    .not.toBeInTheDocument();

  await userEvent.tripleClick(reply);
  await expect.element(page.getByRole("button", { name: "Read selection" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Read from here" }))
    .not.toBeInTheDocument();
  readAloudController.stop();
  await reading;
});
