import { Frame, Box, Arrow, Group, route } from '@doc-canvas/diagram/kit';

export const width = 720;

const tools = { x: 24, y: 64, w: 150, h: 64 };
const doc = { x: 285, y: 64, w: 150, h: 64 };
const file = { x: 546, y: 64, w: 150, h: 64 };

export default function Studio() {
  return (
    <Frame height={180} title="Studio: tools, live document and file">
      <Group id="studio" x={8} y={16} w={704} h={148} label="Studio" />
      <Box id="tools" {...tools} label="MCP tools" note="Claude's edits" tone="accent" />
      <Box id="ydoc" {...doc} label="Live document" note="Yjs" />
      <Box id="file" {...file} label="Markdown file" shape="cylinder" />
      <Arrow id="edits" points={route(tools, doc)} label="edits" />
      <Arrow id="writes" points={route(doc, file)} label="writes" />
    </Frame>
  );
}
