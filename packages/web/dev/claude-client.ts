// A stand-in for Claude in development and end-to-end tests. Loaded through Vite's SSR loader by the
// dev server. Claude is its own Yjs client, as it is in the program: a separate Y.Doc kept in sync with
// the room's doc through updates, with its own awareness, whose updates are relayed to the room so
// every page sees Claude's caret, working passage and status line.
//
//   POST /__dev/claude/presence { doc, status?, from?, to?, clear? }
//     `from` and `to` are quoted strings in the doc: the working passage runs from the start of
//     `from` to the end of `to` (or of `from`), and Claude's caret sits at its end.
//   POST /__dev/claude/insert { doc, after, text, stream? }
//     Claude types `text` right after the quoted string `after`; `stream` types it word by word.
import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { Y_KEYS, type PresenceState } from '@doc-canvas/core';

interface RoomLike {
  doc: Y.Doc;
  awareness: Awareness;
}

const ORIGIN = 'dev-claude-client';
const CLAUDE_COLOR = '#a35230';
const CLAUDE_EDIT = 'dev-claude-edit';

export class ClaudeClient {
  readonly doc = new Y.Doc();
  readonly awareness: Awareness;
  /** Claude's own edits, undone one tool call at a time, as the program does. */
  readonly undo: Y.UndoManager;
  private readonly offRoom: () => void;

  constructor(readonly room: RoomLike) {
    Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(room.doc), ORIGIN);
    const fromRoom = (update: Uint8Array, origin: unknown) => {
      if (origin !== ORIGIN) Y.applyUpdate(this.doc, update, ORIGIN);
    };
    room.doc.on('update', fromRoom);
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== ORIGIN) Y.applyUpdate(room.doc, update, ORIGIN);
    });
    this.awareness = new Awareness(this.doc);
    this.awareness.setLocalState(null);
    this.awareness.on(
      'update',
      ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) => {
        const changed = [...added, ...updated, ...removed];
        applyAwarenessUpdate(
          room.awareness,
          encodeAwarenessUpdate(this.awareness, changed),
          ORIGIN,
        );
      },
    );
    this.offRoom = () => room.doc.off('update', fromRoom);
    this.undo = new Y.UndoManager(this.fragment, { trackedOrigins: new Set([CLAUDE_EDIT]) });
    this.undo.on('stack-item-added', () => this.count());
    this.undo.on('stack-item-popped', () => this.count());
  }

  private count(): void {
    this.doc.getMap(Y_KEYS.META).set('claudeUndo', this.undo.undoStack.length);
  }

  /** Undoes Claude's last edit; returns whether there was one, and how many remain. */
  undoLast(): { undone: boolean; remaining: number } {
    const undone = !!this.undo.undo();
    this.count();
    return { undone, remaining: this.undo.undoStack.length };
  }

  /** Brings back the last edit that was undone. */
  redoLast(): { undone: boolean; remaining: number } {
    const undone = !!this.undo.redo();
    return { undone, remaining: this.undo.undoStack.length };
  }

  get fragment(): Y.XmlFragment {
    return this.doc.getXmlFragment(Y_KEYS.FRAGMENT);
  }

  private publish(patch: Partial<PresenceState> & { cursor?: unknown }): void {
    const current = (this.awareness.getLocalState() ?? {}) as Record<string, unknown>;
    this.awareness.setLocalState({
      ...current,
      user: { name: 'AI', kind: 'claude', color: CLAUDE_COLOR },
      ...patch,
    });
  }

  presence(opts: { status?: string; from?: string; to?: string; clear?: boolean }): void {
    if (opts.clear) {
      this.awareness.setLocalState(null);
      return;
    }
    let working: PresenceState['working'] = null;
    let cursor: unknown = null;
    if (opts.from) {
      const start = findText(this.fragment, opts.from);
      if (!start) throw new Error(`Text not found: ${opts.from}`);
      const end = opts.to ? findText(this.fragment, opts.to) : start;
      if (!end) throw new Error(`Text not found: ${opts.to ?? ''}`);
      const endIndex = end.index + (opts.to ?? opts.from).length;
      const anchor = rel(start.text, start.index);
      const head = rel(end.text, endIndex, -1);
      working = { anchor, head };
      cursor = { anchor: head, head };
    }
    this.publish({ status: opts.status ?? '', working, cursor });
  }

  async insert(opts: { after: string; text: string; stream?: boolean }): Promise<void> {
    const at = findText(this.fragment, opts.after);
    if (!at) throw new Error(`Text not found: ${opts.after}`);
    // Where the next chunk goes, kept as a relative position: the person may undo Claude's earlier
    // chunks, or type, while the rest is still streaming.
    let next = Y.createRelativePositionFromTypeIndex(at.text, at.index + opts.after.length);
    const chunks = opts.stream ? (opts.text.match(/\s*\S+/g) ?? [opts.text]) : [opts.text];
    // One tool call is one undo step, however many chunks it streams in.
    this.undo.stopCapturing();
    for (const chunk of chunks) {
      const abs = Y.createAbsolutePositionFromRelativePosition(next, this.doc);
      if (!abs || abs.type !== at.text) break;
      let index = abs.index;
      this.doc.transact(() => at.text.insert(index, chunk), CLAUDE_EDIT);
      index += chunk.length;
      next = Y.createRelativePositionFromTypeIndex(at.text, index, -1);
      const caret = rel(at.text, index, -1);
      this.publish({ cursor: { anchor: caret, head: caret } });
      if (opts.stream) await new Promise((r) => setTimeout(r, 60));
    }
    this.undo.stopCapturing();
  }

  destroy(): void {
    this.awareness.setLocalState(null);
    this.awareness.destroy();
    this.offRoom();
    this.doc.destroy();
  }
}

/** `assoc` -1 keeps an end position with the character before it, as the end of a passage should. */
function rel(text: Y.XmlText, index: number, assoc = 0): unknown {
  return Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index, assoc));
}

/** The first text node holding `needle`, and where in it. */
function findText(
  parent: Y.XmlFragment | Y.XmlElement,
  needle: string,
): { text: Y.XmlText; index: number } | null {
  for (const child of parent.toArray()) {
    if (child instanceof Y.XmlText) {
      const plain = (child.toDelta() as { insert: unknown }[])
        .map((d) => (typeof d.insert === 'string' ? d.insert : '\uFFFC'))
        .join('');
      const index = plain.indexOf(needle);
      if (index >= 0) return { text: child, index };
    } else if (child instanceof Y.XmlElement) {
      const found = findText(child, needle);
      if (found) return found;
    }
  }
  return null;
}

const clients = new WeakMap<RoomLike, ClaudeClient>();

/** Claude's client for a room, created on first use. */
export function claudeFor(room: RoomLike): ClaudeClient {
  let c = clients.get(room);
  if (!c) {
    c = new ClaudeClient(room);
    clients.set(room, c);
  }
  return c;
}

/** Closes Claude's client when its room is replaced. */
export function releaseClaude(room: RoomLike | undefined): void {
  if (!room) return;
  const client = clients.get(room);
  if (!client) return;
  client.destroy();
  clients.delete(room);
  // Its undo stack goes with it, as when the studio replaces a doc's content.
  room.doc.getMap(Y_KEYS.META).set('claudeUndo', 0);
}
