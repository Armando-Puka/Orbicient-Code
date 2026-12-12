import { getCurrentMessages, initializeGT, msg, part, plural } from "gt-react/testing";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { resolveWebLocaleSelection } from "./locales";
import de from "./translations/de.json";
import fr from "./translations/fr.json";
import ru from "./translations/ru.json";
import sv from "./translations/sv.json";

describe("resolveWebLocaleSelection", () => {
  it.each([
    ["system", ["en-GB"], "en", undefined],
    ["system", ["zh-TW", "en-GB"], "en", undefined],
    ["en", ["en-GB"], "en", undefined],
    ["en", ["de-DE"], "en", "en"],
    ["de", ["en-US"], "de", "de"],
  ] as const)("%s with browser languages %j", (language, browserLocales, catalog, formatting) => {
    expect(resolveWebLocaleSelection(language, browserLocales)).toEqual({
      catalogLocale: catalog,
      formattingLocale: formatting,
    });
  });

  it("system follows the desktop OS languages over the pinned browser list", () => {
    const pinned = ["en-US", "fr-FR", "fr"];
    expect(resolveWebLocaleSelection("system", pinned, ["fr-FR", "fr"])).toEqual({
      catalogLocale: "fr",
      formattingLocale: undefined,
    });
    expect(resolveWebLocaleSelection("system", pinned, [])).toEqual({
      catalogLocale: "en",
      formattingLocale: undefined,
    });
    expect(resolveWebLocaleSelection("de", pinned, ["fr-FR"])).toEqual({
      catalogLocale: "de",
      formattingLocale: "de",
    });
  });
});

describe("ru catalog", () => {
  // The testing entry renders this catalog with no provider.
  beforeAll(() => initializeGT({ defaultLocale: "en", locale: "ru", translations: { ru } }));
  afterAll(() => initializeGT());

  it.each([
    [
      1,
      "Промпт восстановлен или удалён до сохранения 1 изображения. Прикрепите его снова, если оно ещё нужно.",
    ],
    [
      21,
      "Промпт восстановлен или удалён до сохранения 21 изображения. Прикрепите их снова, если они ещё нужны.",
    ],
  ])("asks to reattach the stash images that did not save (%i)", (count, expected) => {
    // The stash toast's sentence, as useComposerStash writes it.
    expect(
      getCurrentMessages()(
        msg`${plural(
          { count },
          {
            one: part`That prompt was restored or deleted before ${{ count }} image finished saving. Re-attach it if you still need it.`,
            other: part`That prompt was restored or deleted before ${{ count }} images finished saving. Re-attach them if you still need them.`,
          },
        )}`,
      ),
    ).toBe(expected);
  });
});

describe("orbicient command in compound words", () => {
  afterAll(() => initializeGT());

  const serverLabel = "Build box";
  const command = "orbicient serve";
  const relaunchHint = () =>
    getCurrentMessages()(
      msg`Stop orbicient on ${{ serverLabel }}, then relaunch with \`${{ command }}\` using the same subcommand and options. This does not update an installed orbicient command.`,
    );

  it("German names the orbicient command", () => {
    initializeGT({ defaultLocale: "en", locale: "de", translations: { de } });
    expect(getCurrentMessages()(msg`The orbicient command is unavailable.`)).toBe(
      "Der orbicient-Befehl ist nicht verfügbar.",
    );
    expect(getCurrentMessages()(msg`Failed to load the orbicient command state.`)).toBe(
      "Der Status des orbicient-Befehls konnte nicht geladen werden.",
    );
    expect(getCurrentMessages()(msg`orbicient command`)).toBe("orbicient-Befehl");
    expect(relaunchHint()).toContain("Ein installierter orbicient-Befehl");
  });

  it("Swedish names the orbicient command", () => {
    initializeGT({ defaultLocale: "en", locale: "sv", translations: { sv } });
    expect(relaunchHint()).toContain("ett installerat orbicient-kommando");
  });
});

describe("fr catalog", () => {
  beforeAll(() => initializeGT({ defaultLocale: "en", locale: "fr", translations: { fr } }));
  afterAll(() => initializeGT());

  it("elides de and que before Orbicient", () => {
    const host = "studio.local";
    const path = "/usr/local/bin/orbicient";
    expect(getCurrentMessages()(msg`Make sure Orbicient Code is running on ${{ host }}.`)).toBe(
      "Vérifiez qu’Orbicient Code est lancé sur studio.local.",
    );
    expect(
      getCurrentMessages()(
        msg`Another orbicient at ${{ path }} runs first in a new terminal. Remove it to use Orbicient Code's.`,
      ),
    ).toBe(
      "Un autre orbicient situé à /usr/local/bin/orbicient passe en premier dans un nouveau terminal. Supprimez-le pour utiliser celui d’Orbicient Code.",
    );
  });
});
