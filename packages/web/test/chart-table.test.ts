import { expect, it } from 'vitest';
import { keptColumns, pasteUnder } from '../src/features/charts/table';

it('keeps the columns that are still there, also one with a comma in its name', () => {
  expect(keptColumns('Hot, now,b', ['w', 'Hot, now', 'b'])).toBe('Hot, now,b');
  expect(keptColumns('a,gone,B', ['a', 'b'])).toBe('a,B');
});

it('leaves the names of other columns out of rows that are pasted', () => {
  const cells = [
    ['Name', 'Amount'],
    ['A', '1'],
  ];
  const pasted = [
    ['Item', 'Cost ($)'],
    ['C', '7'],
    ['D', '8'],
  ];
  expect(pasteUnder(cells, pasted, 1, 0)).toEqual([['Name', 'Amount'], ...pasted.slice(1)]);
  expect(pasteUnder(cells, pasted.slice(1), 1, 0)).toHaveLength(3);
});
