import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import { render, stubGlobal } from "../../test/render";
import { usePrimarySettingsAvailable } from "./useSettings";

function Probe() {
  return <output data-testid="probe" data-available={String(usePrimarySettingsAvailable())} />;
}

it("offers no saved settings while this computer's environment is off", async () => {
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentEnabled: () => false,
    getLocalEnvironmentBootstraps: () => [],
  });
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <Probe />
    </RegistryContext.Provider>,
  );

  await expect.element(screen.getByTestId("probe")).toHaveAttribute("data-available", "false");
});
