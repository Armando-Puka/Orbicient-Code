import type { WrappedHistory } from "@t3tools/contracts/wrapped";
import { expect, it } from "vite-plus/test";

import { buildWrappedReport } from "./wrappedReport.ts";

const MINUTE = 60_000;
const NIGHT = Date.parse("2026-12-05T02:00:00.000Z");

it("ranks nobody against other people, however heavy the year", () => {
  const minutes = Array.from({ length: 200 }, (_, index) => index);
  const history: WrappedHistory = {
    threads: minutes.map((index) => `thread-${index}`),
    models: [{ name: "Opus 5.5", family: "claude" }],
    prompts: [
      { t: 0, at: Date.parse("2026-01-01T12:00:00.000Z"), f: "claude", m: 0 },
      ...minutes.map((t) => ({ t, at: NIGHT + t * MINUTE, f: "claude", m: 0, phone: 1 }) as const),
    ],
    settled: [],
    turns: minutes.map((t) => [t, NIGHT, NIGHT + 600 * MINUTE] as const),
    tasks: minutes.map((t) => ({ t, at: NIGHT + t * MINUTE, from: 0, to: 0 })),
    spend: {
      since: NIGHT,
      items: [{ t: 0, m: 0, d: "claude", usd: 100_000 }],
      byDay: [[0, Date.parse("2026-12-05T00:00:00.000Z"), 100_000]],
    },
  };

  const report = buildWrappedReport([history], "UTC");

  expect(report.spend?.recentUsd).toBe(100_000);
  expect(report.peakAgents).toBe(200);
  expect(report.rankings).toEqual([]);
  expect(report.spend).not.toHaveProperty("topPercent");
  expect(report).not.toHaveProperty("startedBeforePercent");
});
