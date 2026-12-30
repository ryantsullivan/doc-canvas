import { Roadmap } from '@doc-canvas/diagram/kit';

export const width = 720;

const lanes = [
  { id: 'editor', label: 'Editor' },
  { id: 'diagrams', label: 'Diagrams' },
  { id: 'platform', label: 'Platform' },
];

const periods = [
  { id: 'q1', label: 'Q1' },
  { id: 'q2', label: 'Q2' },
  { id: 'q3', label: 'Q3' },
  { id: 'q4', label: 'Q4' },
];

const items = [
  { id: 'tables', label: 'Tables', lane: 'editor', start: 'q1', end: 'q1' },
  { id: 'suggest', label: 'Suggested edits', lane: 'editor', start: 'q2', end: 'q3' },
  { id: 'layouts', label: 'Layout helpers', lane: 'diagrams', start: 0, end: 1 },
  { id: 'charts', label: 'Charts from rows', lane: 'diagrams', start: 1, end: 2 },
  { id: 'mermaid', label: 'Mermaid import', lane: 'diagrams', start: 3 },
  { id: 'export', label: 'Export to PDF and Word', lane: 'platform', start: 'q2', end: 'q4' },
];

export default function Plan() {
  return <Roadmap lanes={lanes} periods={periods} items={items} title="Plan for the year" />;
}
