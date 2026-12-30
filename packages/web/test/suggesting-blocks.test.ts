import { describe, expect, it } from 'vitest';
import { baseKeymap, splitBlock, setBlockType, wrapIn } from '@tiptap/pm/commands';
import { AllSelection, EditorState, TextSelection, type Command } from '@tiptap/pm/state';
import { liftListItem, sinkListItem, splitListItem, wrapInList } from '@tiptap/pm/schema-list';
import { addColumnAfter, addRowAfter, deleteColumn, deleteRow } from '@tiptap/pm/tables';
import {
  acceptSuggestion,
  docSchema,
  listSuggestions,
  parseMarkdown,
  rejectSuggestion,
  serializeMarkdown,
  settleAll,
} from '@doc-canvas/core';
import { formatChanges } from '../src/features/suggestions/format';
import { refusal, trackingPlugin } from '../src/features/suggestions/tracking';

const schema = docSchema();
const { nodes } = schema;

/** A document in Suggesting mode, with the cursor in it. */
function open(markdown: string) {
  const plugin = trackingPlugin({ isSuggesting: () => true, authorName: () => 'Sam' });
  let state = EditorState.create({
    doc: schema.nodeFromJSON(parseMarkdown(markdown).doc),
    plugins: [plugin],
  });
  const md = (doc: { toJSON(): unknown }, suggestions: 'original' | 'accepted') =>
    serializeMarkdown(doc.toJSON() as never, { frontmatter: null, suggestions });
  const settled = (how: 'accept' | 'reject') => {
    const tr = state.tr;
    settleAll(tr, how);
    tr.doc.check();
    return md(tr.doc, 'original');
  };
  const page = {
    get state() {
      return state;
    },
    set state(next) {
      state = next;
    },
    /** Puts the cursor `offset` into some words, or selects up to the end of others. */
    at(text: string, offset = 0, until?: string) {
      const find = (words: string) => {
        let found = -1;
        state.doc.descendants((n, pos) => {
          if (found < 0 && n.isText && n.text!.includes(words))
            found = pos + n.text!.indexOf(words);
        });
        return found;
      };
      const from = find(text) + offset;
      const to = until ? find(until) + until.length : from;
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
      return page;
    },
    run(command: Command) {
      expect(command(state, (tr) => (state = state.apply(tr)))).toBe(true);
      state.doc.check();
      return page;
    },
    type(text: string) {
      state = state.apply(state.tr.insertText(text));
      return page;
    },
    /** What the cards of the suggestions say. */
    says: () => [...formatChanges(state.doc).values()],
    count: () => listSuggestions(state.doc).length,
    /** The document as it was, and as it is with what was suggested. */
    both: () => [settled('reject'), settled('accept')],
    before: () => state.doc.textBetween(0, state.selection.from, '|', '*'),
  };
  return page;
}

