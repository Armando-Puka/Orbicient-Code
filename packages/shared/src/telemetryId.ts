import { sha256 } from "@noble/hashes/sha2";
import * as Hex from "effect/encoding/Hex";

/** A SHA-256 hex digest of an identifier. Only T3's relay server still uses it; it goes with it. */
export const hashTelemetryId = (value: string): string =>
  Hex.encode(sha256(new TextEncoder().encode(value)));
