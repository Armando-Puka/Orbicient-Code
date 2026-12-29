import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type JournalLensSnapshot,
  JournalRoadmap,
  type JournalSelection,
} from "@t3tools/contracts/journalLens";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    JournalRoadmap.check(
      Schema.makeFilter((report) => {
        const checkpoints = new Set(report.checkpoints.map((c) => c.id));
        const pieces = report.checkpoints.flatMap((c) => c.pieces.map((p) => p.id));
        return (
          checkpoints.size === report.checkpoints.length && new Set(pieces).size === pieces.length
        );
      }),
    ),
  ),
);
const unavailable: JournalLensSnapshot = { state: "unreadable", skipped: 0, roadmaps: [] };
const missing: JournalLensSnapshot = { ...unavailable, state: "missing" };

function defaultRoadmap(roadmaps: readonly JournalRoadmap[]) {
  const ranks = { blocked: 0, review: 1, working: 2, todo: 3, unreported: 4, done: 5 };
  let best: JournalRoadmap | undefined;
  let priority = Infinity;
  for (const roadmap of roadmaps) {
    let rank = 6;
    if (!roadmap.archived) {
      for (const checkpoint of roadmap.checkpoints) {
        for (const piece of checkpoint.pieces) rank = Math.min(rank, ranks[piece.status]);
      }
    }
    if (
      !best ||
      rank < priority ||
      (rank === priority && Date.parse(roadmap.updatedAt) > Date.parse(best.updatedAt))
    ) {
      best = roadmap;
      priority = rank;
    }
  }
  return best;
}

type CachedReport = { stamp: string; roadmap: JournalRoadmap | null };

export class JournalLens extends Context.Service<
  JournalLens,
  {
    readonly watch: (
      projectId: ProjectId,
      focus?: JournalSelection | null,
    ) => Stream.Stream<JournalLensSnapshot>;
  }
>()("t3/project/JournalLens") {}

