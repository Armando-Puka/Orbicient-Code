import * as Option from "effect/Option";
import { expect, it } from "vite-plus/test";

import { resolveDesktopBaseDir } from "./DesktopStatePaths.ts";

it("defaults the desktop data folder to ~/.orbicient, never T3 Code's ~/.t3", () => {
  const baseDir = resolveDesktopBaseDir({
    homeDirectory: "/home/someone",
    joinPath: (...segments) => segments.join("/"),
    orbicientHome: Option.none(),
  });

  expect(baseDir).toBe("/home/someone/.orbicient");
});
