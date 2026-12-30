import { errorText } from './util.js';
import { compile } from './compile.js';
import { renderToSvg, type RenderOptions, type Rendered } from './render.js';
import { instantiate, type Runner } from './runtime.js';
import { validate, type Issue } from './validate.js';

export interface Built extends Omit<Rendered, 'issues'> {
  /** Problems from every stage, in the order they were found. A module with any is a staged draft. */
  issues: (Issue | { code: string; message: string; line?: number; column?: number })[];
  stage: 'validate' | 'compile' | 'run' | 'render' | 'done';
}

/** Validate, compile, run and render a module: what the studio does before a diagram shows. */
export function build(source: string, run: Runner, opts: RenderOptions = {}): Built {
  const empty = { svg: '', width: opts.width ?? 0, height: 0, labels: [], anchors: [], notes: [] };
  const v = validate(source);
  if (!v.ok) return { ...empty, ok: false, issues: v.issues, stage: 'validate' };
  let code: string;
  try {
    code = compile(source).code;
  } catch (e) {
    return {
      ...empty,
      ok: false,
      issues: [{ code: 'compile', message: errorText(e) }],
      stage: 'compile',
    };
  }
  let mod;
  try {
    mod = instantiate(code, run);
  } catch (e) {
    return {
      ...empty,
      ok: false,
      issues: [{ code: 'run', message: errorText(e) }],
      stage: 'run',
    };
  }
  // The width is the one the validator read from the source, whatever the module's exports say now.
  const r = renderToSvg({ ...mod, width: v.width! }, opts);
  return { ...r, stage: r.ok ? 'done' : 'render' };
}
