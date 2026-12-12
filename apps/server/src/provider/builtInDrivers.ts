import {
  AcpRegistryDriver,
  type AcpRegistryDriverEnv,
} from "@orbicient/provider-acp-registry/server";
import { AntigravityDriver, type AntigravityDriverEnv } from "./Drivers/AntigravityDriver.ts";
import { ClaudeDriver, type ClaudeDriverEnv } from "./Drivers/ClaudeDriver.ts";
import { CodexDriver, type CodexDriverEnv } from "./Drivers/CodexDriver.ts";
import { CursorDriver, type CursorDriverEnv } from "@orbicient/provider-cursor/server";
import { FxDriver, type FxDriverEnv } from "@orbicient/provider-fx/server";
import { OpenCodeDriver, type OpenCodeDriverEnv } from "@orbicient/provider-opencode/server";
import { MuseDriver, type MuseDriverEnv } from "@orbicient/provider-muse/server";
import { PiDriver, type PiDriverEnv } from "@orbicient/provider-pi/server";
import type { AnyProviderDriver } from "@orbicient/provider-core/server/driver";
import { KiroDriver, type KiroDriverEnv } from "@orbicient/provider-kiro/server";

export type BuiltInDriversEnv =
  | AcpRegistryDriverEnv
  | AntigravityDriverEnv
  | ClaudeDriverEnv
  | CodexDriverEnv
  | CursorDriverEnv
  | FxDriverEnv
  | KiroDriverEnv
  | OpenCodeDriverEnv
  | PiDriverEnv
  | MuseDriverEnv;

export const BUILT_IN_DRIVERS: ReadonlyArray<AnyProviderDriver<BuiltInDriversEnv>> = [
  CodexDriver,
  ClaudeDriver,
  CursorDriver,
  FxDriver,
  OpenCodeDriver,
  AntigravityDriver,
  KiroDriver,
  PiDriver,
  MuseDriver,
  AcpRegistryDriver,
];
