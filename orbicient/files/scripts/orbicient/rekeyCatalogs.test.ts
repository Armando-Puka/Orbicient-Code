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

  it("matches a key whose English differs only in JSX whitespace", () => {
    const code = { t: "code", i: 1, c: "orbicient auth pairing create" };
    const result = rekeyCatalogs({
      oldEn: { old: ["Get one from Settings, or", " ", code, " on this\n  machine."] },
      newEn: { new: ["Get one from Settings, or ", code, " on this machine."] },
      oldLocales: { de: { old: ["Hol ihn dir in den Einstellungen oder mit ", code, "."] } },
      newLocales: { de: { new: ["Get one from Settings, or ", code, " on this machine."] } },
    });
    expect(result.locales.de).toEqual({
      new: ["Hol ihn dir in den Einstellungen oder mit ", code, "."],
    });
    expect(result).toMatchObject({ rekeyed: 1, unmatched: [] });
  });

  it("lists a new key without a unique old match instead of guessing", () => {
    const result = rekeyCatalogs({
      oldEn: { a: "Open T3", b: "Open T3" },
      newEn: { c: "Open T3" },
      oldLocales: { fr: { a: "Ouvrir T3", b: "Ouvre T3" } },
      newLocales: { fr: { c: "Open T3" } },
    });
    expect(result.unmatched.map((entry) => entry.key)).toEqual(["c"]);
    expect(result.locales.fr).toEqual({ c: "Open T3" });
  });

  it("carries a translation that every same-English old key shares", () => {
    const result = rekeyCatalogs({
      oldEn: { a: "Sent by Orbicient Code", b: "Sent by Orbicient Code" },
      newEn: { c: "Sent by Orbicient Code", d: "Sent by Orbicient Code" },
      oldLocales: {
        fr: { a: "Envoyé par Orbicient Code", b: "Envoyé par Orbicient Code" },
        de: { b: "Gesendet von Orbicient Code" },
      },
      newLocales: { fr: { c: "x", d: "x" }, de: { c: "x", d: "x" } },
    });
    expect(result.unmatched).toEqual([]);
    expect(result.locales.fr).toEqual({
      c: "Envoyé par Orbicient Code",
      d: "Envoyé par Orbicient Code",
    });
    expect(result.locales.de).toEqual({
      c: "Gesendet von Orbicient Code",
      d: "Gesendet von Orbicient Code",
    });
  });
});

describe("rekeyCatalogs with the Orbicient overlay", () => {
  it("writes the overlay's translations for Orbicient's own keys instead of failing on them", () => {
    const result = rekeyCatalogs({
      oldEn: { same: "Settings" },
      newEn: { same: "Settings", along: "Read reply" },
      oldLocales: { de: { same: "Einstellungen" } },
      newLocales: { de: { same: "Einstellungen", along: "Read reply" } },
      overlay: { en: { along: "Read reply" }, de: { along: "Antwort vorlesen" } },
    });
    expect(result.unmatched).toEqual([]);
    expect(result.staleOverlay).toEqual([]);
    expect(result.locales.de).toEqual({ same: "Einstellungen", along: "Antwort vorlesen" });
  });

  it("lists overlay keys the source no longer has", () => {
    const result = rekeyCatalogs({
      oldEn: {},
      newEn: {},
      oldLocales: { de: {} },
      newLocales: { de: {} },
      overlay: { en: { gone: "Read reply" }, de: { gone: "Antwort vorlesen" } },
    });
    expect(result.staleOverlay).toEqual(["gone"]);
    expect(result.locales.de).toEqual({});
  });
});
