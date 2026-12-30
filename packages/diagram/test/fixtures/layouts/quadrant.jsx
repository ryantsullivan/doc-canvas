import { Quadrant } from '@doc-canvas/diagram/kit';

export const width = 720;

const xAxis = { id: 'effort', label: 'Effort' };
const yAxis = { id: 'impact', label: 'Impact' };

const quadrants = [
  { id: 'big-bets', label: 'Big bets', note: 'Plan with care' },
  { id: 'quick-wins', label: 'Quick wins', note: 'Do these first' },
  { id: 'money-pits', label: 'Money pits' },
  { id: 'fill-ins', label: 'Fill-ins' },
];

const items = [
  { id: 'search', label: 'Search across documents', x: 0.72, y: 0.82 },
  { id: 'export', label: 'Export to PDF', x: 0.3, y: 0.7 },
  { id: 'themes', label: 'Dark theme', x: 0.2, y: 0.3 },
  { id: 'mermaid', label: 'Mermaid import', x: 0.58, y: 0.62 },
  { id: 'comments', label: 'Threaded comments', x: 0.62, y: 0.66 },
  { id: 'offline', label: 'Offline mode', x: 0.85, y: 0.25 },
];

export default function Priorities() {
  return (
    <Quadrant
      xAxis={xAxis}
      yAxis={yAxis}
      quadrants={quadrants}
      items={items}
      title="Impact against effort"
    />
  );
}
