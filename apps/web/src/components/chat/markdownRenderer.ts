import type { Element, Nodes, Root } from "hast";
import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import { urlAttributes } from "html-url-attributes";
import type { ReactElement } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import { wordsHast, type WordsHastOptions } from "../../markdown/wordsHast";
import { rehypeSpeechOffsets } from "../../speech/rehypeSpeechOffsets";
import { hastPlainTextDeep, plainHastText } from "./markdownHast.logic";

export type MarkdownUrlTransform = (url: string, key: string, node: Element) => string;

export interface MarkdownParseOptions extends WordsHastOptions {
  readonly assistantReply?: boolean;
  readonly speechOffsets?: boolean;
}

interface MarkdownRendererOptions {
  readonly markdown: MarkdownParseOptions;
  readonly components: Partial<Components>;
  readonly urlTransform: MarkdownUrlTransform;
}

// Elements are immutable, so a remount (a thread switch, a row scrolled back into view)
// reuses one instead of parsing again. Parsing is most of the cost of rendering markdown.
// An element and the hast it keeps hold about 20 bytes per source character, so ~10 MB.
const MAX_CACHED_CHARS = 500_000;
interface Rendered {
  readonly key: string;
  readonly tree: Root;
  element?: ReactElement;
}
const rendered = new Map<string, Rendered>();
let cachedChars = 0;
let nextRendererId = 0;
const addSpeechOffsets = rehypeSpeechOffsets();

// Match whole section labels. A topic like "Tests" says nothing about whether they passed.
const replyLabels = {
  verified:
    /^(verified|checks passed|tests passed|verifiziert|verificado|vérifié|検証済み|검증됨|zweryfikowano|проверено|verifierat|已验证)$/iu,
  warning:
    /^(one limitation|limitations?|caveats?|risks?|warnings?|still open|unverified|not verified|einschränkungen|limitaciones|limites|制限|제한 사항|ograniczenia|limitações|ограничения|begränsningar|限制)$/iu,
  failure:
    /^(what failed|failed|errors?|failures?|blockers?|fehler|errores|échec|エラー|오류|błędy|erros|ошибки|fel|错误)$/iu,
  decision:
    /^(your call|your choice|decision needed|action required|deine entscheidung|tu decisión|votre décision|要確認|선택 필요|twoja decyzja|sua decisão|ваше решение|ditt beslut|需要你决定)$/iu,
};
const replyTones = Object.entries(replyLabels);
function replyTone(label: string) {
  const key = label
    .trim()
    .replace(/^\d+[.)]\s+/u, "")
    .replace(/[:：]$/u, "");
  return replyTones.find(([, pattern]) => pattern.test(key))?.[0];
}

function markReplyFocus(parent: Element, child: Element) {
  const phrase = plainHastText(child);
  if (!phrase || phrase.length > 100) return false;

  const next = parent.children[1];
  const isLabel =
    parent.children[0] === child &&
    (!next || /[:：]$/u.test(phrase) || (next.type === "text" && /^\s*[:：—–]/u.test(next.value)));
  const tone = isLabel ? replyTone(phrase) : undefined;
  child.properties.dataReplyTone = tone ?? "emphasis";
  if (tone && !next && parent.tagName === "p") parent.properties.dataReplyTone = tone;
  return true;
}

// A short block still holds a whole element tree.
const ENTRY_OVERHEAD_CHARS = 200;
const entrySize = (key: string) => key.length + ENTRY_OVERHEAD_CHARS;

function remember(key: string, entry: Rendered) {
  // One huge message would otherwise evict everything else.
  if (entrySize(key) > MAX_CACHED_CHARS / 4) return;
  rendered.set(key, entry);
  cachedChars += entrySize(key);
  for (const oldest of rendered.keys()) {
    if (cachedChars <= MAX_CACHED_CHARS) break;
    rendered.delete(oldest);
    cachedChars -= entrySize(oldest);
  }
}

/** Passes every URL attribute in `node` through `urlTransform`, as react-markdown did. */
export function transformMarkdownUrls(node: Nodes, urlTransform: MarkdownUrlTransform) {
  if (!("children" in node)) return;
  for (const child of node.children) {
    if (child.type !== "element") continue;
    const { properties } = child;
    for (const key in properties) {
      if (!Object.hasOwn(urlAttributes, key)) continue;
      const tags = urlAttributes[key];
      if (tags === null || tags?.includes(child.tagName)) {
        properties[key] = urlTransform(String(properties[key] || ""), key, child);
      }
    }
    transformMarkdownUrls(child, urlTransform);
  }
}

/** Renders markdown with Words, keeping one parse cache per option set. */
export function createMarkdownRenderer({
  markdown,
  components,
  urlTransform,
}: MarkdownRendererOptions) {
  const keyPrefix = `${nextRendererId++}\u0000`;

  // Annotate the parsed tree once, before streaming blocks or completed messages enter the cache.
  const prepare = (node: Nodes) => {
    if (!("children" in node)) return;
    let hasFocus = false;
    for (const child of node.children) {
      if (child.type !== "element") continue;
      const { properties } = child;
      if (markdown.assistantReply && node.type === "root" && /^h[1-6]$/u.test(child.tagName)) {
        const tone = replyTone(hastPlainTextDeep(child));
        if (tone) properties.dataReplyTone = tone;
      } else if (
        markdown.assistantReply &&
        !hasFocus &&
        child.tagName === "strong" &&
        node.type === "element" &&
        (node.tagName === "p" || node.tagName === "li")
      ) {
        hasFocus = markReplyFocus(node, child);
      }
      prepare(child);
    }
  };

  const parse = (text: string, offset = 0): Rendered => {
    // Read Aloud addresses the entire reply, even when this tree covers just one block.
    const key = keyPrefix + offset + "\u0000" + text;
    const cached = rendered.get(key);
    if (cached !== undefined) {
      // Refresh its place in the eviction order.
      rendered.delete(key);
      rendered.set(key, cached);
      return cached;
    }
    const tree = wordsHast(text, markdown);
    if (markdown.speechOffsets) addSpeechOffsets(tree, offset);
    prepare(tree);
    transformMarkdownUrls(tree, urlTransform);
    return { key, tree };
  };

  return {
    /** A cached entry, or a fresh one that `remember` can keep. Cached trees are shared, so callers must not change them. */
    parse,
    element: (entry: Rendered): ReactElement =>
      (entry.element ??= toJsxRuntime(entry.tree, {
        Fragment,
        components,
        ignoreInvalidStyle: true,
        jsx,
        jsxs,
        passKeys: true,
        passNode: true,
      })),
    remember(entry: Rendered) {
      if (!rendered.has(entry.key)) remember(entry.key, entry);
    },
  };
}
