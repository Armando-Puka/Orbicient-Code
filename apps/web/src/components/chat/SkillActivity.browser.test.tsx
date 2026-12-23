import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { threadWithHistory } from "../../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../../test/render";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import { SkillActivity, type SkillActivityProps } from "./SkillActivity";
import { SkillPicker } from "./SkillPicker";
import { skillScope } from "./skillHistory";
import { commandSkills } from "./skillLibrary";

function fixture() {
  const { base, runId, historyRunId } = makeStreamingTimelineFixture();
  const thread = threadWithHistory("activity", 1);
  const run = { ...thread.runs[0]!, id: runId, status: "running" as const, completedAt: null };
  const items = thread.items.map((item) =>
    item.type === "user_message" ? { ...item, runId, text: "$review private prompt" } : item,
  );
  const props: SkillActivityProps = {
    scope: skillScope("env", "project", "codex"),
    run,
    items,
    commands: false,
    skills: [{ name: "review", path: "/private/review/SKILL.md", enabled: true }],
  };
  const call = {
    ...base("skill", runId, 3),
    type: "dynamic_tool" as const,
    toolName: "Skill",
    input: { skill: "review", args: "sensitive details" },
  };
  return { props, call, other: { ...call, runId: historyRunId, input: { skill: "unrelated" } } };
}

it("distinguishes requests, real calls, errors, completed calls and historical turns", async () => {
  const { props, call, other } = fixture();
  const request = <SkillActivity {...props} items={[...props.items, other]} />;
  await using screen = await render(request);
  expect(screen.container.textContent).toBe("reviewRequested");
  const step = (status: "failed" | "running" | "completed") => (
    <SkillActivity {...props} items={[...props.items, { ...call, status }]} />
  );
  using reads = vi.spyOn(Storage.prototype, "getItem");
  const historyReads = () =>
    reads.mock.calls.filter(([key]) => key === "orbicient:skill-history:" + props.scope).length;
  await screen.rerender(step("running"));
  expect(screen.container.textContent).toBe("reviewRunning");
  const initialReads = historyReads();
  await screen.rerender(step("failed"));
  expect(screen.container.textContent).toBe("reviewFailed");
  await screen.rerender(step("completed"));
  expect(screen.container.textContent).toBe("reviewSkill call completed");
  expect(historyReads()).toBe(initialReads);
  expect(
    JSON.parse(localStorage.getItem("orbicient:skill-history:" + props.scope) ?? "null"),
  ).toEqual([{ runId: props.run.id, requested: ["review"], invoked: ["review"] }]);
  using _timers = fakeTimers();
  await screen.rerender(
    <SkillActivity
      {...props}
      items={[...props.items, call]}
      run={{ ...props.run, status: "completed" }}
    />,
  );
  await act(() => vi.advanceTimersByTime(5000));
  expect(screen.container.textContent).toBe("");
  await screen.rerender(
    <SkillActivity key="restored" {...props} run={{ ...props.run, status: "completed" }} />,
  );
  expect(screen.container.textContent).toBe("");
});

it("records by default, clears history and remembers an opt-out after reopening", async () => {
  const { props, call } = fixture();
  const key = "orbicient:skill-history:" + props.scope;
  localStorage.removeItem(key);
  const picker = (
    <SkillPicker
      scope={props.scope}
      skills={props.skills}
      commands={false}
      prompt=""
      scanning={false}
      onRefresh={() => {}}
      onAdd={() => true}
    />
  );
  await using screen = await render(<div>{picker}</div>);
  await page.getByRole("button", { name: "Skills" }).click();
  await page.getByRole("button", { name: "Local skill history" }).click();
  const toggle = page.getByRole("switch");
  await expect.element(toggle).toBeChecked();
  await screen.rerender(
    <div>
      {picker}
      <SkillActivity {...props} items={[...props.items, call]} />
    </div>,
  );
  expect(JSON.parse(localStorage.getItem(key) ?? "null")).toEqual([
    { runId: props.run.id, requested: ["review"], invoked: ["review"] },
  ]);
  await page.getByRole("button", { name: "Clear history" }).click();
  expect(localStorage.getItem(key)).toBe("[]");
  await expect.element(toggle).toBeChecked();
  await toggle.click();
  expect(localStorage.getItem(key)).toBe("false");
  await screen.rerender(<SkillActivity {...props} />);
  await screen.rerender(picker);
  await page.getByRole("button", { name: "Skills" }).click();
  await page.getByRole("button", { name: "Local skill history" }).click();
  await expect.element(toggle).not.toBeChecked();
  await toggle.click();
  expect(localStorage.getItem(key)).toBe("[]");
});

it("treats only a reported read of the exact skill path as an instruction read", async () => {
  const { props, call } = fixture();
  const view = (input: string) => (
    <SkillActivity
      {...props}
      items={[...props.items, { ...call, type: "command_execution", input }]}
    />
  );
  await using screen = await render(view("echo cat /private/review/SKILL.md"));
  expect(screen.container.textContent).toBe("reviewRequested");
  await screen.rerender(view("cat /private/review/SKILL.md"));
  expect(screen.container.textContent).toBe("reviewInstructions read");
});

it("keeps Claude to one native command and protects an existing command", async () => {
  const add = vi.fn(() => true);
  const picker = (prompt: string) => (
    <SkillPicker
      commands
      scope="claude"
      skills={commandSkills([{ name: "audit" }, { name: "review" }])}
      prompt={prompt}
      scanning={false}
      onRefresh={() => {}}
      onAdd={add}
    />
  );
  await using screen = await render(picker("this diff"));
  const open = page.getByRole("button", { name: "Skills", exact: true });
  await open.click();
  await page.getByRole("checkbox", { name: "/audit" }).click();
  await page.getByRole("checkbox", { name: "/review" }).click();
  await page.getByRole("button", { name: "Add to draft" }).click();
  expect(add).toHaveBeenCalledWith(["review"], "this diff");
  await screen.rerender(picker("/compact"));
  await open.click();
  await expect.element(page.getByRole("checkbox", { name: "/review" })).toBeDisabled();
});
