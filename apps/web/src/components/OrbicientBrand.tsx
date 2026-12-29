import type { HTMLAttributes, SVGProps } from "react";

import { ORBICIENT_MARK_PATH } from "./orbicientMarkPath";

/** The product's wordmark: its name set in type, beside the slot's own "Code". */
export function OrbicientWordmark(props: HTMLAttributes<HTMLSpanElement>) {
  return <span {...props}>Orbicient</span>;
}

/** The Twilight Spiral mark, thickened for icon slots too small to hold the wordmark. */
export function OrbicientMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg">
      <path fillRule="evenodd" d={ORBICIENT_MARK_PATH} fill="currentColor" />
    </svg>
  );
}
