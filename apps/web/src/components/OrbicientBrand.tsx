import type { HTMLAttributes, SVGProps } from "react";

/** The product's wordmark: its name set in type, beside the slot's own "Code". */
export function OrbicientWordmark(props: HTMLAttributes<HTMLSpanElement>) {
  return <span {...props}>Orbicient</span>;
}

/** A placeholder "O" for icon slots too small to hold the wordmark. */
export function OrbicientMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}
