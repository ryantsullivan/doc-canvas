/**
 * Patterns for credentials and local paths that should not leave the machine in an export. Each one is
 * specific enough to rarely fire on ordinary prose; the generic `key = value` rule is a warning only.
 */

export interface SecretPattern {
  name: string;
  re?: RegExp;
  severity: 'error' | 'warning';
  /** The capture group holding the secret itself; 0 for the whole match. */
  group?: number;
  /**
   * The secret must hold a digit, as real ones do. Checked on the match, not with a lookahead: a
   * lookahead rescans the rest of a long run from every start, which grows with the square of it.
   */
  digit?: boolean;
  /**
   * Finds the secrets by hand instead of with `re`: each `[start, end)` is a candidate value. Used
   * where one regex would either miss assignments nested in another value or grow with the square
   * of a long run.
   */
  scan?: (text: string) => Iterable<[number, number]>;
}

const CREDENTIAL_WORD = /api[_-]?key|secret|token|passw(?:or)?d|pwd/gi;
/** At most this many assignments are read inside one value, so a value of repeated pairs stays linear. */
const MAX_PER_VALUE = 16;
const isAlnum = (c: number) =>
  (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);
const isValueChar = (ch: string) => !/[\s"'`<>]/.test(ch);

/**
 * Values assigned to a credential name. The name is found by its credential word, which may follow
 * any prefix and be followed only by `_`-joined parts (`SECRET_KEY_BASE`, not `secretary_count`);
 * then come `=` or `:`, with optional quotes and spaces, and a value of 12 or more characters that
 * holds a digit, as real ones do. Every search starts from a credential word, so an assignment inside
 * another value is found too. The runs scanned after one word are remembered for the next, so the
 * whole text is read a bounded number of times however its words repeat.
 */
function* credentialValues(text: string): Generator<[number, number]> {
  // The last run of name characters read after a word: `[runFrom, runEnd)`, and the second `_` of
  // its last `__`, which no name may hold.
  let runFrom = -1;
  let runEnd = -1;
  let lastDouble = -1;
  // The separator read after the last name end.
  let sepAt = -1;
  let sepValue = -1;
  // The last value run read: `[valFrom, valEnd)`, its last digit, and how many values it gave.
  let valFrom = -1;
  let valEnd = -1;
  let lastDigit = -1;
  let given = 0;
  // `matchAll` reads a copy of the regex, so the shared one keeps no state between calls.
  for (const m of text.matchAll(CREDENTIAL_WORD)) {
    let e = m.index + m[0].length;
    if (text[e] === '_') {
      if (e < runFrom || e >= runEnd) {
        runFrom = e;
        lastDouble = -1;
        let i = e;
        for (; i < text.length; i++) {
          const c = text.charCodeAt(i);
          if (c === 95) {
            if (text.charCodeAt(i - 1) === 95) lastDouble = i;
          } else if (!isAlnum(c)) break;
        }
        runEnd = i;
      }
      // `_` parts only: none empty, and the name does not end in `_`.
      if (lastDouble > e || text[runEnd - 1] === '_') continue;
      e = runEnd;
    } else if (e < text.length && isAlnum(text.charCodeAt(e))) continue;
    if (e !== sepAt) {
      sepAt = e;
      sepValue = -1;
      let i = e;
      if (text[i] === '"' || text[i] === "'") i++;
      while (isSpace(text[i])) i++;
      if (text[i] === ':' || text[i] === '=') {
        i++;
        while (isSpace(text[i])) i++;
        if (text[i] === '"' || text[i] === "'") i++;
        sepValue = i;
      }
    }
    const v = sepValue;
    if (v < 0) continue;
    if (v < valFrom || v >= valEnd) {
      valFrom = v;
      lastDigit = -1;
      given = 0;
      let i = v;
      for (; i < text.length && isValueChar(text[i]!); i++) {
        const c = text.charCodeAt(i);
        if (c >= 48 && c <= 57) lastDigit = i;
      }
      valEnd = i;
      if (valEnd === v) continue;
    }
    if (valEnd - v < 12 || lastDigit < v) continue;
    if (++given > MAX_PER_VALUE) continue;
    yield [v, valEnd];
  }
}

export const SECRET_PATTERNS: SecretPattern[] = [
  {
    name: 'private key',
    // The header with its END line, or with a base64 body (a key pasted without its END line). A
    // header named in prose has neither. The search for the END line stops at the next header, so many
    // headers without one cannot make it slow.
    re: /-----BEGIN ((?:[A-Z0-9]+ )*)PRIVATE KEY(?: BLOCK)?-----(?:(?:(?!-----BEGIN )[\s\S])*?-----END \1PRIVATE KEY(?: BLOCK)?-----|(?:\s*[A-Za-z0-9+/=]{16,})+)/dg,
    severity: 'error',
  },
  { name: 'AWS access key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/dg, severity: 'error' },
  {
    name: 'AWS secret key',
    re: /aws_secret_access_key\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/dgi,
    severity: 'error',
    group: 1,
  },
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/dg, severity: 'error' },
  { name: 'GitHub token', re: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/dg, severity: 'error' },
  { name: 'GitLab token', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/dg, severity: 'error' },
  { name: 'Slack token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/dg, severity: 'error' },
  {
    name: 'Slack webhook',
    re: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/dg,
    severity: 'error',
  },
  { name: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/dg, severity: 'error' },
  {
    name: 'OpenAI API key',
    // `sk-proj-…`, `sk-svcacct-…`, `sk-admin-…`, or a legacy `sk-` and 32+ letters and digits; real
    // keys hold digits, which a long kebab-case slug such as `sk-learn-…` does not.
    re: /\bsk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{32,}|[A-Za-z0-9]{32,})/dg,
    severity: 'error',
    digit: true,
  },
  { name: 'Stripe key', re: /\b[sr]k_live_[A-Za-z0-9]{20,}/dg, severity: 'error' },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}(?![\w-])/dg, severity: 'error' },
  { name: 'npm token', re: /\bnpm_[A-Za-z0-9]{36}\b/dg, severity: 'error' },
  {
    name: 'JSON Web Token',
    re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/dg,
    severity: 'error',
  },
  {
    name: 'password in a URL',
    re: /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:([^\s/@]+)@[^\s/]+/dgi,
    severity: 'warning',
    group: 1,
  },
  {
    name: 'credential',
    // `SECRET_KEY_BASE=`, `GITHUB_TOKEN=`, `db_password:`, `dbpassword=`, also inside another value
    // (`url=https://x.example/?token=…`, `conn=Server=db;Password=…`). See `credentialValues`.
    severity: 'warning',
    scan: credentialValues,
  },
  {
    name: 'credential',
    // camelCase names in JSON and YAML: `accessToken:`, `clientSecret=`. Case sensitive on purpose.
    re: /(?<=[a-z])(?:Token|Secret|Passw(?:or)?d|ApiKey|AccessKey)["']?\s*[:=]\s*["']?([^\s"'`<>]{12,})/dg,
    severity: 'warning',
    group: 1,
    digit: true,
  },
];

/** Values people write in docs to show the shape of a secret without one. */
const PLACEHOLDER =
  /x{4,}|\*{3,}|\.\.\.|<|>|\$\{|\{\{|%\(|0{8,}|(?:^|[-_.])(?:your|example|sample|dummy|placeholder|changeme|redacted|here)(?=[-_.]|$)/i;

/**
 * A value shaped like a secret that is only an example. Generic credentials accept the loose list;
 * tokens need a marker too long to occur by chance in random text; a key or JWT body is never read
 * for words, only for being empty.
 */
function isPlaceholder(value: string, p: SecretPattern): boolean {
  if (p.name === 'private key') {
    const body = value.replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
    return body.length < 20;
  }
  if (p.name === 'JSON Web Token') return false;
  // Dates and versions (`2026-12-20-release`, `v1.2.3-rc1`) are not passwords.
  if (
    p.name === 'credential' &&
    /^(?:\d{4}-\d{2}-\d{2}|v?\d+(?:\.\d+)+)(?:[-.+][a-z]+\d*)*$/i.test(value)
  )
    return true;
  if (p.severity === 'warning') return PLACEHOLDER.test(value);
  // Words people put in a sample token (`xoxb-your-bot-token-here`) are near impossible by chance.
  // Only as a whole word between separators (`-your-`), in lower case, or AWS's upper-case EXAMPLE:
  // random token text holds `YouR` now and then, but not `-your-`.
  return (
    /EXAMPLE|X{8,}|x{8,}|\*{3,}|\.\.\./.test(value) ||
    /(?:^|[-_])(?:your|here|placeholder|changeme|redacted|dummy)(?=[-_]|$)/.test(value)
  );
}

export const LOCAL_PATH_PATTERNS: RegExp[] = [
  /(?<![\w/.~-])(?:\/Users|\/home|\/root|\/private\/var\/folders|\/var\/folders)\/[^\s`'"<>()[\]{}]+/g,
  /\b[A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/][^\s`'"<>()[\]{}]+/gi,
  /\bfile:\/\/\/?[^\s`'"<>()[\]{}]+/gi,
];

export interface SecretHit {
  name: string;
  severity: 'error' | 'warning';
  /** The secret shown safely: its first four characters, then an ellipsis. */
  redacted: string;
  /** Where the secret itself starts and ends in the text. */
  index: number;
  end: number;
}

/** Where each candidate secret of `p` sits in `text`. */
function* spans(text: string, p: SecretPattern): Generator<[number, number]> {
  if (p.scan) {
    yield* p.scan(text);
    return;
  }
  for (const m of text.matchAll(p.re!)) {
    const span = m.indices?.[p.group ?? 0];
    yield span ? [span[0], span[1]] : [m.index, m.index + m[0].length];
  }
}

export function findSecrets(text: string): SecretHit[] {
  const hits: SecretHit[] = [];
  const covered: [number, number][] = [];
  for (const p of SECRET_PATTERNS) {
    for (const [start, end] of spans(text, p)) {
      const value = text.slice(start, end);
      if (p.digit && !/\d/.test(value)) continue;
      // A more specific pattern already reported this text.
      if (covered.some(([a, b]) => start < b && end > a)) continue;
      // AWS's own documented key is AKIAIOSFODNN7EXAMPLE: placeholders are not secrets at any severity.
      if (isPlaceholder(value, p)) continue;
      covered.push([start, end]);
      hits.push({ name: p.name, severity: p.severity, redacted: redact(value), index: start, end });
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}

export function findLocalPaths(text: string): { path: string; index: number }[] {
  const out: { path: string; index: number }[] = [];
  for (const re of LOCAL_PATH_PATTERNS) {
    for (const m of text.matchAll(re)) {
      // Trailing punctuation belongs to the sentence. Trimmed by hand: `/[.,;:!?]+$/` retries from
      // every mark of a long run.
      let end = m[0].length;
      while (end > 0 && '.,;:!?'.includes(m[0][end - 1]!)) end--;
      out.push({ path: m[0].slice(0, end), index: m.index });
    }
  }
  // `file:///C:/Users/x` also matches as `C:/Users/x` and `/Users/x`: keep the outermost. In order of
  // where they start, a hit is inside an earlier one when it starts before the furthest end so far.
  out.sort((a, b) => a.index - b.index || b.path.length - a.path.length);
  const kept: typeof out = [];
  let reach = -1;
  for (const h of out) {
    if (h.index >= reach) kept.push(h);
    reach = Math.max(reach, h.index + h.path.length);
  }
  return kept;
}

export function redact(value: string): string {
  // A private key keeps its header, so the reader knows what was there, and loses its body.
  if (value.startsWith('-----BEGIN'))
    return value.replace(/^(-----BEGIN [^-]+-----)[\s\S]*/, '$1…');
  return value.length <= 8 ? '…' : `${value.slice(0, 4)}…`;
}

/** `text` with every secret in it replaced by its redacted form. */
export function redactText(text: string): string {
  // Hits never overlap and come in order, so the text is cut once between them.
  const parts: string[] = [];
  let at = 0;
  for (const hit of findSecrets(text)) {
    parts.push(text.slice(at, hit.index), hit.redacted);
    at = hit.end;
  }
  parts.push(text.slice(at));
  return parts.join('');
}
