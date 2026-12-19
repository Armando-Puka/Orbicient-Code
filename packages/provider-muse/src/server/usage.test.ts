import { totalTokens } from "@t3tools/provider-core/server/usage";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";

import { museUsageFormat } from "./usage.ts";

const entry = () => ({
  schema_version: 1,
  record_type: "event",
  payload_type: "runtime.session",
  payload_schema_version: 1,
  id: "envelope-1",
  recorded_at: 1_785_578_400_123_456,
  stream: { kind: "session", id: "session-1" },
  payload: {
    source_run_record_id: "inference-1",
    event: {
      kind: "model_completed",
      model: "muse-wonder-full-1.0",
      usage: {
        input_tokens: 100,
        cached_tokens: 60,
        cache_read_tokens: 60,
        cache_write_tokens: 10,
        output_tokens: 20,
        reasoning_tokens: 8,
      },
    },
  },
});
const parse = (value: unknown) => museUsageFormat.parseLine(JSON.stringify(value), undefined);

it("normalizes inclusive cache and reasoning counters without doubling the subsets", () => {
  const [record] = parse(entry());
  expect(record).toMatchObject({
    provider: "muse",
    timestampMs: Date.parse("2026-08-01T10:00:00.123Z"),
    sessionId: "session-1",
    model: "muse-wonder-full-1.0",
    reportedCostUsd: null,
    totals: {
      uncachedInputTokens: 30,
      cachedInputTokens: 60,
      cacheCreationTokens: 10,
      outputTokens: 20,
      reasoningTokens: 8,
    },
  });
  expect(totalTokens(record!.totals)).toBe(120);
  const value = entry();
  const { cache_read_tokens: _read, ...usage } = value.payload.event.usage;
  expect(
    parse({ ...value, payload: { ...value.payload, event: { ...value.payload.event, usage } } }),
  ).toEqual([record]);
});

it("keeps individual inference identity across copied parent/child envelopes", () => {
  const original = entry();
  const [first] = parse(original);
  const [copy] = parse({ ...original, id: "copy", stream: { kind: "session", id: "child" } });
  expect(copy?.dedupeKey).toBe(first?.dedupeKey);
  const next = entry();
  next.payload.source_run_record_id = "inference-2";
  expect(parse(next)[0]?.dedupeKey).not.toBe(first?.dedupeKey);
  const { source_run_record_id: _source, ...payload } = original.payload;
  const fallback = parse({ ...original, payload });
  expect(fallback[0]?.dedupeKey).toBe(JSON.stringify(["muse", original.id]));
});
