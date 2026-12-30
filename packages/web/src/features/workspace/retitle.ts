import { Editor, type AnyExtension, type Node } from '@tiptap/core';
import { canvasExtensions } from '../../editor/extensions';
import { DocSession } from '../../lib/session';
import { localUser } from '../../lib/user';
import { hasSuggestedTitle, renameDoc } from '../../app/title';

/** Pictures are not loaded for a page that nobody sees. */
const unseen = (extension: AnyExtension): AnyExtension =>
  extension.name === 'image'
    ? (extension as Node).extend({ renderHTML: () => ['img'] })
    : extension;

/** How long the studio has to open the doc, and then to take the title, in ms. */
const PATIENCE = 8000;

/**
 * Gives a doc another title from the home page, as its own page does: it is opened out of sight, so what
 * others are writing in it, its comments and its formatting stay as they are.
 */
export async function retitle(path: string, title: string): Promise<void> {
  const session = new DocSession(path, () => {});
  try {
    await opened(session);
    if (session.getMeta('conflict'))
      throw new Error('This document has a git conflict. Open it and choose what stays first.');
    const editor = new Editor({
      extensions: canvasExtensions(session, localUser()).map(unseen),
      element: document.createElement('div'),
    });
    try {
      if (hasSuggestedTitle(editor.state.doc))
        throw new Error(
          'The title has a suggestion that is still open. Open the document and accept or reject it first.',
        );
      renameDoc(editor, session, title, { direct: true });
    } finally {
      editor.destroy();
    }
    await within(session.acknowledged());
  } finally {
    session.destroy();
  }
}

const late = () => new Error('The canvas is not answering. Try again in a moment.');

function within(work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout>;
  const tooLate = new Promise<void>((_, reject) => {
    timer = setTimeout(() => reject(late()), PATIENCE);
  });
  return Promise.race([work, tooLate]).finally(() => clearTimeout(timer));
}

function opened(session: DocSession): Promise<void> {
  let stop = () => {};
  const answer = new Promise<void>((resolve, reject) => {
    const look = () => {
      const { synced, missing, problem } = session.getSnapshot();
      if (!synced && !missing) return;
      if (synced) resolve();
      else reject(new Error(problem ?? 'This document is not there any more.'));
    };
    stop = session.subscribe(look);
    look();
  });
  return within(answer).finally(() => stop());
}
