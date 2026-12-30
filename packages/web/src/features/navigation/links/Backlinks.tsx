import { useEffect, useState } from 'react';
import { CornerDownRight } from '@canvas/design/icons';
import { ROUTES, parseMarkdown, textOf } from '@doc-canvas/core';
import { useSession } from '../../../editor/Editor';
import { docHref, isPlainClick, navigate } from '../../workspace/navigate';

interface Backlink {
  path: string;
  title: string;
  text: string;
}

/** A line of Markdown as the words it shows. */
function wordsOf(line: string): string {
  try {
    return (
      textOf(parseMarkdown(line.replace(/\[\^[^\]]+\]/g, '')).doc)
        .replace(/\s+/g, ' ')
        .trim() || line
    );
  } catch {
    return line;
  }
}

/** "Linked from": the docs in the repo that link to this one, at the end of the page. */
export function Backlinks() {
  const { path } = useSession();
  const [links, setLinks] = useState<Backlink[]>([]);

  useEffect(() => {
    let live = true;
    const load = () =>
      fetch(`${ROUTES.backlinks}?doc=${encodeURIComponent(path)}`)
        .then((r) => (r.ok ? (r.json() as Promise<{ backlinks: Backlink[] }>) : { backlinks: [] }))
        .then((b) => live && setLinks(b.backlinks))
        .catch(() => {});
    void load();
    // Other docs change while this one is open; look again when the person comes back to the tab.
    const onVisible = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [path]);

  if (!links.length) return null;
  return (
    <section className="dc-backlinks" aria-labelledby="dc-backlinks-heading">
      <h2 id="dc-backlinks-heading" className="dc-backlinks-heading">
        Linked from
      </h2>
      <ul>
        {links.map((l) => (
          <li key={l.path}>
            <a
              href={docHref(l.path)}
              onClick={(e) => {
                if (!isPlainClick(e)) return;
                e.preventDefault();
                navigate(docHref(l.path));
              }}
            >
              <span className="dc-backlink-title">{l.title}</span>
              <span className="dc-backlink-path">{l.path}</span>
            </a>
            {l.text && (
              <p className="dc-backlink-text">
                <CornerDownRight size={13} aria-hidden="true" />
                <span>{wordsOf(l.text)}</span>
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
