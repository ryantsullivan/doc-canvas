import { expect, test } from './studio';

const drawing = (label: string) => `import { Frame, Box } from '@doc-canvas/diagram/kit';
export const width = 720;
export default function Flow() {
  return (
    <Frame title="Sign-up flow" height={120}>
      <Box id="a" x={40} y={40} w={160} h={48} label="${label}" />
    </Frame>
  );
}
`;

test('a diagram that changes on disk is drawn again in the open page', async ({ page, studio }) => {
  await studio.write('docs/flow.md', '# Flow\n\nHow it goes.\n');
  await studio.call('draw', {
    path: 'docs/flow.md',
    id: 'flow',
    title: 'Sign-up flow',
    module: drawing('Sign up'),
  });
  const { summary } = await studio.call('open_doc', { path: 'docs/flow.md' });
  await page.goto(String(summary.url));
  const diagram = page.locator('.dc-prose svg').filter({ hasText: 'Sign up' });
  await expect(diagram).toBeVisible();
  await studio.write('docs/flow.canvas/diagrams/flow.jsx', drawing('Ask for a place'));
  await expect(page.locator('.dc-prose svg').filter({ hasText: 'Ask for a place' })).toBeVisible();
});
