import { ToolbarButton } from '@canvas/design';
import { ChartColumn, PencilLine } from '@canvas/design/icons';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { ROUTES } from '@doc-canvas/core';
import { chartFromBlock, type ChartResult } from '@doc-canvas/diagram/chart';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { runCommand } from '../../lib/commands';
import { useConnection } from '../../lib/useSession';
import { BlockBar } from '../blocks/BlockBar';
import { fileUrl } from '../blocks/paths';
import { CardHead } from '../blocks/placeholders';
import { cleanSvg } from '../diagrams/sanitize';

/** The width charts are drawn at; the SVG scales down with the page. */
const CHART_WIDTH = 720;

type Source =
  | { kind: 'inline' }
  | { kind: 'loading' }
  | { kind: 'file'; text: string }
  | { kind: 'missing'; message: string };

/** How often a chart re-reads its data file while the page is visible. */
const RECHECK_MS = 5000;

/**
 * The CSV a chart's `src` names, read through the studio's file route (and only that route, so a
 * doc can never make the page fetch from elsewhere). It is read again while the page is visible and
 * when the window regains focus, so an edit to the file on disk shows without a reload.
 */
function useCsvFile(docPath: string, src: string): Source {
  const connected = useConnection().status === 'connected';
  const [state, setState] = useState<{ src: string; source: Source }>({
    src,
    source: src ? { kind: 'loading' } : { kind: 'inline' },
  });
  useEffect(() => {
    if (!src) {
      setState({ src, source: { kind: 'inline' } });
      return;
    }
    const url = fileUrl(docPath, src);
    if (!url.startsWith(ROUTES.files)) {
      setState({
        src,
        source: { kind: 'missing', message: 'A chart reads its data from a file in the project.' },
      });
      return;
    }
    let live = true;
    // A new file starts from nothing: the last file's rows are never shown for it.
    setState((prev) => (prev.src === src ? prev : { src, source: { kind: 'loading' } }));
    const read = () =>
      fetch(url, { cache: 'no-store' })
        .then(async (res) => {
          if (!res.ok) throw new Error(String(res.status));
          const text = await res.text();
          if (!live) return;
          setState((prev) =>
            prev.src === src && prev.source.kind === 'file' && prev.source.text === text
              ? prev
              : { src, source: { kind: 'file', text } },
          );
        })
        .catch(() => {
          if (!live) return;
          // While offline the last rows of this same file stay; anything else says it is unreadable.
          setState((prev) =>
            prev.src === src && prev.source.kind === 'file' && !navigator.onLine
              ? prev
              : {
                  src,
                  source: { kind: 'missing', message: `The data file ${src} could not be read.` },
                },
          );
        });
    void read();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void read();
    }, RECHECK_MS);
    addEventListener('focus', read);
    return () => {
      live = false;
      clearInterval(timer);
      removeEventListener('focus', read);
    };
  }, [docPath, src, connected]);
  return state.src === src ? state.source : src ? { kind: 'loading' } : { kind: 'inline' };
}

interface Tip {
  text: string;
  left: number;
  top: number;
}

/**
 * A chart from CSV rows: drawn in the page with the diagram package's chart kit (data only, no module
 * code), in the page's colours. Each bar, point or slice shows its value on hover or focus.
 */
export function chartView(docPath: string) {
  return function ChartView({ node, selected, editor }: ReactNodeViewProps) {
    const a = node.attrs as Record<string, string>;
    const source = useCsvFile(docPath, a.src ?? '');
    const result: ChartResult | null = useMemo(() => {
      if (source.kind === 'loading' || source.kind === 'missing') return null;
      try {
        return chartFromBlock(a, source.kind === 'file' ? source.text : undefined, {
          width: CHART_WIDTH,
        });
      } catch {
        return null;
      }
    }, [source, a]);

    const hostRef = useRef<HTMLDivElement>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const [tip, setTip] = useState<Tip | null>(null);

    useLayoutEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      host.replaceChildren();
      setTip(null);
      if (!result?.svg) return;
      const svg = cleanSvg(result.svg);
      if (!svg) return;
      svg.removeAttribute('width');
      svg.removeAttribute('height');
      svg.classList.add('dc-diagram-svg');
      svg.style.maxWidth = `${result.width}px`;
      const marks = svg.querySelectorAll('[data-value]');
      if (marks.length) {
        // The marks are read one by one, so the chart is a group of them rather than one image.
        svg.setAttribute('role', 'group');
        for (const mark of marks) {
          const title = mark.querySelector(':scope > title');
          const text = title?.textContent?.trim() || '';
          // The page shows its own tip; the browser's would double it.
          title?.remove();
          if (!text) continue;
          mark.setAttribute('data-tip', text);
          mark.setAttribute('role', 'img');
          mark.setAttribute('aria-label', text);
        }
      }
      host.append(svg);
    }, [result]);

    // Marks take focus only while the chart is selected, so the page keeps one tab stop for it.
    useEffect(() => {
      for (const mark of hostRef.current?.querySelectorAll('[data-tip]') ?? []) {
        if (selected) mark.setAttribute('tabindex', '0');
        else mark.removeAttribute('tabindex');
      }
    }, [result, selected]);

    const show = (target: EventTarget | null) => {
      const mark = target instanceof Element ? target.closest('[data-tip]') : null;
      const stage = stageRef.current;
      if (!mark || !stage || !hostRef.current?.contains(mark)) return setTip(null);
      const r = mark.getBoundingClientRect();
      const s = stage.getBoundingClientRect();
      setTip({
        text: String(mark.getAttribute('data-tip')),
        left: r.left - s.left + r.width / 2,
        top: r.top - s.top,
      });
    };

    const issues = result
      ? result.issues
      : source.kind === 'missing'
        ? [{ code: 'data', message: source.message }]
        : [];

    let body;
    if (result?.svg) {
      body = (
        <div
          ref={stageRef}
          className="dc-chart-stage"
          onMouseOver={(e) => show(e.target)}
          onMouseLeave={() => setTip(null)}
          onFocus={(e) => show(e.target)}
          onBlur={() => setTip(null)}
        >
          <div ref={hostRef} className="dc-diagram-host" />
          {tip && (
            <div
              className="dc-chart-tip"
              role="presentation"
              style={{ left: tip.left, top: tip.top }}
            >
              {tip.text}
            </div>
          )}
        </div>
      );
    } else {
      body = (
        <CardHead
          icon={<ChartColumn size={16} aria-hidden="true" />}
          kind="Chart"
          title={a.title || 'Untitled chart'}
          meta={source.kind === 'loading' ? 'Reading the data…' : undefined}
        />
      );
    }

    return (
      <NodeViewWrapper
        as="figure"
        className="dc-card dc-chart"
        data-selected={selected || undefined}
        data-drag-handle=""
        onDoubleClick={() => editor.isEditable && runCommand('chart.edit', editor)}
        contentEditable={false}
      >
        {body}
        {selected && editor.isEditable && (
          <BlockBar editor={editor} name="Chart">
            <ToolbarButton label="Edit chart" wide onClick={() => runCommand('chart.edit', editor)}>
              <PencilLine size={15} strokeWidth={2} aria-hidden="true" />
              <span>Edit chart</span>
            </ToolbarButton>
          </BlockBar>
        )}
        {issues.length > 0 && (
          <div className="dc-diagram-issues" role="status">
            <ul>
              {issues.slice(0, 3).map((i, n) => (
                <li key={n}>{i.message}</li>
              ))}
            </ul>
          </div>
        )}
      </NodeViewWrapper>
    );
  };
}
