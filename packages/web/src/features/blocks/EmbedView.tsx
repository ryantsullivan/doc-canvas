import { LiveBlock } from '@canvas/design';
import { AppWindow, Link } from '@canvas/design/icons';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { ROUTES } from '@doc-canvas/core';
import { useEffect, useState } from 'react';
import { useConnection } from '../../lib/useSession';
import { useFrameBase } from '../../lib/workspace';
import { fileUrl } from './paths';
import { BlockBar } from './BlockBar';
import { CardHead } from './placeholders';

const MIN_HEIGHT = 80;
const MAX_HEIGHT = 2000;

/** What an embed's `src` points at. */
export function embedTarget(
  docPath: string,
  src: string,
): { kind: 'repo'; path: string } | { kind: 'web'; url: URL } | { kind: 'none' } {
  if (!src) return { kind: 'none' };
  if (/^[a-z][a-z\d+.-]*:/i.test(src)) {
    try {
      const url = new URL(src);
      return url.protocol === 'https:' ? { kind: 'web', url } : { kind: 'none' };
    } catch {
      return { kind: 'none' };
    }
  }
  const resolved = fileUrl(docPath, src);
  if (!resolved.startsWith(ROUTES.files)) return { kind: 'none' };
  // fileUrl encodes each segment for a URL; the path here is plain, and encoded once where it is used.
  const path = resolved
    .slice(ROUTES.files.length)
    .split('/')
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    })
    .join('/');
  return { kind: 'repo', path };
}

/** What the files of the other canvases are called. */
const CALLED: Record<string, string> = {
  deck: 'deck',
  sheet: 'workbook',
  design: 'design',
  board: 'board',
  motion: 'clip',
  doc: 'document',
};

/**
 * An HTML page in the doc, run in a sandboxed frame on the studio's second origin: scripts may run,
 * but the page can never reach the canvas, its cookies or the repo beyond what it is served. A web
 * address is shown as a link, never framed. With a `kind`, it is a live part of another canvas's file.
 */
export function embedView(docPath: string) {
  return function EmbedView({ node, selected, editor, updateAttributes }: ReactNodeViewProps) {
    const frame = useFrameBase();
    const a = node.attrs as Record<string, unknown>;
    const src = String(a.src ?? '');
    const html = String(a.html ?? '');
    const title = String(a.title ?? '');
    const bid = String(a.bid ?? '');
    const height = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Number(a.height) || 360));
    const target = embedTarget(docPath, src);
    const loadKey = useSettledKey(`${src}:${hashOf(html)}`, useConnection().status === 'connected');

    const kind = String(a.kind ?? '');
    if (kind) {
      // As in links, a path that starts with / is from the project's folder.
      const file = src.startsWith('/') ? embedTarget('', src.replace(/^\/+/, '')) : target;
      const path = file.kind === 'repo' ? file.path : src;
      return (
        <NodeViewWrapper
          as="div"
          className="dc-live"
          data-selected={selected || undefined}
          data-drag-handle=""
        >
          <LiveBlock
            block={{ kind, src: path, view: String(a.view ?? '') || undefined }}
            height={height}
            title={title || undefined}
            what={CALLED[kind] ?? 'file'}
            onUpdate={(view) => updateAttributes({ view })}
          />
          {selected && editor.isEditable && <BlockBar editor={editor} name="Live block" />}
        </NodeViewWrapper>
      );
    }

    let body;
    if (target.kind === 'web') {
      body = (
        <>
          <CardHead
            icon={<AppWindow size={16} aria-hidden="true" />}
            kind="Web page"
            title={title || target.url.host}
          />
          <a
            className="dc-embed-link"
            href={target.url.href}
            target="_blank"
            rel="noopener noreferrer"
            contentEditable={false}
          >
            Open {target.url.host}
            <span className="dc-sr-only"> (opens in a new tab)</span>
            <Link size={14} aria-hidden="true" />
          </a>
        </>
      );
    } else if (frame === undefined || loadKey === null) {
      body = <div className="dc-embed-frame" style={{ height }} aria-hidden="true" />;
    } else if (frame === null || (target.kind === 'none' && (src || !html))) {
      body = (
        <CardHead
          icon={<AppWindow size={16} aria-hidden="true" />}
          kind="Embedded page"
          title={title || src || 'Untitled page'}
          meta={
            frame === null
              ? 'Embedded pages show when the canvas runs with its frame server.'
              : 'Only pages in the project or inline HTML can be shown here.'
          }
        />
      );
    } else {
      const url =
        target.kind === 'repo'
          ? `${frame}/repo/${target.path.split('/').map(encodeURIComponent).join('/')}`
          : `${frame}/block?doc=${encodeURIComponent(docPath)}&bid=${encodeURIComponent(bid)}`;
      body = (
        <iframe
          className="dc-embed-frame"
          src={url}
          title={title || 'Embedded page'}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          loading="lazy"
          style={{ height }}
          // Inline HTML is served from the studio's copy of the doc: reload once an edit has had
          // time to reach it.
          key={loadKey ?? 'first'}
        />
      );
    }

    return (
      <NodeViewWrapper
        as="figure"
        className="dc-card dc-embed"
        data-selected={selected || undefined}
        data-drag-handle=""
      >
        {body}
        {selected && editor.isEditable && <BlockBar editor={editor} name="Embed" />}
      </NodeViewWrapper>
    );
  };
}

/** How long an edit to an embed waits before the frame loads it, so the studio has it first. */
const SETTLE_MS = 400;

/**
 * `key` once it has stayed the same for a moment while connected; null before the first one. A
 * new or edited block reaches the studio over the live connection, which can be a moment behind
 * the frame's own request.
 */
function useSettledKey(key: string, connected: boolean): string | null {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    if (!connected || key === settled) return;
    const t = setTimeout(() => setSettled(key), SETTLE_MS);
    return () => clearTimeout(t);
  }, [key, connected, settled]);
  return settled;
}

function hashOf(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  return h;
}
