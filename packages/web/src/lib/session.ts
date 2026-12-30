import type { Editor } from '@tiptap/core';
import { readVarUint8Array, type Decoder } from 'lib0/decoding';
import { createEncoder, toUint8Array, writeVarUint } from 'lib0/encoding';
import { writeSyncStep1 } from 'y-protocols/sync';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { ROUTES, Y_KEYS, docKey, type DocMeta, type PresenceState } from '@doc-canvas/core';
import { SavedCopy, carryOver } from './carryOver';
import { earlierSteps } from './earlierSteps';
import { undoManagerOf, type PageStep } from './pageSteps';
import { localUser } from './user';

/** How the shared engine closes the socket of a page whose copy is another session's. */
const ANOTHER_SESSIONS = 4409;
/** The kind of message that carries a document, in the protocol of the socket. */
const SYNC_MESSAGE = 0;
/** The kind that says whether all is in the file: 1, or 0 while a change waits (`saves=1` asks for it). */
const SAVES_MESSAGE = 100;

export type ConnectionStatus = 'connecting' | 'connected' | 'offline';

export interface SessionSnapshot {
  status: ConnectionStatus;
  /** True once the first full sync with the studio has finished. */
  synced: boolean;
  /** True when the page holds edits the studio does not have (offline typing) or cannot save. */
  hasUnsyncedEdits: boolean;
  /** True while the studio has a change that is not in the file yet, or the page made one just now. */
  waitsForSave: boolean;
  /**
   * True when there is no such document (the link is old, or the file was moved or deleted), or one that
   * cannot be opened.
   */
  missing: boolean;
  /** Why the document cannot be opened: from the start (`missing`), or again after the studio stopped. */
  problem: string | null;
}

/**
 * One open document: the local Y.Doc, its WebSocket link to the studio and the Yjs awareness that
 * carries presence. The Y.Doc outlives a lost connection, so text typed offline is kept and merged
 * when the studio is back. When another studio serves the page by then, a new session takes over.
 */
export class DocSession {
  readonly ydoc = new Y.Doc();
  readonly provider: WebsocketProvider;
  readonly meta: Y.Map<unknown>;
  /** The editor that shows this document. */
  editor: Editor | null = null;
  /** What the person did in the session before, the last first, that undo goes on with. */
  earlier: PageStep[] = [];
  private snapshot: SessionSnapshot = {
    status: 'connecting',
    synced: false,
    hasUnsyncedEdits: false,
    waitsForSave: false,
    missing: false,
    problem: null,
  };
  private listeners = new Set<() => void>();
  private saved: SavedCopy | null = null;
  private successor: DocSession | null = null;

  /**
   * `onReplaced` gets the session that takes this one's place when another studio serves the page now.
   * That one has all that was typed here, and this one ends when it returns.
   */
  constructor(
    readonly path: string,
    public onReplaced: (next: DocSession) => void,
  ) {
    const base = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
    // y-websocket builds `${server}/${room}?params`; the room is the route so the URL is `/ws?doc=`.
    this.provider = new WebsocketProvider(base, ROUTES.ws.slice(1), this.ydoc, {
      params: { doc: docKey(path), saves: '1' },
      maxBackoffTime: 4000,
      disableBc: true,
    });
    this.provider.messageHandlers[SAVES_MESSAGE] = (_encoder: unknown, decoder: Decoder) =>
      this.set({ waitsForSave: readVarUint8Array(decoder)[0] !== 1 });
    this.meta = this.ydoc.getMap(Y_KEYS.META);
    const user = localUser();
    const presence: PresenceState = {
      user: { name: user.name, color: user.color, kind: 'person' },
    };
    this.provider.awareness.setLocalStateField('user', presence.user);

    this.provider.on('status', ({ status }) => {
      if (status === 'disconnected') {
        if (this.saved) this.saved.pause();
        // Only a part of the document may have come, with no word of whose copy it is.
        else this.provider.params.life = 'unfinished';
      }
      // A studio that has another copy of the document takes the connection too, and ends it at once.
      if (status === 'connected' && this.saved) return;
      this.set({
        status:
          status === 'connected'
            ? 'connected'
            : status === 'connecting' && !this.snapshot.synced && this.snapshot.status !== 'offline'
              ? 'connecting'
              : 'offline',
      });
    });
    this.provider.on('connection-error', () => void this.checkMissing());
    this.provider.on('sync', (synced: boolean) => {
      if (!synced) return;
      // Said on the next connection: the engine lets in only a page that has its own copy.
      const life = this.ydoc.getMap('engine').get('life');
      if (typeof life === 'string') this.provider.params.life = life;
      if (this.saved) this.saved.resume();
      else this.saved = new SavedCopy(this.ydoc);
      this.set({
        status: 'connected',
        synced: true,
        hasUnsyncedEdits: this.isNotUtf8 && this.snapshot.hasUnsyncedEdits,
        problem: null,
      });
    });
    this.provider.on('closed', ({ code }: { code: number }) => {
      if (code === ANOTHER_SESSIONS) this.replace();
    });
    this.ydoc.on('update', (_update: Uint8Array, origin: unknown) => {
      if (origin === this.provider) return;
      if (this.snapshot.status !== 'connected' || this.isNotUtf8)
        this.set({ hasUnsyncedEdits: true });
      // Until the studio says that it is in the file.
      this.set({ waitsForSave: true });
    });
    this.meta.observe((event, { origin }) => {
      // The file is UTF-8 again, so the studio saves what it has.
      if (origin === this.provider && event.keysChanged.has('notUtf8') && !this.isNotUtf8)
        this.set({ hasUnsyncedEdits: false });
    });
  }

