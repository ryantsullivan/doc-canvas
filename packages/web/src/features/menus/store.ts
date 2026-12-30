import { useSyncExternalStore } from 'react';

/** Which of the menus' dialogs and popovers are open. One small store, so keys and buttons share it. */
export interface MenusState {
  commandMenu: boolean;
  shortcuts: boolean;
  /** The bubble toolbar's link field. */
  link: boolean;
  /** The address being edited in the card on a link. */
  linkCard: boolean;
}

let state: MenusState = { commandMenu: false, shortcuts: false, link: false, linkCard: false };
const listeners = new Set<() => void>();

export function setMenus(patch: Partial<MenusState>): void {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

export function getMenus(): MenusState {
  return state;
}

export function useMenus(): MenusState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => state,
  );
}
