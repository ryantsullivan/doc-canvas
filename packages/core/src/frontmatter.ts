/**
 * One line of a doc's front matter. A value that goes on over more lines, or that is not plain words
 * (a list, a map, a block of text), does not match.
 */
const lineOf = (key: string) =>
  new RegExp(`^${key}:[ \\t]*([^\\s|>&*!{[].*?)[ \\t]*$(?!\\n[ \\t]+\\S)`, 'm');

/** A value of a doc's front matter as plain words, or null. */
export function frontmatterField(frontmatter: string | null, key: string): string | null {
  const value = lineOf(key).exec(frontmatter ?? '')?.[1];
  if (!value) return null;
  if (/^'.*'$/.test(value) && value.length > 1) return value.slice(1, -1).replace(/''/g, "'");
  if (!/^".*"$/.test(value) || value.length < 2) return value;
  try {
    return String(JSON.parse(value));
  } catch {
    return value.slice(1, -1);
  }
}

/** The front matter with another title, quoted where YAML could read it as something else. */
export function withTitle(frontmatter: string, title: string): string {
  const plain = /^[\p{L}][\p{L}\p{N} ,.()’'&/-]*$/u.test(title);
  const reserved = /^(true|false|null|yes|no|on|off|y|n)$/i.test(title);
  return frontmatter.replace(
    lineOf('title'),
    () => `title: ${plain && !reserved ? title : JSON.stringify(title)}`,
  );
}
