import { useRef, type ReactNode } from 'react';
import { DropdownMenu } from 'radix-ui';

/**
 * A dropdown menu for block controls. Once an item is chosen, focus goes back to the page (where the
 * person was writing) rather than to the menu's button.
 */
export function BlockMenu({
  trigger,
  label,
  onPicked,
  children,
}: {
  trigger: ReactNode;
  label: string;
  /** Called after the menu has closed on a chosen item; usually focuses the editor. */
  onPicked: () => void;
  children: (
    pick: <T extends unknown[]>(fn: (...args: T) => void) => (...args: T) => void,
  ) => ReactNode;
}) {
  const picked = useRef(false);
  const pick =
    <T extends unknown[]>(fn: (...args: T) => void) =>
    (...args: T) => {
      picked.current = true;
      fn(...args);
    };
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="dc-menu"
          align="start"
          sideOffset={6}
          aria-label={label}
          onCloseAutoFocus={(e) => {
            if (!picked.current) return;
            picked.current = false;
            e.preventDefault();
            onPicked();
          }}
        >
          {children(pick)}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
