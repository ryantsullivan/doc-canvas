import type { ReactNode } from 'react';

/** The head of a block card (a chart, diagram or page that cannot be drawn yet): icon, kind, title. */
export function CardHead({
  icon,
  kind,
  title,
  meta,
}: {
  icon: ReactNode;
  kind: string;
  title: string;
  meta?: string;
}) {
  return (
    <figcaption className="dc-card-head">
      <span className="dc-card-icon">{icon}</span>
      <span className="dc-card-text">
        <span className="dc-card-kind">{kind}</span>
        {title && <span className="dc-card-title">{title}</span>}
        {meta && <span className="dc-card-meta">{meta}</span>}
      </span>
    </figcaption>
  );
}
