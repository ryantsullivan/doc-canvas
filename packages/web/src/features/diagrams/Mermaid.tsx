import { Workflow } from '@canvas/design/icons';
import { Button } from '@canvas/design';
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import {
  findBlock,
  newBlockId,
  ROUTES,
  type MermaidConverted,
  type MermaidPreview,
} from '@doc-canvas/core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSession } from '../../editor/Editor';
import { announce } from '../../lib/announce';
import { clearNotice, notify } from '../../lib/notice';
import { cleanSvg } from './sanitize';
import { fenceLanguage, findLanguage } from '../blocks/languages';

/** Whether a code block's fence language is Mermaid, however it is capitalised. */
export function isMermaid(info: unknown): boolean {
  return findLanguage(fenceLanguage(info))?.id === 'mermaid';
}

/** How long the text must rest before it is drawn again. */
const SETTLE_MS = 400;

type Issue = MermaidPreview['issues'][number];

async function post<T>(url: string, body: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

/**
 * The drawing of a Mermaid code block, under its code: built by the studio (never on this origin)
 * as the person types, and a button that turns the chart into an editable diagram of the doc.
 */
export function MermaidPreviewPane({ editor, node }: { editor: Editor; node: PMNode }) {
  const session = useSession();
  const text = node.textContent;
  const bid = String(node.attrs.bid ?? '');
  const [svg, setSvg] = useState('');
  const [issues, setIssues] = useState<Issue[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [drawing, setDrawing] = useState(false);
  const [converting, setConverting] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!text.trim()) {
      setSvg('');
      setIssues([]);
      setWarnings([]);
      return;
    }
    let live = true;
    let t: ReturnType<typeof setTimeout>;
    let tries = 0;
    let again = false;
    const draw = () => {
      again = false;
      post<MermaidPreview & { error?: string }>(ROUTES.mermaid, {
        text,
        ...(bid ? { block: bid } : {}),
      })
        .then(({ status, body }) => {
          if (!live) return;
          if (status === 413) {
            setSvg('');
            setWarnings([]);
            setIssues([{ code: 'size', message: 'The chart is over 64 KB, so it is not drawn.' }]);
            return;
          }
          if (status !== 200) {
            setSvg('');
            setWarnings([]);
            setIssues([
              {
                code: 'error',
                message: body.error ?? 'The chart could not be drawn. Try again in a moment.',
              },
            ]);
            return;
          }
          const list = Array.isArray(body.issues) ? body.issues : [];
          // A newer request for this block went ahead of this one (perhaps from another window
          // on the doc). This text is still the one shown, so ask again; the last drawing stays.
          if (list.some((i) => i.code === 'stale')) {
            if (++tries < 4) {
              again = true;
              t = setTimeout(draw, SETTLE_MS);
              return;
            }
            setIssues([
              { code: 'busy', message: 'The chart is busy. It is drawn on the next change.' },
            ]);
            return;
          }
          if (body.svg) setSvg(body.svg);
          else if (!body.ok) setSvg('');
          setIssues(list);
          setWarnings(Array.isArray(body.warnings) ? body.warnings : []);
        })
        .catch(() => {
          if (live) setIssues([{ code: 'offline', message: 'The canvas is not answering.' }]);
        })
        .finally(() => {
          if (live && !again) setDrawing(false);
        });
    };
    setDrawing(true);
    t = setTimeout(draw, SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [text, bid]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.replaceChildren();
    const el = svg ? cleanSvg(svg) : null;
    if (!el) return;
    const width = el.getAttribute('width');
    el.removeAttribute('width');
    el.removeAttribute('height');
    el.classList.add('dc-diagram-svg');
    if (width) el.style.maxWidth = `${width}px`;
    host.append(el);
  }, [svg]);

  const convert = async () => {
    if (converting || !bid) return;
    setConverting(true);
    // The chart as the person sees it now. The studio refuses with 409 when its copy differs, and
    // the canvas checks again before the swap, so a line typed meanwhile is never lost.
    const sent = node.textContent;
    try {
      const { status, body } = await post<MermaidConverted & MermaidPreview & { error?: string }>(
        ROUTES.mermaidConvert,
        { path: session.path, bid, text: sent },
      );
      if (status === 422) {
        setIssues(Array.isArray(body.issues) ? body.issues : []);
        notify('The chart does not draw yet, so it was not converted.');
        return;
      }
      if (status !== 200 || !body.id) {
        notify(body.error ?? 'The chart could not be converted. Try again in a moment.');
        return;
      }
      // The canvas makes the change, so the person's undo brings the code block back.
      const hit = findBlock(editor.state.doc, bid);
      const type = editor.schema.nodes.diagram;
      if (!hit || !type) return;
      if (
        hit.node.type.name !== 'codeBlock' ||
        !isMermaid(hit.node.attrs.language) ||
        hit.node.textContent !== sent
      ) {
        notify('The chart changed while it was converted, so it was left as it is. Convert again.');
        return;
      }
      // A new block id of its own: left to the id plugin, the change would not be undoable.
      const diagram = type.create({ id: body.id, src: body.src, alt: body.alt, bid: newBlockId() });
      editor
        .chain()
        .command(({ tr }) => {
          tr.replaceWith(hit.pos, hit.pos + hit.node.nodeSize, diagram);
          return true;
        })
        .setNodeSelection(hit.pos)
        .run();
      clearNotice();
      announce('Converted to a diagram. Undo brings the Mermaid code back.');
    } catch {
      notify('The canvas is not answering. Try again in a moment.');
    } finally {
      setConverting(false);
    }
  };

  const shown = issues.filter((i) => i.code !== 'stale');
  return (
    <div className="dc-mermaid" contentEditable={false} data-drawing={drawing || undefined}>
      <div className="dc-mermaid-bar">
        <span className="dc-mermaid-label">Preview</span>
        {editor.isEditable && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void convert()}
            disabled={converting || !svg}
          >
            <Workflow size={14} aria-hidden="true" />
            Convert to diagram
          </Button>
        )}
      </div>
      <div ref={hostRef} className="dc-diagram-host dc-mermaid-drawing" />
      {!svg && !shown.length && text.trim() && (
        <p className="dc-mermaid-empty">Drawing the chart…</p>
      )}
      {shown.length > 0 && (
        <div className="dc-diagram-issues" role="status">
          <ul>
            {shown.slice(0, 3).map((i, n) => (
              <li key={n}>
                {i.message}
                {i.line ? ` (line ${i.line})` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
      {warnings.length > 0 && shown.length === 0 && (
        <p className="dc-mermaid-warnings">{warnings.join(' ')}</p>
      )}
    </div>
  );
}
