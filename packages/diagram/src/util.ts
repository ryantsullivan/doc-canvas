/** Undo the entity escaping React applies to attribute values and text. */
export function unescape(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * The message of something a module threw, as a plain string. Only an own data property is read,
 * so a getter or a proxy the module planted never runs outside the sandbox's guards.
 */
export function errorText(e: unknown): string {
  try {
    if (typeof e === 'string') return e.slice(0, 500);
    if (e !== null && typeof e === 'object') {
      const d = Object.getOwnPropertyDescriptor(e, 'message');
      if (d && 'value' in d && typeof d.value === 'string') return d.value.slice(0, 500);
    }
  } catch {
    // fall through
  }
  return 'The module threw something that is not an error.';
}
