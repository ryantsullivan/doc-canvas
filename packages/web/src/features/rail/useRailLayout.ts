import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { layoutRail, type RailItem } from './layout';

export { layoutRail, type RailItem } from './layout';

/** Where a card's text starts, relative to the top of the rail. */
export interface RailAnchor {
  key: string;
  top: number;
  left?: number;
}

/**
 * One layout shared by every feature that puts cards in the right rail (suggestions, comments), so
 * cards from different features never overlap. Each feature registers its anchors under its own
 * group; heights are measured from the rendered cards.
 */
const groups = new Map<string, RailAnchor[]>();
const heights = new Map<string, number>();
/** Each group's active card, most recently chosen last; the last one is pinned to its text. */
const actives = new Map<string, string>();
let activeKey: string | null = null;
let version = 0;
let cached: { version: number; positions: Map<string, number> } | null = null;
const listeners = new Set<() => void>();

const fullKey = (group: string, key: string) => `${group}:${key}`;

function emit() {
  version++;
  frame ||= requestAnimationFrame(reserve);
  for (const fn of listeners) fn();
}

let frame = 0;
let reserved = '';

/** Makes the page as long as its rail, so the last card always scrolls clear of the status bar. */
function reserve() {
  frame = 0;
  let end = 0;
  for (const [k, top] of positions()) end = Math.max(end, top + (heights.get(k) ?? 0));
  const next = `${Math.ceil(end)}px`;
  if (next === reserved) return;
  reserved = next;
  document.documentElement.style.setProperty('--rail-end', next);
}

function positions(): Map<string, number> {
  if (cached?.version === version) return cached.positions;
  const items: RailItem[] = [];
  for (const [group, anchors] of groups) {
    for (const a of anchors) {
      const k = fullKey(group, a.key);
      items.push({ key: k, top: a.top, left: a.left, height: heights.get(k) ?? 0 });
    }
  }
  cached = { version, positions: layoutRail(items, activeKey) };
  return cached.positions;
}

/** Whether two anchor lists match, key for key, to within half a pixel. */
export function sameAnchors(
  a: readonly RailAnchor[] | undefined,
  b: readonly RailAnchor[],
): boolean {
  if (!a || a.length !== b.length) return false;
  return a.every(
    (x, i) => x.key === b[i]!.key && x.left === b[i]!.left && Math.abs(x.top - b[i]!.top) < 0.5,
  );
}

/** Pins the most recently chosen card. When a group lets go of its card, the previous one returns. */
function setActiveKey() {
  const next = [...actives.values()].at(-1) ?? null;
  if (next === activeKey) return;
  activeKey = next;
  emit();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const getVersion = () => version;

/**
 * Lays out one feature's cards in the shared rail. Pass the anchors (key and top of the text each
 * card belongs to) and the key of the active card, if any; attach `measure(key)` as the ref of each
 * card. Returns each card's top, after cards from every group have been kept apart.
 */
export function useRailLayout(
  group: string,
  anchors: readonly RailAnchor[],
  active?: string | null,
): { top: (key: string) => number; measure: (key: string) => (el: HTMLElement | null) => void } {
  const v = useSyncExternalStore(subscribe, getVersion);

  useEffect(() => {
    if (sameAnchors(groups.get(group), anchors)) return;
    groups.set(group, [...anchors]);
    emit();
  }, [group, anchors]);

  useEffect(() => {
    actives.delete(group);
    if (active) actives.set(group, fullKey(group, active));
    setActiveKey();
  }, [group, active]);

  useEffect(
    () => () => {
      groups.delete(group);
      actives.delete(group);
      setActiveKey();
      emit();
    },
    [group],
  );

  // One observer for all of this group's cards; it records heights as cards grow or shrink.
  const observed = useRef(new Map<Element, string>());
  const observer = useMemo(
    () =>
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver((entries) => {
            let changed = false;
            for (const e of entries) {
              const k = observed.current.get(e.target);
              if (!k) continue;
              const h = (e.target as HTMLElement).offsetHeight;
              if (heights.get(k) !== h) {
                heights.set(k, h);
                changed = true;
              }
            }
            if (changed) emit();
          }),
    [],
  );
  useEffect(() => () => observer?.disconnect(), [observer]);

  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const measure = useCallback(
    (key: string) => {
      let ref = refs.current.get(key);
      if (!ref) {
        let current: HTMLElement | null = null;
        const k = fullKey(group, key);
        ref = (el: HTMLElement | null) => {
          if (current) {
            observer?.unobserve(current);
            observed.current.delete(current);
          }
          current = el;
          if (el) {
            observed.current.set(el, k);
            observer?.observe(el);
            if (heights.get(k) !== el.offsetHeight) {
              heights.set(k, el.offsetHeight);
              emit();
            }
          }
          // A detached card keeps its ref and last height: React may attach it again (StrictMode),
          // and a stable ref is what keeps React from detaching and re-attaching on every render.
        };
        refs.current.set(key, ref);
      }
      return ref;
    },
    [group, observer],
  );

  const top = useCallback(
    (key: string) => positions().get(fullKey(group, key)) ?? 0,
    // `v` changes whenever the layout does, so callers re-read positions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [group, v],
  );
  return { top, measure };
}
