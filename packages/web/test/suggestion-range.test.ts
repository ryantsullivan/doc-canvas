import { describe, expect, it } from 'vitest';
import { rangeAt } from '../src/features/suggestions/actions';

// Two touching suggestions: a covers 5–10, b covers 10–14.
const a = { id: 'a', from: 5, to: 10 };
const b = { id: 'b', from: 10, to: 14 };
const ranges = [a, b];

describe('rangeAt', () => {
  it('picks the suggestion a selection covers, not the one touching it', () => {
    expect(rangeAt(ranges, 10, 14)).toBe(b);
    expect(rangeAt(ranges, 5, 10)).toBe(a);
    expect(rangeAt(ranges, 8, 12)).toBe(a);
  });

  it('picks the suggestion a cursor sits inside', () => {
    expect(rangeAt(ranges, 7, 7)).toBe(a);
    expect(rangeAt(ranges, 12, 12)).toBe(b);
  });

  it('prefers the suggestion that ends at the cursor, then the one that starts there', () => {
    expect(rangeAt(ranges, 10, 10)).toBe(a);
    expect(rangeAt(ranges, 14, 14)).toBe(b);
    expect(rangeAt(ranges, 5, 5)).toBe(a);
  });

  it('finds nothing away from every suggestion', () => {
    expect(rangeAt(ranges, 2, 2)).toBeUndefined();
    expect(rangeAt(ranges, 1, 5)).toBeUndefined();
    expect(rangeAt(ranges, 14, 20)).toBeUndefined();
  });
});
