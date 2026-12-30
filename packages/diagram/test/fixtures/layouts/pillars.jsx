import { Pillars } from '@doc-canvas/diagram/kit';

export const width = 720;

const roof = { id: 'vision', label: 'Documents people and Claude edit together' };

const pillars = [
  {
    id: 'live',
    label: 'Live editing',
    items: [
      { id: 'yjs', label: 'Shared Yjs documents' },
      { id: 'presence', label: 'Presence and cursors' },
    ],
  },
  {
    id: 'plain',
    label: 'Plain files',
    note: 'Markdown in the repo',
    items: [
      { id: 'roundtrip', label: 'Lossless round trip' },
      { id: 'sidecars', label: 'Sidecar files for comments' },
      { id: 'git', label: 'Readable diffs' },
    ],
  },
  {
    id: 'visuals',
    label: 'Diagrams and charts',
    items: [
      { id: 'kit', label: 'Layout helpers' },
      { id: 'look', label: 'Checked by eye' },
    ],
  },
];

const base = { id: 'local', label: 'Runs locally, nothing fetched at run time' };

export default function Strategy() {
  return <Pillars roof={roof} pillars={pillars} base={base} title="Product pillars" />;
}
