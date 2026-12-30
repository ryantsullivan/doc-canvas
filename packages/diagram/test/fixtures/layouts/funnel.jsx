import { Funnel } from '@doc-canvas/diagram/kit';

export const width = 720;

const stages = [
  { id: 'visits', label: 'Visited the site', value: 48200 },
  { id: 'installs', label: 'Installed the plugin', value: 9640 },
  { id: 'first-doc', label: 'Opened a document', note: 'Within a day', value: 6120 },
  { id: 'diagram', label: 'Drew a diagram', value: 2210 },
  { id: 'weekly', label: 'Weekly users', value: 1480 },
];

export default function Activation() {
  return <Funnel stages={stages} title="Activation funnel" />;
}
