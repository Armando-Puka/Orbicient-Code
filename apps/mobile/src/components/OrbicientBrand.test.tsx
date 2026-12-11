import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native-svg", () => ({
  default: (props: { children?: ReactNode; viewBox: string; height: number; width: number }) => (
    <svg viewBox={props.viewBox} height={props.height} width={props.width}>
      {props.children}
    </svg>
  ),
  Path: (props: { d: string; fillRule?: "evenodd"; fill?: string }) => (
    <path d={props.d} fillRule={props.fillRule} fill={props.fill} />
  ),
}));
vi.mock("uniwind", () => ({ withUniwind: (component: unknown) => component }));

import { OrbicientMark } from "./OrbicientBrand";

it("draws the Twilight Spiral mark at the size of the slot, in the text colour", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<OrbicientMark height={10} />));
    const mark = container.querySelector("svg");
    expect(mark?.getAttribute("viewBox")).toBe("0 0 16 16");
    expect(mark?.getAttribute("height")).toBe("10");
    expect(mark?.getAttribute("width")).toBe("10");
    const paths = mark?.querySelectorAll("path") ?? [];
    expect(paths).toHaveLength(1);
    expect(paths[0]?.getAttribute("fill-rule")).toBe("evenodd");
    expect(paths[0]?.getAttribute("fill")).toBe("currentColor");
    expect(mark?.querySelector("circle")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
