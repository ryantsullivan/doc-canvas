// Diagram modules for the dev server, built with the real pipeline of packages/diagram (validate, a
// throwaway worker per build, label rewrites) like the studio does, but kept in memory per doc.
//
//   POST /__dev/diagram { doc, file, source }  store a module and announce its new rev in the meta
//   GET  /api/doc/diagram ?doc=&file=               DiagramView, as the studio serves it
//   POST /api/doc/diagram/label { path, file, label, text }  rewrite one label, as the studio does
import { createHash } from 'node:crypto';
import { register } from 'node:module';

const src = new URL('../../diagram/src/', import.meta.url);
// The package ships TypeScript sources; this loader compiles them (and only them) with sucrase.
register(new URL('./ts-hooks.mjs', src));
const { buildIsolated } = await import(new URL('./isolate.ts', src).href);
const { setLabel, LabelError } = await import(new URL('./labels.ts', src).href);
const { validate } = await import(new URL('./validate.ts', src).href);
const { mermaidToModule } = await import(new URL('./mermaid.ts', src).href);

/** The latest preview text per code block, so an older one still drawing answers `stale`. */
const latest = new Map();
/** Test hook: extra time, in ms, a Mermaid preview takes when its text contains the key. */
const mermaidDelays = new Map();

function convert(text) {
  try {
    const { source, warnings } = mermaidToModule(text);
    return { ok: true, source, warnings };
  } catch (err) {
    const e = /** @type {{ message?: string, line?: number }} */ (err);
    return {
      ok: false,
      issues: [
        {
          code: 'mermaid',
          message: String(e?.message ?? err),
          ...(e?.line ? { line: e.line } : {}),
        },
      ],
    };
  }
}

/** @type {Map<string, string>} module source by `doc \0 file` */
const modules = new Map();
const key = (doc, file) => `${doc}\0${file}`;
const revOf = (source) => createHash('sha256').update(source).digest('hex').slice(0, 12);

async function render(file, source) {
  const { data, labels: words } = validate(source);
  const built = await buildIsolated(source, { idPrefix: `dc-${file.replace('.', '-')}-` });
  return {
    ok: built.ok,
    svg: built.svg,
    width: built.width,
    height: built.height,
    labels: built.labels,
    anchors: built.anchors,
    ...(data === undefined ? {} : { rows: { csv: data, words: words.map((l) => l.id) } }),
    issues: built.issues.map(({ code, message, line }) => ({
      code,
      message,
      ...(line ? { line } : {}),
    })),
    rev: revOf(source),
  };
}

function mark(ydoc, file, view) {
  const meta = ydoc.getMap('meta');
  const prev = meta.get('diagrams') ?? {};
  const next = { rev: view.rev, ok: view.ok, ...(view.ok ? {} : { issues: view.issues }) };
  meta.set('diagrams', { ...prev, [file]: next });
}

/**
 * The dev server's diagram routes; `docOf(path)` gives the doc's live Y.Doc and `mermaidText(ydoc,
 * bid)` a Mermaid code block's text.
 */
