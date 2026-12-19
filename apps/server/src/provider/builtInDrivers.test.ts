import { expect, it } from "vite-plus/test";

import { BUILT_IN_DRIVERS } from "./builtInDrivers.ts";

it("reads no usage history from other apps' sessions, databases or dashboards", () => {
  expect(
    BUILT_IN_DRIVERS.filter((driver) => driver.usage !== undefined).map(
      (driver) => driver.driverKind,
    ),
  ).toEqual([]);
});
