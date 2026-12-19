import { describe, expect, it } from "vite-plus/test";
import { rekeyCatalogs } from "./rekeyCatalogs.ts";

describe("rekeyCatalogs", () => {
  it("carries each translation to the key its rebranded English now has", () => {
    const result = rekeyCatalogs({
      oldEn: { old1: "Open T3 Code", old2: ["Thread on ", ["machine"]], same: "Settings" },
      newEn: { new1: "Open Orbicient Code", new2: ["Thread on ", ["machine"]], same: "Settings" },
      oldLocales: {
        de: { old1: "T3 Code öffnen", old2: ["Thread auf ", ["machine"]], same: "Einstellungen" },
      },
      newLocales: {
        de: {
          new1: "Open Orbicient Code",
          new2: ["Thread on ", ["machine"]],
          same: "Einstellungen",
        },
      },
      enTable: [[/\bT3(?= Code)/g, "Orbicient"]],
    });
    expect(result.locales.de).toEqual({
      new1: "Orbicient Code öffnen",
      new2: ["Thread auf ", ["machine"]],
      same: "Einstellungen",
    });
    expect(result).toMatchObject({ rekeyed: 2, contextOnly: 1, unmatched: [] });
  });

  it("lists a new key without a unique old match instead of guessing", () => {
    const result = rekeyCatalogs({
      oldEn: { a: "Open T3", b: "Open T3" },
      newEn: { c: "Open T3" },
      oldLocales: { fr: { a: "Ouvrir T3", b: "Ouvrir T3" } },
      newLocales: { fr: { c: "Open T3" } },
    });
    expect(result.unmatched.map((entry) => entry.key)).toEqual(["c"]);
    expect(result.locales.fr).toEqual({ c: "Open T3" });
  });
});
