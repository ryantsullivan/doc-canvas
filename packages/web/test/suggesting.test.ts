import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state';
import { Fragment, Slice } from '@tiptap/pm/model';
import {
  acceptSuggestion,
  docSchema,
  listSuggestions,
  parseMarkdown,
  rejectSuggestion,
  serializeMarkdown,
  settleAll,
  type SuggestionMeta,
} from '@doc-canvas/core';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { formatChanges } from '../src/features/suggestions/format';
import { FLUSH_COMPOSITION, trackingPlugin } from '../src/features/suggestions/tracking';

function setup(markdown: string) {
  const schema = docSchema();
  const created: SuggestionMeta[] = [];
  const plugin = trackingPlugin({
    isSuggesting: () => true,
    authorName: () => 'Sam',
    onCreate: (m) => created.push(...m),
  });
  let state = EditorState.create({
    doc: schema.nodeFromJSON(parseMarkdown(markdown).doc),
    plugins: [plugin],
  });
  const apply = (fn: (s: EditorState) => Transaction) => {
    state = state.apply(fn(state));
    // Run the plugin's view update by hand.
    const view = plugin.spec.view!({ state } as never) as { update: (v: unknown) => void };
    view.update({ state });
  };
  const at = (text: string, offset = 0) => {
    let found = -1;
    state.doc.descendants((n, pos) => {
      if (found < 0 && n.isText && n.text!.includes(text)) found = pos + n.text!.indexOf(text);
    });
    return found + offset;
  };
  return {
    get state() {
      return state;
    },
    created,
    apply,
    at,
    md: (mode: 'original' | 'accepted' = 'original') =>
      serializeMarkdown(state.doc.toJSON() as never, { frontmatter: null, suggestions: mode }),
    // Typing one letter at a time, as the keyboard does.
    type(text: string) {
      for (const ch of text) apply((s) => s.tr.insertText(ch));
    },
    backspace() {
      apply((s) => {
        const { from, empty } = s.selection;
        return empty ? s.tr.delete(from - 1, from) : s.tr.deleteSelection();
      });
    },
    del() {
      apply((s) => s.tr.delete(s.selection.from, s.selection.from + 1));
    },
    // An input method composing `text`: ProseMirror tags each step with the composition id.
    compose(text: string, id = 1) {
      for (let i = 1; i <= text.length; i++) {
        apply((s) => {
          const tr = i === 1 ? s.tr : s.tr.delete(s.selection.from - (i - 1), s.selection.from);
          return tr.insertText(i === 1 ? text[0]! : text.slice(0, i)).setMeta('composition', id);
        });
      }
    },
    endComposition() {
      apply((s) => s.tr.setMeta(FLUSH_COMPOSITION, true));
    },
    select(from: number, to = from) {
      apply((s) => s.tr.setSelection(TextSelection.create(s.doc, from, to)));
    },
  };
}

