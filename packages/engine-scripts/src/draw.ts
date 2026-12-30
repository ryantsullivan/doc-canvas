/** Runs the module of a diagram, which can be any code. The process is for this one module only. */
import { serve } from './host.js';
import {
  errorText,
  functionRunner,
  instantiate,
  lockCodeGeneration,
  renderToSvg,
  type DiagramModule,
} from '@doc-canvas/diagram/drawing';

// Nothing here is for the module: it cannot ask the canvas for anything.
delete (globalThis as { __host?: unknown }).__host;
lockCodeGeneration();

serve({
  draw({ code, width }: { code: string; width: number }) {
    let module: DiagramModule;
    try {
      module = instantiate(code, functionRunner);
    } catch (error) {
      return { stage: 'run', issues: [{ code: 'run', message: errorText(error) }], svg: '' };
    }
    const { svg, issues } = renderToSvg({ ...module, width });
    return { stage: 'render', issues, svg };
  },
});
