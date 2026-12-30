// A small y-websocket protocol server for development and end-to-end tests: one Y.Doc per `?doc=`,
// sync and awareness messages, the same wire format the studio speaks.
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const MESSAGE_SAVES = 100;
/** Nothing is written here, but a page is told that it is, this long after the last change. */
const SAVE_MS = 200;

function savesMessage(saved) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_SAVES);
  encoding.writeVarUint8Array(enc, new Uint8Array([saved ? 1 : 0]));
  return encoding.toUint8Array(enc);
}

export class Room {
  constructor(name) {
    this.name = name;
    this.doc = new Y.Doc();
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.awareness.setLocalState(null);
    /** @type {Map<import('ws').WebSocket, Set<number>>} */
    this.conns = new Map();
    this.changedAt = Date.now();
    this.doc.on('update', (update, origin) => {
      this.changedAt = Date.now();
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MESSAGE_SYNC);
      syncProtocol.writeUpdate(enc, update);
      this.broadcast(encoding.toUint8Array(enc), origin);
      if (!this.saving) this.broadcast(savesMessage(false));
      clearTimeout(this.saving);
      this.saving = setTimeout(() => {
        this.saving = null;
        this.broadcast(savesMessage(true));
      }, SAVE_MS);
    });
    this.awareness.on('update', ({ added, updated, removed }, origin) => {
      const changed = [...added, ...updated, ...removed];
      const conn = this.conns.get(origin);
      if (conn) {
        for (const id of added) conn.add(id);
        for (const id of removed) conn.delete(id);
      }
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        enc,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed),
      );
      this.broadcast(encoding.toUint8Array(enc));
    });
  }

  broadcast(message, except) {
    for (const ws of this.conns.keys()) if (ws !== except && ws.readyState === 1) ws.send(message);
  }

  /** Paused rooms drop every message, so a test can simulate the studio going away. */
  paused = false;

  join(ws) {
    this.conns.set(ws, new Set());
    ws.binaryType = 'arraybuffer';
    ws.on('message', (data) => {
      if (this.paused) return;
      const decoder = decoding.createDecoder(new Uint8Array(data));
      const enc = encoding.createEncoder();
      const type = decoding.readVarUint(decoder);
      if (type === MESSAGE_SYNC) {
        encoding.writeVarUint(enc, MESSAGE_SYNC);
        syncProtocol.readSyncMessage(decoder, enc, this.doc, ws);
        if (encoding.length(enc) > 1) ws.send(encoding.toUint8Array(enc));
      } else if (type === MESSAGE_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(
          this.awareness,
          decoding.readVarUint8Array(decoder),
          ws,
        );
      }
    });
    ws.on('close', () => {
      const ids = this.conns.get(ws);
      this.conns.delete(ws);
      if (ids?.size) awarenessProtocol.removeAwarenessStates(this.awareness, [...ids], null);
    });
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(enc, this.doc);
    ws.send(encoding.toUint8Array(enc));
    const states = [...this.awareness.getStates().keys()];
    if (states.length) {
      const a = encoding.createEncoder();
      encoding.writeVarUint(a, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        a,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, states),
      );
      ws.send(encoding.toUint8Array(a));
    }
    ws.send(savesMessage(!this.saving));
  }

  /** Closes every connection, as a studio restart would. */
  drop() {
    for (const ws of this.conns.keys()) ws.terminate();
  }
}
