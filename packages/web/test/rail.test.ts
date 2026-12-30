import { describe, expect, it } from 'vitest';
import { layoutRail } from '../src/features/rail/layout';

const item = (key: string, top: number, height = 50) => ({ key, top, height });

describe('layoutRail', () => {
  it('has cards on one line in the order that they are read', () => {
    const pos = layoutRail([
      { ...item('a', 0), left: 300 },
      { ...item('b', 0), left: 20 },
    ]);
    expect([pos.get('b'), pos.get('a')]).toEqual([0, 58]);
  });

  it('keeps cards at their anchors when there is room', () => {
    const pos = layoutRail([item('a', 0), item('b', 100), item('c', 300)]);
    expect([...pos]).toEqual([
      ['a', 0],
      ['b', 100],
      ['c', 300],
    ]);
  });

  it('pushes overlapping cards down, in anchor order', () => {
    const pos = layoutRail([item('b', 20), item('a', 0), item('c', 30)]);
    expect(pos.get('a')).toBe(0);
    expect(pos.get('b')).toBe(58);
    expect(pos.get('c')).toBe(116);
  });

  it('puts the active card at its anchor and lifts the cards above it', () => {
    const pos = layoutRail([item('a', 100), item('b', 120), item('c', 140)], 'c');
    expect(pos.get('c')).toBe(140);
    expect(pos.get('b')).toBe(82);
    expect(pos.get('a')).toBe(24);
  });

  it('never lifts a card above the top of the rail', () => {
    const pos = layoutRail([item('a', 0), item('b', 10)], 'b');
    expect(pos.get('a')).toBe(0);
    expect(pos.get('b')).toBe(58);
  });
});
