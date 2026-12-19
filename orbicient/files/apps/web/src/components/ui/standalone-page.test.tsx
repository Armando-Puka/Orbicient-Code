import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { StandalonePageHeader } from "./standalone-page";

it("names Orbicient Code in the standalone page header in visible words", () => {
  const html = renderToStaticMarkup(
    <StandalonePageHeader title="Approve this agent" description="It asks to connect." />,
  );
  const visible = html
    .replace(/<svg[\s\S]*?<\/svg>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  expect(visible).toBe("Orbicient Code Approve this agent It asks to connect.");
  expect(html).toContain('aria-label="Orbicient Code"');
});
