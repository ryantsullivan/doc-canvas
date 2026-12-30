import { expect, test } from 'vitest';
import { plainAddress } from '../src/app/address';

const page = 'http://127.0.0.1:4417/k/doc/';

test('a link of the shared engine loses its token and the kind of its document', () => {
  expect(plainAddress(`${page}?token=abc&doc=doc%3Anotes%2Fa.md`)).toBe(`${page}?doc=notes%2Fa.md`);
  expect(plainAddress(`${page}?token=abc`)).toBe(page);
});

test('an address that is plain already stays exactly as it is', () => {
  for (const href of [page, `${page}?doc=notes/a%20b.md#part-2`, `${page}?doc=x%2Fdoc%3Aa.md`])
    expect(plainAddress(href)).toBe(href);
});

test('the heading that a link leads to is kept', () => {
  expect(plainAddress(`${page}?doc=doc%3Aa.md#part-2`)).toBe(`${page}?doc=a.md#part-2`);
});
