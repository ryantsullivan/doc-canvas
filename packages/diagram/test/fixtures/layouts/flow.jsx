import { Flow } from '@doc-canvas/diagram/kit';

export const width = 720;

const nodes = [
  { id: 'request', label: 'Request arrives', shape: 'pill' },
  { id: 'auth', label: 'Check the session', note: 'Cookie or token' },
  { id: 'valid', label: 'Valid?', shape: 'diamond' },
  { id: 'render', label: 'Render the page', tone: 'accent' },
  { id: 'login', label: 'Send to sign in' },
  { id: 'cache', label: 'Page cache', shape: 'cylinder' },
  { id: 'done', label: 'Response sent', shape: 'pill', tone: 'strong' },
];

const edges = [
  { from: 'request', to: 'auth' },
  { from: 'auth', to: 'valid' },
  { from: 'valid', to: 'render', id: 'yes', label: 'yes' },
  { from: 'valid', to: 'login', id: 'no', label: 'no' },
  { from: 'render', to: 'cache', dashed: true },
  { from: 'render', to: 'done' },
  { from: 'login', to: 'done' },
];

export default function RequestFlow() {
  return <Flow nodes={nodes} edges={edges} direction="right" title="How a request is served" />;
}
