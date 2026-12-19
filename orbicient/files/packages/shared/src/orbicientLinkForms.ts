// Messages, drafts and question answers saved by the first Orbicient fork spell T3's in-message
// links with its own name. They stay readable for good; stored messages are never rewritten.

export const ORBICIENT_CONTEXT_HREF_PREFIX = "orbicient-context://v1/";
export const ORBICIENT_CITATION_HREF_PREFIX = "orbicient-citation://v1/";
export const ORBICIENT_LINK_PROTOCOLS = ["orbicient-citation", "orbicient-context"] as const;

const ORBICIENT_ENVELOPE_TAG = /<(\/?)orbicient_context\b/g;

/** The T3 spelling of a first-fork context link, or undefined for any other link. */
export const t3ContextHref = (href: string): string | undefined =>
  href.startsWith(ORBICIENT_CONTEXT_HREF_PREFIX)
    ? `t3-context://v1/${href.slice(ORBICIENT_CONTEXT_HREF_PREFIX.length)}`
    : undefined;

/** The T3 spelling of a first-fork citation link, or undefined for any other link. */
export const t3CitationHref = (href: string): string | undefined =>
  href.startsWith(ORBICIENT_CITATION_HREF_PREFIX)
    ? `t3-citation://v1/${href.slice(ORBICIENT_CITATION_HREF_PREFIX.length)}`
    : undefined;

/** Text whose first-fork context envelopes carry T3's tag, or undefined when it has none. */
export const t3ContextEnvelope = (text: string): string | undefined =>
  text.includes("orbicient_context")
    ? text.replace(ORBICIENT_ENVELOPE_TAG, "<$1t3_context")
    : undefined;
