import { Timeline } from '@doc-canvas/diagram/kit';

export const width = 720;

const events = [
  { id: 'kickoff', label: 'Kick-off', date: 'Jan 8' },
  { id: 'schema', label: 'Schema frozen', date: 'Feb 2', note: 'Round trip green' },
  { id: 'alpha', label: 'Internal alpha', date: 'Mar 15' },
  { id: 'diagrams', label: 'Diagrams land', date: 'Apr 20', note: 'Kit and layouts' },
  { id: 'beta', label: 'Public beta', date: 'Jun 1' },
  { id: 'launch', label: 'Launch', date: 'Sep 9' },
];

export default function Milestones() {
  return <Timeline events={events} title="Milestones this year" />;
}
