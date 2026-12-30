import { useEffect, useSyncExternalStore } from 'react';
import { offer, type Command, type MenuEntry } from '@canvas/design';
import { Shapes } from '@canvas/design/icons';
import { registerCommands } from '../../lib/commands';
import { checkKits, chooseKit, kitsStore, labelOf, loadKits } from './kits';

/** The kits as commands, for the command menu; none where there is nothing to choose. */
export function useKitCommands(): void {
  const { kits } = useSyncExternalStore(kitsStore.subscribe, kitsStore.get);
  useEffect(() => {
    if (!kits.length) return;
    return registerCommands(
      [null, ...kits.map((k) => k.id)].map((id) => ({
        id: `view.kit.${id ?? 'neutral'}`,
        title: `Kit: ${labelOf(id)}`,
        group: 'View',
        keywords: ['brand', 'theme', 'look', 'colors', 'fonts'],
        run: () => void chooseKit(id),
      })),
    );
  }, [kits]);
}

/**
 * The kits as a submenu of View: the neutral theme, then each kit by its label. One whose colors fail the
 * contrast checks says so and can still be chosen. Kits that were found but cannot be used are listed with
 * the reason.
 */
export function useKitMenu(): MenuEntry[] {
  const { kits, active, loading, hardToRead, problems } = useSyncExternalStore(
    kitsStore.subscribe,
    kitsStore.get,
  );
  if (!kits.length && !problems.length) return [];
  const one = (id: string | null, title: string): Command => ({
    ...offer(`view.kit.${id ?? 'neutral'}`, title, () => void chooseKit(id)),
    checked: active === id,
  });
  const named = kits.map((k) => {
    const more = [
      k.source === 'local' && 'local',
      loading === k.id && 'loading',
      hardToRead.includes(k.id) && 'some text may be hard to read',
    ].filter(Boolean);
    return one(k.id, more.length ? `${k.label} (${more.join(', ')})` : k.label);
  });
  const broken = problems.map((p) =>
    offer(
      `view.kit.problem.${p.source}.${p.name}`,
      `${p.name} could not be loaded${p.errors[0] ? `: ${p.errors[0]}` : ''}`,
      () => {},
      { enabled: false },
    ),
  );
  return [
    {
      id: 'view.kit',
      title: 'Kit',
      icon: <Shapes size={16} aria-hidden="true" />,
      within: broken.length
        ? [[one(null, 'Neutral'), ...named], broken]
        : [[one(null, 'Neutral'), ...named]],
    },
  ];
}

/** Reads the kits again: a kit plugin can come while the canvas is open, and a local kit changes as it is built. */
export const readKitsAgain = () => void loadKits().then(checkKits);
