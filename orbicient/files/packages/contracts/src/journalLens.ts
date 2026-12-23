import * as Schema from "effect/Schema";
import { NonNegativeInt } from "./baseSchemas.ts";

const reportTime = Schema.String.check(
  Schema.makeFilter((value) => Number.isFinite(Date.parse(value))),
);
const piece = Schema.Struct({
  id: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  status: Schema.Literals(["unreported", "todo", "working", "review", "blocked", "done"]),
  updatedAt: Schema.optionalKey(reportTime),
  actor: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
});

export const JournalRoadmap = Schema.Struct({
  id: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  feature: Schema.NonEmptyString,
  task: Schema.optionalKey(Schema.String),
  archived: Schema.optionalKey(Schema.Boolean),
  updatedAt: reportTime,
  checkpoints: Schema.NonEmptyArray(
    Schema.Struct({
      id: Schema.NonEmptyString,
      title: Schema.NonEmptyString,
      pieces: Schema.NonEmptyArray(piece),
    }),
  ),
});
export type JournalRoadmap = typeof JournalRoadmap.Type;

export const JournalSelection = Schema.Struct({
  feature: Schema.NonEmptyString,
  id: Schema.NonEmptyString,
});
export type JournalSelection = typeof JournalSelection.Type;

const JournalChoice = Schema.Struct({
  ...JournalSelection.fields,
  title: Schema.NonEmptyString,
  archived: Schema.optionalKey(Schema.Boolean),
  task: Schema.optionalKey(Schema.String),
});
export type JournalChoice = typeof JournalChoice.Type;

export const JournalLensSnapshot = Schema.Struct({
  state: Schema.Literals(["missing", "unreadable", "ready"]),
  skipped: NonNegativeInt,
  roadmaps: Schema.Array(JournalRoadmap),
  choices: Schema.optionalKey(Schema.Array(JournalChoice)),
});
export type JournalLensSnapshot = typeof JournalLensSnapshot.Type;