export function diagramRoutes(docOf, readBody, mermaidText) {
  return {
    'POST /__dev/mermaid-delay': async (_url, req) => {
      const { match, ms } = JSON.parse(String(await readBody(req)));
      if (typeof match !== 'string' || !match) return [400, { error: 'match is required' }];
      if (Number(ms) > 0) mermaidDelays.set(match, Number(ms));
      else mermaidDelays.delete(match);
      return [200, { ok: true }];
    },
    'POST /api/doc/mermaid': async (_url, req) => {
      const { text, block } = JSON.parse(String(await readBody(req)));
      if (typeof text !== 'string') return [400, { error: 'The chart text is required.' }];
      if (Buffer.byteLength(text) > 64 * 1024) return [413, { error: 'The chart is over 64 KB.' }];
      if (block) latest.set(block, text);
      const delay = Math.max(
        0,
        ...[...mermaidDelays].filter(([m]) => text.includes(m)).map(([, ms]) => ms),
      );
      if (delay) await new Promise((r) => setTimeout(r, delay));
      const stale = () => block && latest.get(block) !== text;
      const staleAnswer = {
        ok: false,
        svg: '',
        issues: [{ code: 'stale', message: 'A newer version of this chart is being drawn.' }],
        warnings: [],
      };
      if (stale()) return [200, staleAnswer];
      const conv = convert(text);
      if (!conv.ok) return [200, { ok: false, svg: '', issues: conv.issues, warnings: [] }];
      const built = await buildIsolated(conv.source, {
        idPrefix: `dc-m-${revOf(text).slice(0, 8)}-`,
      });
      if (stale()) return [200, staleAnswer];
      return [
        200,
        {
          ok: built.ok,
          svg: built.ok ? built.svg : '',
          issues: built.issues.map(({ code, message, line }) => ({
            code,
            message,
            ...(line ? { line } : {}),
          })),
          warnings: conv.warnings,
        },
      ];
    },
    'POST /api/doc/mermaid/convert': async (_url, req) => {
      const { path: doc, bid, text: seen } = JSON.parse(String(await readBody(req)));
      const text = mermaidText(docOf(doc), bid);
      if (text === null)
        return [409, { error: 'That block is gone or is no longer a Mermaid chart.' }];
      if (typeof seen === 'string' && seen !== text)
        return [409, { error: 'The chart changed while it was converted. Convert again.' }];
      const slow = Math.max(
        0,
        ...[...mermaidDelays].filter(([m]) => text.includes(m)).map(([, ms]) => ms),
      );
      if (slow) await new Promise((r) => setTimeout(r, slow));
      const conv = convert(text);
      if (!conv.ok) return [422, { ok: false, svg: '', issues: conv.issues, warnings: [] }];
      const view = await render('x', conv.source);
      if (!view.ok)
        return [422, { ok: false, svg: '', issues: view.issues, warnings: conv.warnings }];
      const alt = view.labels[0]?.text ?? 'Diagram';
      const base =
        alt
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 40) || 'diagram';
      let id = base;
      for (let n = 2; modules.has(key(doc, id)); n++) id = `${base}-${n}`;
      modules.set(key(doc, id), conv.source);
      const name = doc.split('/').pop().replace(/\.md$/, '');
      return [200, { id, src: `${name}.canvas/diagrams/${id}.svg`, alt }];
    },
    'POST /__dev/diagram': async (_url, req) => {
      const { doc, file, source } = JSON.parse(String(await readBody(req)));
      modules.set(key(doc, file), source);
      const view = await render(file, source);
      mark(docOf(doc), file, view);
      return [200, { rev: view.rev, ok: view.ok, issues: view.issues }];
    },
    'GET /api/doc/diagram': async (url) => {
      const doc = url.searchParams.get('doc') ?? '';
      const file = url.searchParams.get('file') ?? '';
      const source = modules.get(key(doc, file));
      if (source === undefined) return [404, { error: 'That diagram has no module.' }];
      return [200, await render(file, source)];
    },
    'POST /api/doc/diagram/label': async (_url, req) => {
      const { path: doc, file, label, text, before } = JSON.parse(String(await readBody(req)));
      if (typeof label !== 'string' || !label || typeof text !== 'string')
        return [400, { error: 'A label id and its text are required.' }];
      const source = modules.get(key(doc, file));
      if (source === undefined)
        return [404, { error: 'No diagram in that document uses that file.' }];
      let next;
      try {
        next = setLabel(source, label, text, before);
      } catch (err) {
        if (err instanceof LabelError) return [404, { error: err.message }];
        throw err;
      }
      const view = await render(file, next);
      if (!view.ok) return [422, view];
      modules.set(key(doc, file), next);
      mark(docOf(doc), file, view);
      return [200, { rev: view.rev, ok: view.ok }];
    },
    'GET /__dev/diagram': (url) => {
      const source = modules.get(
        key(url.searchParams.get('doc') ?? '', url.searchParams.get('file') ?? ''),
      );
      return source === undefined ? [404, { error: 'No module.' }] : [200, { source }];
    },
  };
}
