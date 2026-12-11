// @effect-diagnostics nodeBuiltinImport:off - expectations mirror the host path joins the script under test performs.
import * as NodeFS from "node:fs";

import { assert, it } from "@effect/vitest";
import { PNG } from "pngjs";

import { SHOWCASE_PENDING_TASK_DEFINITIONS } from "../apps/mobile/src/features/showcase/showcasePendingTasks.ts";
import type { ShowcaseStoreAssetSpec } from "./mobile-showcase.config.ts";
import { SHOWCASE_PROJECTS } from "./mobile-showcase-environment.ts";
import {
  encodeAndroidPairingUrls,
  normalizeStorePng,
  parsePairingCredentialOutput,
  readPngMetadata,
  validateStoreAsset,
} from "./mobile-showcase.ts";

function rgbaPng(width: number, height: number): Buffer {
  const png = new PNG({ width, height });
  png.data.fill(255);
  return PNG.sync.write(png);
}

it("queues every pending showcase task on a project the fixture seeds", () => {
  const seeded = new Set(SHOWCASE_PROJECTS.map((project) => project.id));
  for (const task of SHOWCASE_PENDING_TASK_DEFINITIONS) {
    assert.isTrue(seeded.has(task.projectId), `${task.id} names ${task.projectId}`);
  }
});

it("converts simulator RGBA captures to upload-safe 24-bit RGB PNGs", () => {
  const normalized = normalizeStorePng(rgbaPng(2, 3));
  assert.deepStrictEqual(readPngMetadata(normalized), {
    width: 2,
    height: 3,
    bitDepth: 8,
    colorType: 2,
    hasAlpha: false,
  });
});

const storeSpec: ShowcaseStoreAssetSpec = {
  store: "apple",
  directory: "fixture",
  width: 2,
  height: 3,
  minimumUploadCount: 1,
  maximumUploadCount: 10,
};

it("validates a complete RGB PNG from an offset byte view", () => {
  const bytes = normalizeStorePng(rgbaPng(2, 3));
  const padded = Buffer.concat([Buffer.from([0]), bytes, Buffer.from([0])]);
  assert.deepStrictEqual(validateStoreAsset(storeSpec, padded.subarray(1, -1)), {
    width: 2,
    height: 3,
    bitDepth: 8,
    colorType: 2,
    hasAlpha: false,
  });
});

it("rejects PNG metadata without image data during store validation", () => {
  const bytes = normalizeStorePng(rgbaPng(2, 3));
  assert.throws(
    () => validateStoreAsset(storeSpec, bytes.subarray(0, 26), "threads.png"),
    /threads\.png is not a valid PNG/,
  );
  assert.throws(() => validateStoreAsset(storeSpec, bytes.subarray(0, 33)), /is not a valid PNG/);
});

it("rejects a PNG truncated inside its image data", () => {
  const bytes = normalizeStorePng(rgbaPng(2, 3));
  const imageData = bytes.indexOf("IDAT");
  assert.notEqual(imageData, -1);
  assert.throws(
    () => validateStoreAsset(storeSpec, bytes.subarray(0, imageData + 5)),
    /is not a valid PNG/,
  );
});

it("rejects a PNG with a corrupt image-data checksum", () => {
  const bytes = normalizeStorePng(rgbaPng(2, 3));
  const imageData = bytes.indexOf("IDAT");
  assert.notEqual(imageData, -1);
  const checksum = imageData + 4 + bytes.readUInt32BE(imageData - 4);
  bytes[checksum] = bytes.readUInt8(checksum) ^ 1;
  assert.throws(() => validateStoreAsset(storeSpec, bytes), /is not a valid PNG/);
});

it("reads multiline JSON from the pairing CLI", () => {
  assert.equal(
    parsePairingCredentialOutput('server log\n{\n  "credential": "PAIR-ME"\n}\n'),
    "PAIR-ME",
  );
});

it("encodes Android pairing URLs without shell-sensitive JSON quotes", () => {
  const urls = ["http://10.0.2.2:65164/#token=ONE", "http://10.0.2.2:65198/#token=TWO"];
  const encoded = encodeAndroidPairingUrls(urls);
  assert.equal(encoded.startsWith("json-uri:"), true);
  assert.deepStrictEqual(JSON.parse(decodeURIComponent(encoded.slice("json-uri:".length))), urls);
  assert.equal(encoded.includes('"'), false);
});

it("waits for the iOS showcase files the native module writes", () => {
  // The native module keeps its T3 names until the first phone build (D82); the script must match it.
  const script = NodeFS.readFileSync(new URL("./mobile-showcase.ts", import.meta.url), "utf8");
  const native = NodeFS.readFileSync(
    new URL(
      "../apps/mobile/modules/t3-native-controls/ios/T3NativeControlsModule.swift",
      import.meta.url,
    ),
    "utf8",
  );
  const written = [...native.matchAll(/Library\/Caches\/(\w+)"/g)].map((match) => match[1]);
  const readyFile = /IOS_READY_FILENAME = "([^"]+)"/.exec(script)?.[1];
  const sceneFile = /"Library\/Caches\/(\w+)"/.exec(script)?.[1];
  assert.include(written, readyFile);
  assert.include(written, sceneFile);
});
