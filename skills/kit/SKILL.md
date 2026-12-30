---
name: kit
description: >-
  Make or tune a brand kit for the doc-canvas canvas: a separate kit plugin (`kit/kit.json` plus
  design token files, fonts and a logo) that restyles the canvas and its exports. Use when the
  person asks to change how the doc-canvas canvas looks, match their team's brand, change its fonts
  or colours, fix its contrast, or types /doc-canvas:kit. Not for styling a web app in the repo.
argument-hint: '[what to change]'
---

# Brand kit

Arguments: `$ARGUMENTS`

The canvas draws everything from design tokens and ships a neutral theme. A brand kit changes token
values only: colours, fonts, radii, a logo. Layout, components and behaviour stay the same, and the
Markdown files never change.

A kit is its own Claude Code plugin with a `kit/` folder, kept in a folder or repo of its own. It
is not part of doc-canvas, and the studio does not read a kit folder from the repo being written. The studio finds every installed kit plugin when it starts, and the person
picks one in the Kit section of the canvas's View menu.
The choice is kept per repo in `.doc-canvas/settings.json`,
which is git-ignored, so each person picks their own theme. The kit plugin's version is the pin: to
move a team to a new kit, publish a new version of the plugin.

## Kit format

> This mirrors `docs/KITS.md` in the shared design package, which owns the format. When that
> changes, change it here.

```text
team-brand/                     the kit plugin
├── .claude-plugin/
│   └── plugin.json             name and version
└── kit/
    ├── kit.json                required; everything else is optional
    ├── tokens/
    │   ├── light.json          colour roles for the light theme
    │   ├── dark.json           colour roles for the dark theme
    │   └── base.json           fonts, sizes, radii and the rest
    ├── fonts/
    │   ├── brand-sans.woff2
    │   └── OFL.txt             the font's licence, beside it
    ├── logo.svg
    ├── icons/                  extra icons, one SVG each
    └── canvases/
        └── doc/                add-ons for the doc canvas only
```

`kit/kit.json`:

```json
{
  "canvasKit": 1,
  "id": "team-brand",
  "label": "Team",
  "version": "1.0.0",
  "tokens": {
    "light": "tokens/light.json",
    "dark": "tokens/dark.json",
    "base": "tokens/base.json"
  },
  "fonts": [
    {
      "family": "Brand Sans",
      "file": "fonts/brand-sans.woff2",
      "weight": "100 900",
      "style": "normal"
    }
  ],
  "logo": "logo.svg"
}
```

- `canvasKit`: always `1`. A canvas ignores a kit whose format version it does not know.
- `id`: lowercase letters, digits and hyphens, starting with a letter or digit, up to 64
  characters. One kit per id: when two are installed, the newer version wins.
- `label`: the name in the View menu's Kit section, up to 80 characters.
- `version`: keep it equal to `version` in `.claude-plugin/plugin.json`, and bump both together.
- `tokens`: up to three DTCG files, `light`, `dark` and `base`. `{}` keeps every neutral token.
- `fonts` (optional): `family`, `file` (a `.woff2`), `weight` (a number, or a range such as
  `"100 900"` for a variable font) and `style` (`"normal"` or `"italic"`).
- `logo` (optional): an SVG shown in the canvas chrome. `icons` (optional): a folder of SVGs.
  `canvases` (optional): add-on folders keyed by canvas name, such as `{ "doc": "canvases/doc" }`.

Every path is relative to `kit.json` and stays inside `kit/`: no absolute paths, URLs, `..`,
backslashes, or names starting with a dot. Other fields are ignored.

### Tokens

A token file lists only what it changes; it is merged over the neutral tokens by path. This light
file changes the accent and nothing else:

```json
{
  "color": {
    "$type": "color",
    "accent": { "$value": "#0b5d4b" },
    "accent-hover": { "$value": "#084a3c" },
    "focus": { "$value": "#0b5d4b" }
  }
}
```

Each path becomes a CSS variable: `color.accent` is `--color-accent`, `font.sans` is `--font-sans`.
A path the canvas does not know merges into nothing, so use only the roles and groups listed here; never guess a name such as `color.primary` or `font.heading`. Write colours as hex or `rgb()` so the contrast check can read them. Values with braces, semicolons,
comments, `url()` or `@import` are dropped from the stylesheet.

