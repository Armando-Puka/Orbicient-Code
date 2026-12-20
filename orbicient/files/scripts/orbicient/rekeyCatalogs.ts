// gt keys a message by a hash of its English source, so changing English drops every locale's
// translation of it. This carries each dropped translation over to its new key without the
// outside gt translation service.

export type Catalog = Readonly<Record<string, unknown>>;
export type ReplacementTable = ReadonlyArray<readonly [RegExp, string]>;

const isPlaceholder = (value: unknown) =>
  Array.isArray(value) && value.length === 1 && typeof value[0] === "string";

export function transformCatalogValue(value: unknown, table: ReplacementTable): unknown {
  if (typeof value === "string")
    return table.reduce((text, [pattern, to]) => text.replace(pattern, to), value);
  if (isPlaceholder(value)) return value;
  if (Array.isArray(value)) return value.map((item) => transformCatalogValue(item, table));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, transformCatalogValue(item, table)]),
    );
  return value;
}

// JSX collapses whitespace, so where a formatter wraps a sentence (a line break, a `{" "}` child)
// changes the extracted English but not the message.
const jsxText = (value: unknown): unknown => {
  if (typeof value === "string") return value.replace(/\s+/g, " ");
  if (isPlaceholder(value)) return value;
  if (Array.isArray(value)) {
    const merged: Array<unknown> = [];
    for (const item of value.map(jsxText)) {
      const last = merged.at(-1);
      if (typeof item === "string" && typeof last === "string")
        merged[merged.length - 1] = (last + item).replace(/\s+/g, " ");
      else merged.push(item);
    }
    return merged;
  }
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsxText(item)]));
  return value;
};
const messageKey = (value: unknown) => JSON.stringify(jsxText(value));

const groupBy = (entries: Iterable<readonly [string, string]>) => {
  const groups = new Map<string, Array<string>>();
  for (const [value, key] of entries) groups.set(value, [...(groups.get(value) ?? []), key]);
  return groups;
};

/**
 * Maps each new English key to the old key whose English, through `enTable`, equals it, else to the
 * removed keys with identical English (a changed context) when every locale translates them alike.
 * English is compared as JSX renders it, ignoring how whitespace is split and wrapped.
 * That old key's locale value, through `localeTable`, is written under the new key.
 */
export function rekeyCatalogs(input: {
  readonly oldEn: Catalog;
  readonly newEn: Catalog;
  readonly oldLocales: Readonly<Record<string, Catalog>>;
  readonly newLocales: Readonly<Record<string, Catalog>>;
  readonly enTable?: ReplacementTable;
  readonly localeTable?: ReplacementTable;
  readonly overlay?: Readonly<Record<string, Catalog>> | undefined;
}) {
  // Orbicient's own keys (listed in the overlay's `en`) take the overlay's translations.
  const { en: overlayEn = {}, ...overlayLocales } = input.overlay ?? {};
  const enTable = input.enTable ?? [];
  const localeTable = input.localeTable ?? enTable;
  const moved = groupBy(
    Object.entries(input.oldEn).flatMap(([key, value]) => {
      const after = transformCatalogValue(value, enTable);
      return JSON.stringify(after) === JSON.stringify(value)
        ? []
        : [[messageKey(after), key] as const];
    }),
  );
  const removed = groupBy(
    Object.entries(input.oldEn)
      .filter(([key]) => !(key in input.newEn))
      .map(([key, value]) => [messageKey(value), key] as const),
  );
  // Each locale has at most one distinct translation among the keys, where it has one at all.
  const interchangeable = (keys: ReadonlyArray<string>) =>
    Object.values(input.oldLocales).every(
      (catalog) =>
        new Set(keys.filter((key) => key in catalog).map((key) => JSON.stringify(catalog[key])))
          .size <= 1,
    );
  const mapping = new Map<string, ReadonlyArray<string>>();
  const unmatched: Array<{ key: string; value: unknown; candidates: Array<string> }> = [];
  let contextOnly = 0;
  for (const [key, value] of Object.entries(input.newEn)) {
    if (key in input.oldEn || key in overlayEn) continue;
    const json = messageKey(value);
    const candidates = moved.get(json) ?? [];
    const sameValue = removed.get(json) ?? [];
    if (candidates.length === 1) mapping.set(key, candidates);
    else if (candidates.length === 0 && sameValue.length > 0 && interchangeable(sameValue)) {
      mapping.set(key, sameValue);
      contextOnly += 1;
    } else unmatched.push({ key, value, candidates: [...candidates, ...sameValue] });
  }
  const locales: Record<string, Record<string, unknown>> = {};
  const carried: Record<string, number> = {};
  for (const [locale, current] of Object.entries(input.newLocales)) {
    const old = input.oldLocales[locale] ?? {};
    const next = { ...current };
    carried[locale] = 0;
    for (const [newKey, oldKeys] of mapping) {
      const oldKey = oldKeys.find((key) => key in old);
      if (oldKey === undefined) continue;
      next[newKey] = transformCatalogValue(old[oldKey], localeTable);
      carried[locale] += 1;
    }
    for (const [key, value] of Object.entries(overlayLocales[locale] ?? {}))
      if (key in input.newEn) next[key] = value;
    locales[locale] = next;
  }
  const staleOverlay = Object.keys(overlayEn).filter((key) => !(key in input.newEn));
  return { locales, rekeyed: mapping.size, contextOnly, unmatched, carried, staleOverlay };
}
