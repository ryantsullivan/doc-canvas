import { Architecture } from '@doc-canvas/diagram/kit';

export const width = 720;

const tiers = [
  {
    id: 'clients',
    label: 'Clients',
    items: [
      { id: 'browser', label: 'Browser canvas' },
      { id: 'cli', label: 'Claude Code', note: 'MCP over stdio' },
    ],
  },
  {
    id: 'studio',
    label: 'Studio process',
    items: [
      { id: 'http', label: 'HTTP and WebSocket' },
      { id: 'mcp', label: 'MCP tools' },
      { id: 'ydoc', label: 'Live documents', tone: 'accent' },
    ],
  },
  {
    id: 'storage',
    label: 'Repository',
    items: [
      { id: 'markdown', label: 'Markdown files', shape: 'cylinder' },
      { id: 'sidecar', label: 'Sidecar files' },
    ],
  },
];

const links = [
  { from: 'browser', to: 'http', id: 'sync', label: 'sync' },
  { from: 'cli', to: 'mcp' },
  { from: 'http', to: 'ydoc' },
  { from: 'ydoc', to: 'markdown', id: 'writes', label: 'writes' },
  { from: 'ydoc', to: 'sidecar' },
];

export default function System() {
  return <Architecture tiers={tiers} links={links} title="Studio architecture" />;
}
