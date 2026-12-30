import { Frame, Box, Arrow, route } from '@doc-canvas/diagram/kit';

export const width = 720;

const doors = { x: 16, y: 72, w: 148, h: 64 };
const desk = { x: 286, y: 16, w: 148, h: 64 };
const floor = { x: 286, y: 128, w: 148, h: 64 };
const close = { x: 556, y: 72, w: 148, h: 64 };

export default function LateEvening() {
  return (
    <Frame height={208} title="A late evening, from open doors to closing">
      <Box id="doors" {...doors} label="Doors stay open" note="from 17:00" tone="accent" />
      <Box id="desk" {...desk} label="Desk" note="loans and questions" />
      <Box id="floor" {...floor} label="Floor" note="study tables" />
      <Box id="close" {...close} label="Closing round" note="at 19:45" />
      <Arrow id="to-desk" points={route(doors, desk)} />
      <Arrow id="to-floor" points={route(doors, floor)} />
      <Arrow id="desk-close" points={route(desk, close)} />
      <Arrow id="floor-close" points={route(floor, close)} />
    </Frame>
  );
}
