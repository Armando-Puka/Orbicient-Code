import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../test/render";
import { OrbicientMark, OrbicientWordmark } from "./OrbicientBrand";

it("writes the product name as the wordmark, with no T3 mark", async () => {
  await using screen = await render(<OrbicientWordmark />);
  await expect.element(page.getByText("Orbicient", { exact: true })).toBeVisible();
  expect(screen.container.querySelector("svg")).toBeNull();
});

it("draws the Twilight Spiral mark in a small icon slot, in the text colour", async () => {
  await using screen = await render(<OrbicientMark className="size-4" aria-hidden />);
  const mark = screen.container.querySelector("svg");
  expect(mark?.getAttribute("viewBox")).toBe("0 0 16 16");
  const paths = mark?.querySelectorAll("path") ?? [];
  expect(paths).toHaveLength(1);
  expect(paths[0]?.getAttribute("fill-rule")).toBe("evenodd");
  expect(paths[0]?.getAttribute("fill")).toBe("currentColor");
  expect(mark?.querySelector("circle")).toBeNull();
  expect(mark?.getAttribute("aria-hidden")).toBe("true");
});
