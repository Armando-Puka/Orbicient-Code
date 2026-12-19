import * as Schema from "effect/Schema";

export const ALONG_VOICES = {
  af_heart: "Heart",
  af_sarah: "Sarah",
  am_michael: "Michael",
  bf_emma: "Emma",
  bm_george: "George",
} as const;
export const AlongRequest = Schema.Struct({
  voice: Schema.Literals(["af_heart", "af_sarah", "am_michael", "bf_emma", "bm_george"]),
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(480)),
});
export type AlongRequest = typeof AlongRequest.Type;
export const AlongAudio = Schema.Struct({
  audio: Schema.Uint8Array,
  words: Schema.Array(
    Schema.Struct({ text: Schema.String, start: Schema.Number, end: Schema.Number }),
  ),
});
export type AlongAudio = typeof AlongAudio.Type;
