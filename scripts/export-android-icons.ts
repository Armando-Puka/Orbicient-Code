#!/usr/bin/env node

// Android masks a 72dp safe area inside 108dp, so the galaxy and the mark are separate layers on a solid background instead of the framed Icon Composer exports.

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp from "sharp";

type IconVariant = "dev" | "nightly" | "prod";

const ICON_VARIANTS = ["dev", "nightly", "prod"] as const satisfies ReadonlyArray<IconVariant>;
const ADAPTIVE_CANVAS = 432;
const SPLASH_CANVAS = 1152;
// The galaxy layer spans 107% of the Icon Composer tile; the tile here is the 72dp of 108dp that Android shows.
const LAYER_FRACTION = 0.71;
const MARK_VIEWBOX = 128;
const SVG_DENSITY = 300;
const OUTPUT_DIRECTORY = "apps/mobile/assets";
const BACKGROUND_COLOR = "#06012B";

export class AndroidIconRenderError extends Schema.TaggedError<AndroidIconRenderError>()(
  "AndroidIconRenderError",
  { layer: Schema.String, cause: Schema.Defect() },
) {}

const layerPlacement = (size: number) => {
  const width = Math.round(size * LAYER_FRACTION);
  const offset = Math.floor((size - width) / 2);
  return { width, offset };
};

const renderGalaxy = Effect.fn("androidIcons.renderGalaxy")(function* (
  repositoryRoot: string,
  variant: IconVariant,
  size: number,
) {
  const path = yield* Path.Path;
  const source = path.join(
    repositoryRoot,
    "assets",
    variant,
    "app-icon.icon",
    "Assets",
    "galaxy.png",
  );
  const { width, offset } = layerPlacement(size);
  return yield* Effect.tryPromise({
    try: async () =>
      sharp({
        create: { width: size, height: size, channels: 4, background: "#00000000" },
      })
        .composite([
          {
            input: await sharp(source).resize(width, width).png().toBuffer(),
            left: offset,
            top: offset,
          },
        ])
        .png()
        .toBuffer(),
    catch: (cause) => new AndroidIconRenderError({ layer: `${variant}-galaxy`, cause }),
  });
});

const renderMark = Effect.fn("androidIcons.renderMark")(function* (
  repositoryRoot: string,
  size: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const mark = yield* fs.readFileString(path.join(repositoryRoot, "assets", "mark.svg"));
  const paths = mark.match(/<path[\s\S]*?\/>/g) ?? [];
  const { width, offset } = layerPlacement(size);
  const transform = `translate(${offset} ${offset}) scale(${(width / MARK_VIEWBOX).toFixed(4)})`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><g transform="${transform}">${paths.join("")}</g></svg>`;
  return yield* Effect.tryPromise({
    try: () =>
      sharp(Buffer.from(svg), { density: SVG_DENSITY }).resize(size, size).png().toBuffer(),
    catch: (cause) => new AndroidIconRenderError({ layer: "mark", cause }),
  });
});

const renderSplashIcon = Effect.fn("androidIcons.renderSplashIcon")(function* (
  repositoryRoot: string,
  variant: IconVariant,
) {
  const galaxy = yield* renderGalaxy(repositoryRoot, variant, SPLASH_CANVAS);
  return yield* Effect.tryPromise({
    try: () =>
      sharp({
        create: {
          width: SPLASH_CANVAS,
          height: SPLASH_CANVAS,
          channels: 4,
          background: BACKGROUND_COLOR,
        },
      })
        .composite([{ input: galaxy }])
        .png()
        .toBuffer(),
    catch: (cause) => new AndroidIconRenderError({ layer: `${variant}-splash`, cause }),
  });
});

const exportAndroidIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repositoryRoot = path.resolve(import.meta.dirname, "..");
  const outputs: Array<readonly [string, Buffer]> = [
    ["android-icon-mark.png", yield* renderMark(repositoryRoot, ADAPTIVE_CANVAS)],
  ];
  for (const variant of ICON_VARIANTS) {
    outputs.push(
      [
        `android-icon-foreground-${variant}.png`,
        yield* renderGalaxy(repositoryRoot, variant, ADAPTIVE_CANVAS),
      ],
      [`android-splash-icon-${variant}.png`, yield* renderSplashIcon(repositoryRoot, variant)],
    );
  }
  for (const [name, contents] of outputs) {
    yield* fs.writeFile(path.join(repositoryRoot, OUTPUT_DIRECTORY, name), contents);
    yield* Console.log(`wrote ${OUTPUT_DIRECTORY}/${name}`);
  }
});

if (import.meta.main) {
  exportAndroidIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
