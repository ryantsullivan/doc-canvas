import { useSyncExternalStore } from 'react';
import type { Awareness } from 'y-protocols/awareness';
import type { PresenceState } from '@doc-canvas/core';

export interface ClaudePresence {
  clientId: number;
  /** `AI`, or `AI 2` and so on for the others when several write in one doc. */
  name: string;
  status: string;
  working: PresenceState['working'];
}

/** Every Claude in a doc's awareness, and every client id Claude has used in it. */
class ClaudeWatcher {
  private current: ClaudePresence[] = [];
  readonly clientIds = new Set<number>();
  private listeners = new Set<() => void>();

  constructor(private awareness: Awareness) {
    awareness.on('change', this.read);
    this.read();
  }

  private read = (): void => {
    const next: ClaudePresence[] = [];
    for (const [clientId, state] of this.awareness.getStates()) {
      const s = state as Partial<PresenceState>;
      if (s.user?.kind !== 'claude') continue;
      this.clientIds.add(clientId);
      const { name } = s.user;
      next.push({ clientId, name, status: s.status ?? '', working: s.working ?? null });
    }
    next.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    if (JSON.stringify(this.current) === JSON.stringify(next)) return;
    this.current = next;
    for (const fn of this.listeners) fn();
  };

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  get = (): ClaudePresence[] => this.current;
}

const watchers = new WeakMap<Awareness, ClaudeWatcher>();

export function claudeWatcher(awareness: Awareness): ClaudeWatcher {
  let w = watchers.get(awareness);
  if (!w) {
    w = new ClaudeWatcher(awareness);
    watchers.set(awareness, w);
  }
  return w;
}

/** What the status bar says of the Claudes that do something now. */
export function claudeStatus(claudes: ClaudePresence[]): string | undefined {
  const busy = claudes.filter((claude) => claude.status);
  if (busy.length < 2) return busy[0]?.status;
  return `${busy[0]!.status}, and ${String(busy.length - 1)} more at work`;
}

/** Every Claude in the open doc: none, the one the person talks with, or several that share the work. */
export function useClaudePresence(awareness: Awareness): ClaudePresence[] {
  const w = claudeWatcher(awareness);
  return useSyncExternalStore(w.subscribe, w.get);
}