describe('Suggesting mode', () => {
  it('turns typing into one insertion by the person', () => {
    const e = setup('Alpha gamma.\n');
    e.select(e.at(' gamma'));
    e.type(' beta');
    const list = listSuggestions(e.state.doc);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ author: 'Sam', inserted: ' beta', deleted: '' });
    expect(e.md()).toBe('Alpha gamma.\n');
    expect(e.md('accepted')).toBe('Alpha beta gamma.\n');
    expect(e.created.map((m) => m.id)).toEqual([list[0]!.id]);
    expect(e.created[0]).toMatchObject({ author: { kind: 'person', name: 'Sam' }, reason: '' });
  });

  it('removes the person’s own pending insertion on backspace', () => {
    const e = setup('Alpha.\n');
    e.select(e.at('.'));
    e.type(' one');
    e.backspace();
    e.backspace();
    expect(listSuggestions(e.state.doc)[0]).toMatchObject({ inserted: ' o' });
    e.backspace();
    e.backspace();
    expect(listSuggestions(e.state.doc)).toHaveLength(0);
    expect(e.state.doc.textContent).toBe('Alpha.');
  });

  it('marks existing text deleted on backspace and moves the cursor before it', () => {
    const e = setup('Alpha beta.\n');
    e.select(e.at('.'));
    e.backspace();
    e.backspace();
    const list = listSuggestions(e.state.doc);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ deleted: 'ta', inserted: '' });
    expect(e.state.selection.from).toBe(e.at('ta'));
    expect(e.state.doc.textContent).toBe('Alpha beta.');
  });

  it('moves the cursor past text marked by forward delete', () => {
    const e = setup('Alpha beta.\n');
    e.select(e.at('beta'));
    e.del();
    e.del();
    expect(listSuggestions(e.state.doc)[0]).toMatchObject({ deleted: 'be' });
    expect(e.state.selection.from).toBe(e.at('ta'));
  });

  it('replaces a selection with one suggestion', () => {
    const e = setup('Alpha beta gamma.\n');
    e.select(e.at('beta'), e.at('beta', 4));
    e.type('BETA');
    const list = listSuggestions(e.state.doc);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ deleted: 'beta', inserted: 'BETA' });
    expect(e.md('accepted')).toBe('Alpha BETA gamma.\n');
  });

  it('proposes a new paragraph and what is typed in it', () => {
    const e = setup('Alpha beta.\n');
    e.select(e.at(' beta'));
    e.apply((s) => s.tr.split(s.selection.from));
    expect(e.state.doc.childCount).toBe(2);
    e.type('New');
    expect(listSuggestions(e.state.doc)[0]).toMatchObject({
      deleted: ' beta.',
      inserted: 'New beta.',
    });
    expect(e.md()).toBe('Alpha beta.\n');
  });

  it('marks pasted paragraphs as proposed', () => {
    const e = setup('Alpha.\n\nOmega.\n');
    const schema = e.state.schema;
    const p = (t: string) => schema.nodes.paragraph!.create(null, schema.text(t));
    e.select(e.at('.'));
    e.apply((s) => s.tr.replaceSelection(new Slice(Fragment.from([p('One'), p('Two')]), 1, 1)));
    const list = listSuggestions(e.state.doc);
    expect(list).toHaveLength(1);
    expect(list[0]!.inserted).toContain('One');
    expect(list[0]!.inserted).toContain('Two');
    // The paragraph break itself applies directly; the pasted text stays out of the file.
    expect(e.md()).not.toMatch(/One|Two/);
  });

  describe('with an input method', () => {
    it('leaves composing text alone, then tracks it as one insertion when composition ends', () => {
      const e = setup('Alpha gamma.\n');
      e.select(e.at(' gamma'));
      e.compose(' 日本');
      expect(listSuggestions(e.state.doc)).toHaveLength(0);
      expect(e.md()).toBe('Alpha 日本 gamma.\n');
      e.endComposition();
      const list = listSuggestions(e.state.doc);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ author: 'Sam', inserted: ' 日本', deleted: '' });
      expect(e.md()).toBe('Alpha gamma.\n');
      expect(e.md('accepted')).toBe('Alpha 日本 gamma.\n');
      expect(e.created).toHaveLength(1);
    });

    it('tracks the held composition with the next ordinary edit', () => {
      const e = setup('Alpha gamma.\n');
      e.select(e.at(' gamma'));
      e.compose(' ka');
      e.type('!');
      expect(e.md('accepted')).toBe('Alpha ka! gamma.\n');
      expect(e.md()).toBe('Alpha gamma.\n');
      expect(listSuggestions(e.state.doc)).toHaveLength(1);
    });

    it('tracks a composition that replaces a selection as a replacement', () => {
      const e = setup('Alpha gamma.\n');
      e.select(e.at('gamma'), e.at('gamma', 5));
      e.compose('γ');
      e.endComposition();
      const list = listSuggestions(e.state.doc);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ inserted: 'γ', deleted: 'gamma' });
      expect(e.md('accepted')).toBe('Alpha γ.\n');
    });

    it('keeps composing through someone else’s edit, which stays plain', () => {
      const e = setup('Alpha gamma.\n\nOmega.\n');
      e.select(e.at(' gamma'));
      e.compose(' 日');
      // Claude's edit arrives through sync, before and after the composition.
      e.apply((s) => s.tr.insertText('Hi ', 1).setMeta(ySyncPluginKey, {}));
      e.apply((s) => s.tr.insertText('!', e.at('Omega', 5)).setMeta(ySyncPluginKey, {}));
      // The input method rewrites what it has composed so far.
      e.apply((s) => {
        const at = e.at(' 日 gamma');
        return s.tr.insertText(' 日本', at, at + 2).setMeta('composition', 1);
      });
      e.endComposition();
      const list = listSuggestions(e.state.doc);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ inserted: ' 日本', deleted: '' });
      expect(e.md()).toBe('Hi Alpha gamma.\n\nOmega!.\n');
      expect(e.md('accepted')).toBe('Hi Alpha 日本 gamma.\n\nOmega!.\n');
    });

    it('leaves the cursor where the person clicked when the composition ends', () => {
      const e = setup('Alpha gamma.\n\nOmega.\n');
      e.select(e.at(' gamma'));
      e.compose(' ka');
      const there = e.at('Omega', 2);
      e.select(there);
      e.endComposition();
      expect(listSuggestions(e.state.doc)).toHaveLength(1);
      expect(e.state.selection.from).toBe(e.at('Omega', 2));
    });

    it('does nothing on a flush with no held edits', () => {
      const e = setup('Alpha.\n');
      const before = e.state.doc;
      e.endComposition();
      expect(e.state.doc.eq(before)).toBe(true);
    });
  });
});

