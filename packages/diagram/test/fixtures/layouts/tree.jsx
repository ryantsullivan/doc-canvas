import { Tree } from '@doc-canvas/diagram/kit';

export const width = 720;

const root = {
  id: 'product',
  label: 'Product team',
  children: [
    {
      id: 'design',
      label: 'Design',
      children: [
        { id: 'research', label: 'Research' },
        { id: 'system', label: 'Design system' },
      ],
    },
    {
      id: 'engineering',
      label: 'Engineering',
      note: 'Twelve people',
      children: [
        { id: 'web', label: 'Web' },
        { id: 'platform', label: 'Platform' },
        { id: 'mobile', label: 'Mobile' },
      ],
    },
    { id: 'data', label: 'Data', children: [{ id: 'analytics', label: 'Analytics' }] },
  ],
};

export default function Team() {
  return <Tree root={root} title="How the product team is organised" />;
}