Colour roles, the same names in `light.json` and `dark.json`: `canvas`, `surface`,
`surface-raised`, `surface-sunken`, `surface-hover`, `surface-active`, `border`, `border-strong`,
`text`, `text-muted`, `text-faint`, `text-inverse`, `accent`, `accent-hover`, `accent-soft`,
`accent-text`, `focus`, `claude`, `claude-soft`, `claude-text`, `insert`, `insert-soft`, `delete`,
`delete-soft`, `comment`, `comment-active`, `highlight`, `selection`, `danger`, `warning`,
`success`, `callout-note`, `callout-tip`, `callout-important`, `callout-warning`,
`callout-caution`, `chart-1` to `chart-6`, and the code colours `syntax-comment`,
`syntax-keyword`, `syntax-string`, `syntax-number`, `syntax-function`, `syntax-type`, `syntax-attr`,
`syntax-tag`, `syntax-meta`, `syntax-inserted` and `syntax-deleted`.

`base.json` groups: `font` (`sans`, `serif`, `mono`), `size`, `leading`, `measure`, `space`,
`radius`, `shadow`, `duration` and `easing`. To use the kit's fonts, point `font.sans`, `font.serif`
or `font.mono` at the families named in `fonts`, with fallbacks:

```json
{
  "font": { "$type": "fontFamily", "sans": { "$value": ["Brand Sans", "system-ui", "sans-serif"] } }
}
```

Keep what the roles mean. `claude` is Claude's colour, and `insert` and `delete` mark suggestions:
adjust their shade to sit with the palette, but never reuse them for something else.

## Steps

1. Find out where the kit lives. If the person has one, read its `kit/kit.json` and token files.
   Otherwise make a new kit plugin in a folder of its own (ask where, or suggest a sibling folder
   such as `../team-brand`), never inside the doc-canvas plugin. If the repo still has a
   `.doc-canvas-kit/` folder from an early version, the studio no longer reads it: say so and offer
   to turn it into a kit plugin (`name` becomes `id` and `label`, each token list becomes one file,
   and `fonts[].files` becomes one `file` per face). Ask what they want if the arguments do not say: a few colour changes, new fonts, or a whole new look.
2. Make the smallest change that does it. Override a few tokens rather than copying the full set.
   Use the usual Edit and Write tools here; kit files are not docs.
3. Keep light and dark in step. Every colour you change in `light.json` needs a matching value in
   `dark.json`.
4. Check contrast (below) and fix any pair that fails before you finish.
5. Preview (below).
6. Say how the team gets it: publish the kit plugin to the team's plugin marketplace, and each
   person installs it and picks it in the canvas. Publishing is the person's step; do not do it.

## Contrast: WCAG 2.2 AA in light and dark

The canvas runs these checks when it loads a kit and notes any failures beside the kit in the
View menu, though the kit can still be chosen. Check every pair you touched, in both themes, and give the ratios in your summary:

- `text`, `text-muted` and `text-faint` on `surface`, `canvas` and the raised and sunken surfaces:
  at least 4.5:1.
- `accent`, `claude`, `danger`, `warning` and each `callout-*` on `surface`: at least 4.5:1.
- `accent-text` on `accent` and `claude-text` on `claude`: at least 4.5:1.
- `insert` on `insert-soft`, `delete` on `delete-soft`, and `text` on `comment`,
  `comment-active`, `highlight` and `selection`: at least 4.5:1.
- Each `syntax-*` colour on `surface-sunken` (the code block background): at least 4.5:1.
- `focus` on `surface` and `canvas`: at least 3:1.

Work out ratios with the WCAG relative luminance formula, for example in a short `node -e` script;
do not estimate by eye. If a brand colour fails, keep it for large areas or borders and use a darker
or lighter step of it for text.

## Fonts

- Bundle the font files in `kit/fonts/`, with each font's licence file beside it. Nothing is
  fetched at run time: no hosted font links, no CDN, no `@import` from a URL.
- Only fonts whose licence allows shipping them inside software, such as the SIL Open Font License
  or Apache 2.0. Many commercial fonts are licensed per seat or per website; if the brand font is
  one, do not add it. Suggest the closest open-licence font and say why.
- Use `woff2`, one or two families, and only the weights the canvas uses (a variable font covers
  them all).

## Preview

To try a kit before it is installed, start Claude Code with `DOC_CANVAS_KIT_PATH` set to the kit
plugin's folder (or its `kit/` folder) as an absolute path, for example
`DOC_CANVAS_KIT_PATH="$(cd ../team-brand && pwd)" claude`; a relative path is not resolved from the
repo. That
local kit wins over an installed one with the same id and is read again on every request, so after
an edit, reload the canvas page to see it. Pick the kit from the Kit section of the View menu (a
`DOC_CANVAS_KIT_PATH` kit is marked Local), then check a doc
that has headings, a table, a callout, code, a diagram, comments and suggestions, in both light and
dark. Use `look` on a diagram or table block to see it rendered with the new tokens.

An installed kit is read once, when the studio starts: after updating the plugin, restart Claude
Code.