const make = Effect.gen(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const watch = (projectId: ProjectId, focus?: JournalSelection | null) =>
    Stream.suspend(() => {
      let cache = new Map<string, CachedReport>();
      let selected = focus;

      const scan = Effect.fn("JournalLens.scan")(
        function* (): Effect.fn.Return<JournalLensSnapshot> {
          const project = yield* projects.getShell(projectId).pipe(Effect.option);
          if (Option.isNone(project) || Option.isNone(project.value)) return unavailable;
          const link = path.join(project.value.value.workspaceRoot, ".journal");
          const root = yield* fs
            .realPath(link)
            .pipe(
              Effect.catch((error) =>
                Effect.succeed(error.reason._tag === "NotFound" ? missing : unavailable),
              ),
            );
          if (typeof root !== "string") return root;
          const next = new Map<string, CachedReport>();
          const roadmaps: JournalRoadmap[] = [];
          let skipped = 0;
          let bytesLeft = (focus === undefined ? 2 : 16) * 1024 * 1024;
          let filesLeft = focus === undefined ? 64 : 256;
          const seen = new Map<string, Set<string>>();

          // Only the project link can be a symlink. Missing feature and archive folders are normal.
          const entries = Effect.fnUntraced(function* (folder: string) {
            const info = yield* fs.lstat(folder).pipe(
              Effect.catch((error) => {
                if (error.reason._tag !== "NotFound") skipped++;
                return Effect.succeed(null);
              }),
            );
            if (!info) return [];
            if (info.type !== "Directory") {
              skipped++;
              return [];
            }
            return yield* fs.readDirectory(folder).pipe(
              Effect.catch(() => {
                skipped++;
                return Effect.succeed([]);
              }),
            );
          });

          for (const section of ["active", "archive"]) {
            const features = yield* entries(path.join(root, section));
            if (features.length > 256) skipped += features.length - 256;
            for (const feature of features.slice(0, 256).sort()) {
              if (feature.startsWith(".")) continue;
              const folder = path.join(root, section, feature);
              const info = yield* fs.lstat(folder).pipe(Effect.option);
              if (Option.isNone(info) || info.value.type !== "Directory") continue;
              const names = yield* entries(path.join(folder, "roadmaps"));
              for (const name of names
                .filter((n) => n.endsWith(".json") && !n.startsWith("."))
                .sort()) {
                const relativePath = path.join(section, feature, "roadmaps", name);
                const file = path.join(root, relativePath);
                if (filesLeft-- <= 0) {
                  skipped++;
                  continue;
                }
                const stat = yield* fs.lstat(file).pipe(Effect.option);
                if (
                  Option.isNone(stat) ||
                  stat.value.type !== "File" ||
                  Number(stat.value.size) > bytesLeft
                ) {
                  skipped++;
                  continue;
                }
                const { ino, mtime, size } = stat.value;
                bytesLeft -= Number(size);
                // Journal Lens writes by atomic replacement, sometimes with the same size and timestamp.
                const stamp = [
                  Option.getOrNull(ino),
                  Option.getOrNull(mtime)?.getTime(),
                  size,
                ].join("/");
                let report = cache.get(file);
                if (report?.stamp !== stamp) {
                  const read = yield* files
                    .readFile({ cwd: root, relativePath })
                    .pipe(Effect.option);
                  if (
                    Option.isNone(read) ||
                    read.value.truncated ||
                    read.value.readOnly ||
                    read.value.byteLength !== Number(size)
                  ) {
                    skipped++;
                    continue;
                  }
                  const parsed = decode(read.value.contents);
                  report = {
                    stamp,
                    roadmap: Option.isSome(parsed)
                      ? {
                          ...parsed.value,
                          archived: section === "archive" || parsed.value.archived === true,
                        }
                      : null,
                  };
                }
                next.set(file, report);
                if (!report.roadmap) {
                  skipped++;
                  continue;
                }
                const ids = seen.get(report.roadmap.feature) ?? new Set<string>();
                if (ids.has(report.roadmap.id)) {
                  skipped++;
                  continue;
                }
                ids.add(report.roadmap.id);
                seen.set(report.roadmap.feature, ids);
                roadmaps.push(report.roadmap);
              }
            }
          }
          cache = next;
          return { state: "ready", skipped, roadmaps };
        },
      );

      return Stream.fromEffectSchedule(scan(), Schedule.spaced("2 seconds")).pipe(
        Stream.changesWith(
          (a, b) =>
            a.state === b.state &&
            a.skipped === b.skipped &&
            a.roadmaps.length === b.roadmaps.length &&
            a.roadmaps.every((r, i) => r === b.roadmaps[i]),
        ),
        Stream.map((snapshot): JournalLensSnapshot => {
          if (focus === undefined || snapshot.state !== "ready") return snapshot;
          const { roadmaps } = snapshot;
          if (!selected) {
            const initial = defaultRoadmap(roadmaps);
            if (initial) selected = { feature: initial.feature, id: initial.id };
          }
          return {
            ...snapshot,
            choices: roadmaps.map(({ checkpoints: _, updatedAt: _time, ...choice }) => choice),
            roadmaps: roadmaps.filter(
              (r) => r.id === selected?.id && r.feature === selected.feature,
            ),
          };
        }),
        Stream.changesWith(
          (a, b) =>
            a.state === b.state &&
            a.skipped === b.skipped &&
            a.choices !== undefined &&
            b.choices !== undefined &&
            a.roadmaps[0] === b.roadmaps[0] &&
            a.choices.length === b.choices.length &&
            a.choices.every((choice, i) => {
              const other = b.choices?.[i];
              return (
                other &&
                choice.id === other.id &&
                choice.feature === other.feature &&
                choice.title === other.title &&
                choice.archived === other.archived &&
                choice.task === other.task
              );
            }),
        ),
      );
    });

  return JournalLens.of({ watch });
});

export const layer = Layer.effect(JournalLens, make);