describe('formatting', () => {
  const select = (d: ReturnType<typeof setup>, text: string) =>
    d.apply((s) =>
      s.tr.setSelection(TextSelection.create(s.doc, d.at(text), d.at(text) + text.length)),
    );
  const mark = (d: ReturnType<typeof setup>, name: string, on = true) =>
    d.apply((s) => {
      const { from, to } = s.selection;
      const type = s.schema.marks[name]!;
      return on ? s.tr.addMark(from, to, type.create()) : s.tr.removeMark(from, to, type);
    });

  it('is proposed, and more of it joins the same suggestion', () => {
    const d = setup('One two three.\n');
    select(d, 'two');
    mark(d, 'bold');
    expect(d.md()).toBe('One two three.\n');
    expect(d.md('accepted')).toBe('One **two** three.\n');
    expect(d.created).toHaveLength(1);
    expect([...formatChanges(d.state.doc).values()]).toEqual(['Make it bold']);
    // The words in their new look stay selected.
    mark(d, 'italic');
    expect(d.md()).toBe('One two three.\n');
    expect(d.md('accepted')).toBe('One **_two_** three.\n');
    expect(listSuggestions(d.state.doc)).toHaveLength(1);
  });

  it('is proposed over words that have looks of their own, and in several blocks', () => {
    const d = setup('One *two* three.\n\nFour.\n');
    d.apply((s) => s.tr.setSelection(TextSelection.create(s.doc, 1, s.doc.content.size - 1)));
    mark(d, 'bold');
    expect(d.md()).toBe('One *two* three.\n\nFour.\n');
    expect(d.md('accepted')).toBe('**One *two* three.**\n\n**Four.**\n');
    expect(listSuggestions(d.state.doc)).toHaveLength(1);
    const e = setup('One **two *three* four** five.\n');
    select(e, 'two');
    e.apply((s) => s.tr.setSelection(TextSelection.create(s.doc, e.at('two'), e.at(' four') + 5)));
    mark(e, 'bold', false);
    expect(e.md()).toBe('One **two *three* four** five.\n');
    expect(e.md('accepted')).toBe('One two *three* four five.\n');
  });

  it('applies at once to words that are only proposed', () => {
    const d = setup('One.\n');
    d.apply((s) => s.tr.setSelection(TextSelection.create(s.doc, d.at('.') + 1)));
    d.type(' Two');
    select(d, 'Two');
    mark(d, 'bold');
    expect(d.md('accepted')).toBe('One. **Two**\n');
    expect(listSuggestions(d.state.doc)).toHaveLength(1);
  });

  it('proposes a heading, and takes it back when rejected', () => {
    const d = setup('One.\n\nPlan\n\nTwo.\n');
    select(d, 'Plan');
    d.apply((s) =>
      s.tr.setBlockType(s.selection.from, s.selection.to, s.schema.nodes.heading!, { level: 2 }),
    );
    expect(d.md()).toBe('One.\n\nPlan\n\nTwo.\n');
    expect(d.md('accepted')).toBe('One.\n\n## Plan\n\nTwo.\n');
    expect([...formatChanges(d.state.doc).values()]).toEqual(['Make it a heading 2']);
    const [s] = listSuggestions(d.state.doc);
    for (const [settle, text] of [
      [acceptSuggestion, 'One.\n\n## Plan\n\nTwo.\n'],
      [rejectSuggestion, 'One.\n\nPlan\n\nTwo.\n'],
    ] as const) {
      const tr = d.state.tr;
      settle(tr, s!.id);
      expect(serializeMarkdown(tr.doc.toJSON() as never, { frontmatter: null })).toBe(text);
    }
  });
});