describe('a change to the blocks while suggesting', () => {
  it('is a split', () => {
    const page = open('One two three.\n\nLast.\n').at('three').run(splitBlock);
    expect(page.says()).toEqual(['Start a new paragraph here']);
    expect(page.count()).toBe(1);
    expect(page.both()).toEqual([
      'One two three.\n\nLast.\n',
      'One two \n\nthree.\n\nLast.\n'.replace('two \n', 'two\n'),
    ]);
    expect(page.before()).toBe('One two three.|');
    // More words go into what is proposed, and the split is taken back by joining it again.
    const joined = page.run(baseKeymap.Backspace!);
    expect(joined.count()).toBe(0);
    expect(joined.both()[1]).toBe('One two three.\n\nLast.\n');
    expect(joined.before()).toBe('One two ');
  });

  it('is a split over selected words', () => {
    const page = open('One two three.\n').at('two', 0, 'two ').run(splitBlock);
    expect(page.both()).toEqual(['One two three.\n', 'One\n\nthree.\n']);
    expect(page.count()).toBe(1);
  });

  it('is nothing for a blank paragraph', () => {
    const page = open('One.\n').at('One.', 4).run(splitBlock);
    expect(page.count()).toBe(0);
    page.type('Two.');
    expect(page.count()).toBe(1);
    expect(page.both()).toEqual(['One.\n', 'One.\n\nTwo.\n']);
  });

  it('is two paragraphs that become one', () => {
    const page = open('One.\n\nTwo **bold**.\n\nThree.\n').at('Two').run(baseKeymap.Backspace!);
    expect(page.count()).toBe(1);
    expect(page.both()).toEqual([
      'One.\n\nTwo **bold**.\n\nThree.\n',
      'One.Two **bold**.\n\nThree.\n',
    ]);
    expect(page.before()).toBe('One.');
    expect(page.says()).toEqual(['Join it to the text before']);
  });

  it('is a list made of paragraphs, with the same words selected', () => {
    const page = open('One.\n\nTwo.\n\nThree.\n').at('One', 0, 'Two.');
    page.run(wrapInList(nodes.bulletList!));
    expect(page.says()).toEqual(['Make it a bulleted list']);
    expect(page.count()).toBe(1);
    expect(page.both()).toEqual(['One.\n\nTwo.\n\nThree.\n', '- One.\n- Two.\n\nThree.\n']);
    const { from, to } = page.state.selection;
    expect(page.state.doc.textBetween(from, to, '|')).toBe('One.|Two.');
  });

  it('is an item that is split, indented and taken out of its list', () => {
    const list = '- One\n- Two words\n- Three\n';
    const split = open(list).at('words').run(splitListItem(nodes.listItem!));
    expect(split.both()).toEqual([list, '- One\n- Two\n- words\n- Three\n']);
    expect(split.says()).toEqual(['Start a new item here']);
    const sunk = open(list).at('Two').run(sinkListItem(nodes.listItem!));
    expect(sunk.both()).toEqual([list, '- One\n  - Two words\n- Three\n']);
    expect(sunk.says()).toEqual(['Indent it']);
    // What it now stands under stays as it is, also in a list of its own.
    expect(listSuggestions(sunk.state.doc)[0]).toMatchObject({ deleted: 'Two words' });
    const deep = open('- One\n  - In\n- Two\n').at('Two').run(sinkListItem(nodes.listItem!));
    expect(deep.both()[1]).toBe('- One\n  - In\n  - Two\n');
    expect(listSuggestions(deep.state.doc)[0]).toMatchObject({ deleted: 'Two' });
    const out = open('- One\n  - In\n').at('In').run(liftListItem(nodes.listItem!));
    expect(out.both()).toEqual(['- One\n  - In\n', '- One\n- In\n']);
    expect(out.says()).toEqual(['Move it out a level']);
    const lifted = open(list).at('Two').run(liftListItem(nodes.listItem!));
    expect(lifted.both()).toEqual([list, '- One\n\nTwo words\n\n- Three\n']);
    expect(lifted.count()).toBe(1);
  });

  it('leaves the list alone that a paragraph joins', () => {
    const page = open('- One\n\nTwo\n').at('Two');
    const { $from } = page.state.selection;
    const list = page.state.doc.child(0);
    const item = nodes.listItem!.create(null, $from.parent);
    const tr = page.state.tr.replaceWith(0, page.state.doc.content.size, [
      list.copy(list.content.addToEnd(item)),
    ]);
    page.state = page.state.apply(tr);
    expect(page.both()[1]).toBe('- One\n- Two\n');
  });

  it('is a quote', () => {
    const page = open('One.\n\nTwo.\n').at('Two').run(wrapIn(nodes.blockquote!));
    expect(page.both()).toEqual(['One.\n\nTwo.\n', 'One.\n\n> Two.\n']);
    expect(page.says()).toEqual(['Make it a quote']);
  });

  it('is a checked box, which goes back and forth in what is proposed', () => {
    const page = open('- [ ] Ask\n- [ ] Tell\n').at('Ask');
    const check: Command = (state, dispatch) => {
      const { $from } = state.selection;
      const item = $from.node(-1);
      const attrs = { ...item.attrs, checked: !item.attrs.checked };
      dispatch?.(state.tr.setNodeMarkup($from.before(-1), undefined, attrs));
      return true;
    };
    page.run(check);
    expect(page.count()).toBe(1);
    expect(page.both()).toEqual(['- [ ] Ask\n- [ ] Tell\n', '- [x] Ask\n- [ ] Tell\n']);
    expect(page.says()).toEqual(['Check it off']);
    page.run(check);
    expect(page.count()).toBe(1);
    expect(page.both()[1]).toBe('- [ ] Ask\n- [ ] Tell\n');
  });

  it('is a table’s column, and a row with words in it', () => {
    const table = '| A | B |\n| - | - |\n| 1 | 2 |\n';
    const wider = open(table).at('B').run(addColumnAfter);
    expect(wider.both()).toEqual([table, '| A | B |   |\n| - | - | - |\n| 1 | 2 |   |\n']);
    const narrow = open(table).at('B').run(deleteColumn);
    expect(narrow.both()).toEqual([table, '| A |\n| - |\n| 1 |\n']);
    expect(narrow.says()).toEqual(['Remove a column']);
    const shorter = open(table).at('1').run(deleteRow);
    expect(shorter.both()).toEqual([table, '| A | B |\n| - | - |\n']);
    const longer = open(table).at('1').run(addRowAfter);
    expect(longer.count()).toBe(0);
  });

  it('is the width of a picture, once however often it changes', () => {
    const page = open('![A](a.png)\n\nWords.\n');
    const size = (width: number) => {
      const at = page.state.doc.child(0);
      page.state = page.state.apply(
        page.state.tr.setNodeMarkup(0, undefined, { ...at.attrs, width }),
      );
    };
    size(300);
    size(200);
    expect(page.count()).toBe(1);
    const [before, after] = page.both();
    expect(before).toBe('![A](a.png)\n\nWords.\n');
    expect(after).toContain('200');
    expect(after).not.toContain('300');
    expect(page.says()).toEqual(['Change the width of the picture']);
  });

  it('is refused where a suggestion waits, and a split moves it along', () => {
    const page = open('One two three.\n').at('three', 0, 'three');
    const other = trackingPlugin({ isSuggesting: () => true, authorName: () => 'Dana' });
    const theirs = EditorState.create({ doc: page.state.doc, plugins: [other] });
    const at = page.state.selection;
    page.state = page.state.reconfigure({ plugins: [] });
    const doc = theirs.apply(theirs.tr.insertText('four', at.from, at.to)).doc;
    const mine = EditorState.create({ doc, plugins: page.state.plugins });
    const inIt = mine.apply(mine.tr.setSelection(TextSelection.create(doc, 5)));
    wrapIn(nodes.blockquote!)(inIt, (tr) => expect(refusal(tr, 'Sam')).toContain('open sugg'));
    splitBlock(inIt, (tr) => {
      expect(refusal(tr, 'Sam')).toBeNull();
      expect(listSuggestions(tr.doc)).toHaveLength(1);
    });
  });

  it('keeps what stands beside it when it is settled by itself', () => {
    const page = open('One two.\n\nThree four.\n')
      .at('two')
      .run(splitBlock)
      .at('four')
      .run(splitBlock);
    const [first, second] = listSuggestions(page.state.doc);
    const tr = page.state.tr;
    acceptSuggestion(tr, second!.id);
    rejectSuggestion(tr, first!.id);
    expect(serializeMarkdown(tr.doc.toJSON() as never, { frontmatter: null })).toBe(
      'One two.\n\nThree\n\nfour.\n',
    );
  });

  it('is nothing for all words made the paragraphs that they are', () => {
    const page = open('One.\n\nTwo.\n');
    page.state = page.state.apply(page.state.tr.setSelection(new AllSelection(page.state.doc)));
    setBlockType(nodes.paragraph!)(page.state, (tr) => (page.state = page.state.apply(tr)));
    expect(page.count()).toBe(0);
  });
});
