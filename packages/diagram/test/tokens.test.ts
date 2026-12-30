import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TOKENS,
  TOKEN_NAMES,
  TOKEN_PREFIX,
  resolveTokens,
  token,
  tokenCss,
} from '../src/tokens.js';
import { isAllowedColour } from '../src/validate.js';

describe('tokens', () => {
  it('names every token as a CSS variable', () => {
    expect(token('ink')).toBe('var(--dc-diagram-ink)');
    for (const n of TOKEN_NAMES) expect(isAllowedColour(token(n))).toBe(true);
  });

  it('has a value for every token in both themes, and no extras', () => {
    for (const theme of ['light', 'dark'] as const) {
      expect(Object.keys(DEFAULT_TOKENS[theme]).sort()).toEqual([...TOKEN_NAMES].sort());
      for (const n of TOKEN_NAMES) {
        const v = DEFAULT_TOKENS[theme][n];
        if (n.startsWith('font')) expect(v).toMatch(/\w/);
        else expect(v).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });

  it('gives the two themes different colours', () => {
    const colours = TOKEN_NAMES.filter((n) => !n.startsWith('font'));
    for (const n of colours) expect(DEFAULT_TOKENS.dark[n]).not.toBe(DEFAULT_TOKENS.light[n]);
  });
});

describe('words on shades', () => {
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [x, y] = [light(a), light(b)].sort((p, q) => q - p) as [number, number];
    return (x + 0.05) / (y + 0.05);
  };

  it.each(['light', 'dark'] as const)(
    'has layers that can be told apart in the %s theme',
    (theme) => {
      const t = DEFAULT_TOKENS[theme];
      const layers = [t.page, t.ground, t.back, t['ground-deep']];
      for (let i = 1; i < layers.length; i++)
        expect(contrast(layers[i - 1]!, layers[i]!), `layer ${i}`).toBeGreaterThan(1.1);
    },
  );

  it.each(['light', 'dark'] as const)('can be read in the %s theme', (theme) => {
    const t = DEFAULT_TOKENS[theme];
    for (const ground of ['back', 'ground', 'ground-deep', 'accent-light', 'accent-mid'] as const)
      expect(contrast(t.ink, t[ground]), ground).toBeGreaterThan(4.5);
    // The notes in boxes.
    for (const ground of ['back', 'accent-light'] as const)
      expect(contrast(t['ink-muted'], t[ground]), ground).toBeGreaterThan(4.5);
    for (const hue of ['accent', 'warm', 'cold', 'green', 'red'] as const) {
      for (const shade of [`${hue}-light`, `${hue}-mid`] as const)
        expect(contrast(t.ink, t[shade]), shade).toBeGreaterThan(4.5);
      // Words in a colour stand on the page or on the lightest layer.
      for (const ground of ['page', 'ground'] as const)
        expect(contrast(t[`${hue}-ink`], t[ground]), `${hue} on ${ground}`).toBeGreaterThan(4.5);
    }
  });
});

describe('tokenCss', () => {
  const css = tokenCss();

  it('defines every token for light, dark by preference, and dark by attribute', () => {
    const blocks = css.split(/\n(?=@media|:root\[)/);
    expect(blocks).toHaveLength(3);
    const [light, preferDark, forcedDark] = blocks as [string, string, string];
    expect(light.startsWith(':root {')).toBe(true);
    expect(preferDark).toContain('@media (prefers-color-scheme: dark)');
    expect(preferDark).toContain(":root:where(:not([data-theme='light']))");
    expect(forcedDark.startsWith(":root[data-theme='dark'] {")).toBe(true);
    for (const n of TOKEN_NAMES) {
      expect(light).toContain(`  ${TOKEN_PREFIX}${n}: ${DEFAULT_TOKENS.light[n]};`);
      expect(preferDark).toContain(`  ${TOKEN_PREFIX}${n}: ${DEFAULT_TOKENS.dark[n]};`);
      expect(forcedDark).toContain(`  ${TOKEN_PREFIX}${n}: ${DEFAULT_TOKENS.dark[n]};`);
    }
    expect(css.match(/--dc-diagram-[\w-]+:/g)).toHaveLength(TOKEN_NAMES.length * 3);
  });

  it('takes a selector', () => {
    const scoped = tokenCss('.diagram');
    expect(scoped.startsWith('.diagram {')).toBe(true);
    expect(scoped).toContain(".diagram[data-theme='dark'] {");
    expect(scoped).not.toContain(':root');
  });

  it('balances its braces', () => {
    expect(css.split('{').length).toBe(css.split('}').length);
  });
});

describe('resolveTokens', () => {
  const all = TOKEN_NAMES.map((n) => `<g a="${token(n)}"/>`).join('');

  it('resolves every token in each theme', () => {
    for (const theme of ['light', 'dark'] as const) {
      const out = resolveTokens(all, theme);
      expect(out).not.toContain('var(');
      for (const n of TOKEN_NAMES) {
        // Fonts carry no quotes or ampersands, so they appear as they are.
        expect(out).toContain(`a="${DEFAULT_TOKENS[theme][n]}"`);
      }
    }
  });

  it('defaults to light', () => {
    expect(resolveTokens('fill="var(--dc-diagram-ink)"')).toBe(
      `fill="${DEFAULT_TOKENS.light.ink}"`,
    );
  });

  it('takes partial overrides over the light theme', () => {
    expect(
      resolveTokens('a="var(--dc-diagram-ink)" b="var(--dc-diagram-page)"', { ink: '#123456' }),
    ).toBe(`a="#123456" b="${DEFAULT_TOKENS.light.page}"`);
  });

  it('allows spaces inside var()', () => {
    expect(resolveTokens('style="fill: var( --dc-diagram-accent )"', 'dark')).toBe(
      `style="fill: ${DEFAULT_TOKENS.dark.accent}"`,
    );
  });

  it('uses the fallback for unknown variables, and resolves a token fallback too', () => {
    expect(resolveTokens('a="var(--dc-diagram-nope, 3px)"')).toBe('a="3px"');
    expect(resolveTokens('a="var(--other, 1)"')).toBe('a="1"');
    expect(resolveTokens('a="var(--dc-diagram-nope, var(--dc-diagram-line))"', 'dark')).toBe(
      `a="${DEFAULT_TOKENS.dark.line}"`,
    );
    expect(resolveTokens('a="var(--x, rgb(1, 2, 3))"')).toBe('a="rgb(1, 2, 3)"');
  });

  it('prefers the token over its fallback', () => {
    expect(resolveTokens('a="var(--dc-diagram-ink, red)"', 'dark')).toBe(
      `a="${DEFAULT_TOKENS.dark.ink}"`,
    );
  });

  it('leaves a variable with no value and no fallback alone', () => {
    expect(resolveTokens('a="var(--other)" b="var(--dc-diagram-nope)"')).toBe(
      'a="var(--other)" b="var(--dc-diagram-nope)"',
    );
  });

  it('escapes override values for an attribute', () => {
    const out = resolveTokens('font-family="var(--dc-diagram-font)"', {
      font: '"Team Sans" & <x>',
    });
    expect(out).toBe('font-family="&quot;Team Sans&quot; &amp; &lt;x>"');
  });
});
