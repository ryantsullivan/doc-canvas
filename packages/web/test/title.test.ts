import { describe, expect, it } from 'vitest';
import { difference } from '../src/app/title';

describe('what differs between two titles', () => {
  it('is the least that has to change', () => {
    expect(difference('Spring fair', 'Summer fair')).toEqual({ from: 1, cut: 5 });
    expect(difference('Plan', 'Plan two')).toEqual({ from: 4, cut: 0 });
    expect(difference('aa', 'a')).toEqual({ from: 1, cut: 0 });
  });
  it('never cuts a character in half', () => {
    expect(difference('📅 Plan', '📈 Plan')).toEqual({ from: 0, cut: 5 });
    expect(difference('a 📅', 'a 📈')).toEqual({ from: 2, cut: 0 });
  });
});
