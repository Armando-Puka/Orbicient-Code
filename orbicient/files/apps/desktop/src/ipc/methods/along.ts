import { AlongAudio, AlongRequest } from "@t3tools/contracts/along";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as ScopedRef from "effect/ScopedRef";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ALONG_SPEAK_CHANNEL } from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const decodeReady = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ ready: Schema.Literal(true) })),
);
const decodePiece = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      index: Schema.Number,
      words: Schema.optional(AlongAudio.fields.words),
      skipped: Schema.optional(Schema.Boolean),
    }),
  ),
);
const model = "kokoro-v1.0.int8.onnx";
const timed = "kokoro-v1.0.int8.timed.onnx";
const decodeRecord = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      [model]: Schema.Struct({ source_bytes: Schema.Number, timed: Schema.Literal(timed) }),
    }),
  ),
);

const timedModel = Effect.fn("desktop.along.timedModel")(
  function* (root: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const record = yield* fs
      .readFileString(path.join(root, "timed/timed-models.json"))
      .pipe(Effect.flatMap(decodeRecord));
    const installed = yield* fs.stat(path.join(root, "models", model));
    const file = path.join(root, "timed", timed);
    if (Number(installed.size) === record[model].source_bytes && (yield* fs.exists(file)))
      return file;
  },
  Effect.orElseSucceed(() => undefined),
);

// Only Along's installed offline runtime and models are shared. The worker receives a fresh
// home, no inherited credentials, and the text over stdin. No history or settings are opened.
const startWorker = Effect.fn("desktop.along.start")(function* (
  home: string,
  voice: AlongRequest["voice"],
  timingFile?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const root = path.join(home, "Library/Application Support/Along");
  const script = "Along.app/Contents/Resources/voice_worker.py";
  const userCopy = path.join(home, "Applications", script);
  const worker = (yield* fs.exists(userCopy)) ? userCopy : path.join("/Applications", script);
  const output = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-along-" });
  const input = yield* Queue.bounded<Uint8Array>(2);
  const child = yield* spawner.spawn(
    ChildProcess.make(path.join(root, "runtime/venv/bin/python"), ["-I", "-B", "-u", worker], {
      cwd: output,
      env: { HOME: output, TMPDIR: output, PATH: "/usr/bin:/bin" },
      extendEnv: false,
      stdin: Stream.fromQueue(input),
      stderr: "ignore",
    }),
  );
  const pull = yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.rechunk(1),
    Stream.toPull,
  );
  const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
  const send = Effect.fnUntraced(function* (packet: object) {
    const line = yield* encode(packet);
    yield* Queue.offer(input, new TextEncoder().encode(line + "\n"));
    return (yield* pull)[0];
  });
  yield* send({
    voice,
    models: path.join(root, "models"),
    output,
    timedModel: timingFile,
  }).pipe(Effect.flatMap(decodeReady));
  let index = 0;
  const read = Effect.fn("desktop.along.render")(function* (text: string) {
    const reply = yield* send({ index: ++index, text }).pipe(Effect.flatMap(decodePiece));
    if (reply.index !== index) return null;
    if (reply.skipped) return { audio: new Uint8Array(), words: [] };
    // Never open a path received over IPC or from the helper.
    const file = path.join(output, String(index) + ".wav");
    return yield* Effect.gen(function* () {
      if ((yield* fs.stat(file)).size > 8388608n) return null;
      return { audio: yield* fs.readFile(file), words: reply.words ?? [] };
    }).pipe(Effect.ensuring(fs.remove(file).pipe(Effect.ignore)));
  });
  return { voice, read };
});

export const makeAlongReader = Effect.fn("desktop.along.make")(function* (home: string) {
  const lock = yield* Semaphore.make(1);
  const worker = yield* ScopedRef.make<Effect.Success<ReturnType<typeof startWorker>> | null>(
    () => null,
  );
  const reset = ScopedRef.set(worker, Effect.succeed(null));
  const idle = yield* Queue.unbounded<number>();
  let generation = 0;
  yield* Stream.fromQueue(idle).pipe(
    Stream.debounce("30 seconds"),
    Stream.runForEach((id) =>
      lock.withPermits(1)(Effect.suspend(() => (id === generation ? reset : Effect.void))),
    ),
    Effect.forkScoped,
  );
  return Effect.fn("desktop.along.read")(
    function* ({ text, voice }: AlongRequest) {
      generation++;
      if ((yield* ScopedRef.get(worker))?.voice !== voice) {
        const path = yield* Path.Path;
        const timingFile = yield* timedModel(path.join(home, "Library/Application Support/Along"));
        const start = (file?: string) =>
          startWorker(home, voice, file).pipe(Effect.timeout("25 seconds"));
        // Along can update the optional timed model independently of the original.
        yield* ScopedRef.set(
          worker,
          timingFile ? start(timingFile).pipe(Effect.catch(() => start())) : start(),
        );
      }
      const current = yield* ScopedRef.get(worker);
      if (!current) return null;
      const audio = yield* current.read(text).pipe(Effect.timeout("30 seconds"));
      yield* Queue.offer(idle, generation);
      return audio;
    },
    Effect.onError(() => reset),
    Effect.orElseSucceed(() => null),
    lock.withPermits(1),
  );
});

export const installAlong = Effect.fn("desktop.ipc.installAlong")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const platform = yield* HostProcess.Platform;
  const speak = yield* makeAlongReader(yield* HostProcess.HomeDirectory);
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: ALONG_SPEAK_CHANNEL,
      payload: AlongRequest,
      result: Schema.NullOr(AlongAudio),
      handler: (input) => (platform === "darwin" ? speak(input) : Effect.succeed(null)),
    }),
  );
});