describe('changes that reach from one kind of block into another', () => {
  const settled = (e: ReturnType<typeof setup>, how: 'accept' | 'reject') => {
    e.apply((s) => {
      const tr = s.tr.setMeta('dc-skip-tracking', true);
      settleAll(tr, how);
      return tr;
    });
    return e.md();
  };
  const LIST = 'Bring these things:\n\n- Milk from the shop\n- Bread and butter\n\nSee you.\n';
  const NOTE = 'Read this first.\n\n> [!NOTE]\n> Doors open at nine.\n\nSee you.\n';
  const TABLE = 'Prices today.\n\n| Item | Cost |\n| ---- | ---- |\n| Tea  | 3    |\n';

  it.each([
    ['a paragraph into a list', LIST, 'these', 'from'],
    ['the start of an item into the next', LIST, 'Milk', ' and'],
    ['the middle of an item into the next', LIST, 'from', ' and'],
    ['a list into a paragraph', LIST, 'and butter', 'you.'],
    ['a paragraph into a callout', NOTE, 'this', 'open'],
    ['a callout into a paragraph', NOTE, 'open', 'you.'],
    ['a paragraph into a table', TABLE, 'today', 'Cost'],
  ])('proposes deleting, typing over and pasting over %s', (_, md, first, last) => {
    for (const words of ['', 'X']) {
      const e = setup(md);
      e.select(e.at(first), e.at(last));
      e.apply((s) => (words ? s.tr.insertText(words) : s.tr.deleteSelection()));
      expect(e.md()).toBe(md);
      expect(listSuggestions(e.state.doc)).toHaveLength(1);
      expect(e.md('accepted')).not.toContain(first);
      if (words) expect(e.md('accepted')).toContain('X');
      expect(settled(e, 'reject')).toBe(md);
    }
  });

  it('proposes a list that is pasted between words', () => {
    const e = setup('Bring these things.\n');
    const list = docSchema().nodeFromJSON(parseMarkdown('- one\n- two\n').doc);
    e.select(e.at('things'));
    e.apply((s) => s.tr.replaceSelection(new Slice(list.content, 0, 0)));
    expect(listSuggestions(e.state.doc)).toEqual([
      expect.objectContaining({ inserted: 'one\ntwo', deleted: '' }),
    ]);
    expect(e.md()).toBe('Bring these\n\nthings.\n');
    expect(settled(e, 'accept')).toBe('Bring these\n\n- one\n- two\n\nthings.\n');
  });

  it('proposes the whole block for a change in code', () => {
    const code = 'Before.\n\n```js\nlet a = 18;\n```\n\nAfter.\n';
    const e = setup(code);
    e.select(e.at('18', 2));
    e.backspace();
    e.backspace();
    e.type('21');
    expect(e.md()).toBe(code);
    expect(listSuggestions(e.state.doc)).toEqual([
      expect.objectContaining({ inserted: 'let a = 21;', deleted: 'let a = 18;' }),
    ]);
    expect(e.created).toHaveLength(1);
    expect(settled(e, 'accept')).toBe(code.replace('18', '21'));
  });
});
