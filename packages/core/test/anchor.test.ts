import { describe, expect, it } from 'vitest';
import { Node } from '@tiptap/pm/model';
import {
  docSchema,
  findAnchor,
  indexText,
  makeAnchor,
  parseMarkdown,
  OBJECT_CHAR,
} from '../src/index.js';

describe('indexText', () => {
  it('maps every text character to its document position', () => {
    const { doc } = parseMarkdown('# Title\n\nSome **bold** text.[^1]\n\n- item\n\n[^1]: Note.\n');
    const pm = Node.fromJSON(docSchema(), doc);
    const { text, positions } = indexText(doc);
    expect(text).toBe(`Title\nSome bold text.${OBJECT_CHAR}\nitem\nNote.`);
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      if (ch === '\n') continue;
      const pos = positions[i]!;
      const actual = ch === OBJECT_CHAR ? '' : pm.textBetween(pos, pos + 1);
      if (ch !== OBJECT_CHAR) expect(actual).toBe(ch);
      else expect(pm.nodeAt(pos)?.type.name).toBe('footnoteRef');
    }
  });
});

describe('an empty block', () => {
  it('has no character, and the text after it keeps its position', () => {
    const { doc } = parseMarkdown('| a |\n| - |\n\nAfter\n');
    const table = doc.content![0]!;
    table.content!.push({ type: 'tableRow' });
    const { text, positions } = indexText(doc);
    expect(text).toBe('a\nAfter');
    const pm = Node.fromJSON(docSchema(), doc);
    expect(pm.textBetween(positions[2]!, positions[2]! + 5)).toBe('After');
  });
});

describe('anchors', () => {
  it('never have half an emoji', () => {
    const text = '😀'.repeat(20) + '.x.' + '😀'.repeat(20);
    const from = text.indexOf('x');
    const anchor = makeAnchor(text, from, from + 1);
    expect(anchor.prefix).toBe('😀'.repeat(15) + '.');
    expect(anchor.suffix).toBe('.' + '😀'.repeat(15));
  });

  const text = 'The fox jumps. The fox sleeps. The fox runs.';

  it('finds the occurrence whose context matches', () => {
    const from = text.indexOf('fox sleeps');
    const a = makeAnchor(text, from, from + 3);
    expect(findAnchor(text, a)).toEqual({ from, to: from + 3 });
  });

  it('survives edits around the anchor', () => {
    const from = text.indexOf('fox runs');
    const a = makeAnchor(text, from, from + 3);
    const edited = 'Intro. ' + text.replace('sleeps', 'naps');
    expect(findAnchor(edited, a)).toEqual({
      from: edited.indexOf('fox runs'),
      to: edited.indexOf('fox runs') + 3,
    });
  });

  it('returns null when the quote is gone', () => {
    expect(findAnchor('Nothing here.', { quote: 'fox', prefix: '', suffix: '' })).toBeNull();
  });

  it('finds an insertion point by its surroundings', () => {
    const a = makeAnchor(text, 14, 14);
    expect(findAnchor(text, a)).toEqual({ from: 14, to: 14 });
  });
});
