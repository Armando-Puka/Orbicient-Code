/**
 * Quotes plain `key: value` scalars that contain `': '`, which Claude and agy accept but YAML rejects.
 * Leaves comments, quoted and flow values, block scalars and YAML structure untouched.
 */
export function quoteColonPlainScalars(frontmatter: string): string {
  return frontmatter.replace(
    /^([\w-]+:[ \t]+)([^\r\n]*)/gm,
    (line, prefix: string, value: string) => {
      const comment = value.search(/[ \t]#/);
      const raw = comment === -1 ? value : value.slice(0, comment);
      let scalarEnd = raw.length;
      while (scalarEnd > 0 && (raw[scalarEnd - 1] === " " || raw[scalarEnd - 1] === "\t")) {
        scalarEnd -= 1;
      }
      const scalar = raw.slice(0, scalarEnd);
      if (!/:[ \t]/.test(raw) || /^(?:["'[\]{}|>&*!#%@`]|[-?:](?:[ \t]|$))/.test(scalar)) {
        return line;
      }
      return `${prefix}${JSON.stringify(scalar)}${value.slice(scalarEnd)}`;
    },
  );
}
