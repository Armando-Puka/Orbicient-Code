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

const groupBy = (entries: Iterable<readonly [string, string]>) => {
  const groups = new Map<string, Array<string>>();
  for (const [value, key] of entries) groups.set(value, [...(groups.get(value) ?? []), key]);
  return groups;
};

/**
 * For each new English key, finds the one old key whose English, passed through `enTable`,
 * equals the new English; failing that, the one removed old key with the identical English
 * (a changed translation context re-keys a message whose English stays the same). That old
 * key's locale value, passed through `localeTable`, is written under the new key.
 */
export function rekeyCatalogs(input: {
  readonly oldEn: Catalog;
  readonly newEn: Catalog;
  readonly oldLocales: Readonly<Record<string, Catalog>>;
  readonly newLocales: Readonly<Record<string, Catalog>>;
  readonly enTable?: ReplacementTable;
  readonly localeTable?: ReplacementTable;
}) {
  const enTable = input.enTable ?? [];
  const localeTable = input.localeTable ?? enTable;
  const moved = groupBy(
    Object.entries(input.oldEn).flatMap(([key, value]) => {
      const after = JSON.stringify(transformCatalogValue(value, enTable));
      return after === JSON.stringify(value) ? [] : [[after, key] as const];
    }),
  );
  const removed = groupBy(
    Object.entries(input.oldEn)
      .filter(([key]) => !(key in input.newEn))
      .map(([key, value]) => [JSON.stringify(value), key] as const),
  );
  const mapping = new Map<string, string>();
  const unmatched: Array<{ key: string; value: unknown; candidates: Array<string> }> = [];
  let contextOnly = 0;
  for (const [key, value] of Object.entries(input.newEn)) {
    if (key in input.oldEn) continue;
    const json = JSON.stringify(value);
    const candidates = moved.get(json) ?? [];
    const sameValue = removed.get(json) ?? [];
    if (candidates.length === 1) mapping.set(key, candidates[0]!);
    else if (candidates.length === 0 && sameValue.length === 1) {
      mapping.set(key, sameValue[0]!);
      contextOnly += 1;
    } else unmatched.push({ key, value, candidates: [...candidates, ...sameValue] });
  }
  const locales: Record<string, Record<string, unknown>> = {};
  const carried: Record<string, number> = {};
  for (const [locale, current] of Object.entries(input.newLocales)) {
    const old = input.oldLocales[locale] ?? {};
    const next = { ...current };
    carried[locale] = 0;
    for (const [newKey, oldKey] of mapping) {
      if (!(oldKey in old)) continue;
      next[newKey] = transformCatalogValue(old[oldKey], localeTable);
      carried[locale] += 1;
    }
    locales[locale] = next;
  }
  return { locales, rekeyed: mapping.size, contextOnly, unmatched, carried };
}
