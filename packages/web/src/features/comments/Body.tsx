import type { ReactNode } from 'react';
import { CommentText } from '@canvas/design';
import { parseCommentMarkdown, type Inline } from './markdown';

function render(nodes: Inline[]): ReactNode[] {
  return nodes.map((n, i) => {
    switch (n.t) {
      case 'text':
        return n.v;
      case 'br':
        return <br key={i} />;
      case 'code':
        return <code key={i}>{n.v}</code>;
      case 'strong':
        return <strong key={i}>{render(n.c)}</strong>;
      case 'em':
        return <em key={i}>{render(n.c)}</em>;
      case 'mention':
        return (
          <span key={i} className="dc-mention">
            {n.v}
          </span>
        );
      case 'link':
        return (
          <a key={i} href={n.href} target="_blank" rel="noopener noreferrer nofollow">
            {render(n.c)}
          </a>
        );
    }
  });
}

/** A comment's Markdown, as the safe subset in {@link parseCommentMarkdown}. */
export function CommentBody({ source }: { source: string }) {
  return (
    <CommentText>
      {parseCommentMarkdown(source).map((p, i) => (
        <p key={i}>{render(p)}</p>
      ))}
    </CommentText>
  );
}
