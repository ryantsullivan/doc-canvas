import { describe, expect, it } from 'vitest';
import { frontmatterField, withTitle } from '../src/index';

const title = (frontmatter: string | null) => frontmatterField(frontmatter, 'title');

describe('the title in front matter', () => {
  it('is read with or without quotes', () => {
    expect(title('title: Plan for spring  \nowner: Sam')).toBe('Plan for spring');
    expect(title('title: "A \\"big\\" plan: two"')).toBe('A "big" plan: two');
    expect(title("title: 'It''s on'")).toBe("It's on");
    expect(title('title:\nowner: Sam')).toBeNull();
    expect(title(null)).toBeNull();
  });
  it('is left alone where it goes on over more lines', () => {
    for (const fm of ['title: >\n  A long title', 'title: |-\n  Two', 'title: Plan\n  goes on']) {
      expect(title(fm)).toBeNull();
      expect(withTitle(fm, 'New')).toBe(fm);
    }
  });
  it('is written so that it reads back the same', () => {
    for (const words of [
      'Plan',
      'Plan: part 2',
      'yes',
      '2026',
      'A "b" #c',
      '- x',
      "It's $& on",
      'Été',
    ])
      expect(title(withTitle('a: 1\ntitle: Old\nb: 2', words)), words).toBe(words);
    expect(withTitle('a: 1\ntitle: Old\nb: 2', 'yes')).toBe('a: 1\ntitle: "yes"\nb: 2');
    expect(withTitle('title: Old', 'New plan')).toBe('title: New plan');
  });
});
