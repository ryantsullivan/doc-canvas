import { useEffect, useRef } from 'react';
import { DropdownMenu } from 'radix-ui';
import {
  CommandItems,
  MenuSeparator,
  offer,
  type Command,
  type MenuEntry as SharedEntry,
} from '@canvas/design';
import {
  closeContextMenu,
  contextMenuStore,
  useContextMenu,
  type MenuEntry,
  type OpenContextMenu,
} from '../../lib/contextMenu';
import './contextMenu.css';

/** Draws the right-click menu that is open, if one is. Mounted once. */
export function ContextMenu() {
  const menu = useContextMenu();
  // A new right-click makes a new menu, so it is placed and focused afresh.
  return menu && <AtPointer key={menu.key} menu={menu} />;
}

function AtPointer({ menu }: { menu: OpenContextMenu }) {
  const picked = useRef<(() => void) | null>(null);
  const leftOutside = useRef(false);

  // The menu belongs to a place on the page: when that scrolls away, so does the menu.
  useEffect(() => {
    const at = [scrollX, scrollY];
    const onScroll = () => {
      if (scrollX !== at[0] || scrollY !== at[1]) closeContextMenu();
    };
    addEventListener('scroll', onScroll);
    addEventListener('resize', closeContextMenu);
    addEventListener('blur', closeContextMenu);
    return () => {
      removeEventListener('scroll', onScroll);
      removeEventListener('resize', closeContextMenu);
      removeEventListener('blur', closeContextMenu);
    };
  }, []);

  return (
    <DropdownMenu.Root open modal={false} onOpenChange={(open) => !open && closeContextMenu()}>
      <DropdownMenu.Trigger asChild>
        <span
          className="dc-context-anchor"
          style={{ left: menu.x, top: menu.y }}
          aria-hidden="true"
          tabIndex={-1}
        />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="dc-menu dc-context-menu"
          side="right"
          align="start"
          sideOffset={2}
          collisionPadding={8}
          aria-label={menu.label}
          onContextMenu={(e) => e.preventDefault()}
          onInteractOutside={() => {
            leftOutside.current = true;
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            // Another right-click has opened the next menu, which has the focus now.
            if (contextMenuStore.get()) return;
            const run = picked.current;
            // A click elsewhere has already put the focus where the person wants it.
            if (run || !leftOutside.current) menu.restoreFocus?.();
            run?.();
          }}
        >
          <CommandItems
            menu={DropdownMenu}
            groups={menu.sections.map(shared)}
            onChoose={(c) => (picked.current = c.run)}
          />
          {menu.note && (
            <>
              <MenuSeparator />
              <DropdownMenu.Label className="dc-context-note">{menu.note}</DropdownMenu.Label>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** The entries as the shared menus take them. */
const shared = (entries: MenuEntry[]): SharedEntry[] =>
  entries.map((e) =>
    'items' in e
      ? { id: e.label, title: e.label, icon: e.icon, within: [shared(e.items) as Command[]] }
      : {
          ...offer(e.label, e.label, e.run, { icon: e.icon, enabled: !e.disabled }),
          keys: e.shortcut ?? '',
          checked: e.checked,
        },
  );
