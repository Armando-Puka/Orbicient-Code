import { describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("orbicient/no-untranslated-copy", {
  filename: "apps/web/src/components/Example.tsx",
});

describe("orbicient/no-untranslated-copy", () => {
  rule.valid(
    "shows the product name as-is in every language",
    `const heading = <span role="columnheader">Orbicient Code</span>;`,
  );

  rule.valid(
    "shows the short product name as-is",
    `const mark = <Wordmark aria-label="Orbicient" />;`,
  );

  rule.invalid("reports an English sentence in JSX", `const note = <p>Restart the app now.</p>;`);
});
