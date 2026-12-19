/* oxlint-disable t3code/no-mock-soup-in-tests -- a React Native header renders in Node only with react-native stood in, and no mobile scenario covers the home header */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Platform: { OS: "ios", isPad: false },
  View: (props: { readonly children?: ReactNode; readonly accessibilityLabel?: string }) => (
    <div aria-label={props.accessibilityLabel}>{props.children}</div>
  ),
}));
vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: {} } } }));
vi.mock("react-native-svg", () => ({
  default: (props: { readonly children?: ReactNode; readonly accessibilityLabel?: string }) => (
    <svg aria-label={props.accessibilityLabel}>{props.children}</svg>
  ),
  Path: (props: { readonly d: string }) => <path d={props.d} />,
}));
vi.mock("uniwind", () => ({ withUniwind: (component: unknown) => component }));
vi.mock("../native/NativeWorkspaceColumns", () => ({ NATIVE_WORKSPACE_COLUMNS_SUPPORTED: false }));
vi.mock("./ui/AppText", () => ({
  AppText: (props: { readonly children?: ReactNode }) => <span>{props.children}</span>,
}));
vi.mock("./ui/useAndroidControlSizing", () => ({ useAndroidControlSizing: () => ({ scale: 1 }) }));

import { CompactBrandTitle } from "./CompactBrandTitle";

it("names Orbicient Code in the home header, in words and to screen readers", () => {
  const html = renderToStaticMarkup(<CompactBrandTitle />);

  expect(html).not.toContain("<svg");
  expect(
    html
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  ).toBe("Orbicient Code");
  expect(html).toContain('aria-label="Orbicient Code, Threads"');
});