  private get isNotUtf8(): boolean {
    return this.meta.get('notUtf8') === true;
  }

  get fragment(): Y.XmlFragment {
    return this.ydoc.getXmlFragment(Y_KEYS.FRAGMENT);
  }

  getMeta<K extends keyof DocMeta>(key: K): DocMeta[K] | undefined {
    return this.meta.get(key) as DocMeta[K] | undefined;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): SessionSnapshot => this.snapshot;

  /**
   * A browser does not say why a socket was refused. When the doc never opened and the studio says
   * there is no such document, trying again would go on for ever.
   */
  private async checkMissing(): Promise<void> {
    if (this.snapshot.missing) return;
    const url = `${ROUTES.docExists}?doc=${encodeURIComponent(this.path)}`;
    const answer = await fetch(url, { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<{ exists: boolean; problem?: string }>) : null))
      .catch(() => null);
    if (this.snapshot.status === 'connected') return;
    // The studio is not there at all.
    if (!answer) return this.set({ status: 'offline' });
    if (this.snapshot.synced) return this.set({ problem: answer.problem ?? null });
    if (answer.exists && !answer.problem) return;
    this.provider.disconnect();
    this.set({ missing: true, problem: answer.problem ?? null });
  }

  /** Resolves once the studio has all that was changed here. */
  async acknowledged(): Promise<void> {
    const encoder = createEncoder();
    // Its answer to this question comes after it took what was sent before.
    writeVarUint(encoder, SYNC_MESSAGE);
    writeSyncStep1(encoder, this.ydoc);
    this.provider.synced = false;
    const answered = new Promise<void>((resolve) => {
      const look = (synced: boolean) => {
        if (!synced) return;
        this.provider.off('sync', look);
        resolve();
      };
      this.provider.on('sync', look);
    });
    // Without a socket, the provider asks by itself when it connects again.
    if (this.provider.wsconnected) this.provider.ws?.send(toUint8Array(encoder));
    await answered;
  }

  /** Opens a document that was missing and has now been made. */
  retry(): void {
    this.set({ missing: false, problem: null });
    this.provider.connect();
  }

  /** Opens the document as the studio that serves the page now has it, and hands over to that. */
  private replace(): void {
    this.successor ??= this.follow(new DocSession(this.path, (later) => this.follow(later)));
  }

  /** Hands over to `next` once it has the document. It can be replaced itself before. */
  private follow(next: DocSession): DocSession {
    this.successor = next;
    let stop = () => {};
    const handOver = () => {
      const { synced, missing } = next.getSnapshot();
      // Words that have nowhere to go stay on the screen.
      if (!synced && !(missing && !this.snapshot.hasUnsyncedEdits)) return;
      stop();
      this.successor = null;
      const undo = this.editor && !this.editor.isDestroyed && undoManagerOf(this.editor);
      next.earlier = [...(undo ? earlierSteps(this.ydoc, undo) : []), ...this.earlier];
      if (synced && this.saved) carryOver(this.saved.before(next.ydoc), this.ydoc, next.ydoc);
      next.onReplaced = this.onReplaced;
      this.onReplaced(next);
      this.destroy();
    };
    stop = next.subscribe(handOver);
    handOver();
    return next;
  }

  private set(patch: Partial<SessionSnapshot>): void {
    const next = { ...this.snapshot, ...patch };
    if (Object.entries(patch).every(([k, v]) => this.snapshot[k as keyof SessionSnapshot] === v))
      return;
    this.snapshot = next;
    for (const fn of this.listeners) fn();
  }

  destroy(): void {
    this.successor?.destroy();
    this.saved?.destroy();
    this.provider.destroy();
    this.ydoc.destroy();
  }
}
