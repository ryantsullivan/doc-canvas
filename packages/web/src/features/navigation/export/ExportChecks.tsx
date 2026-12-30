import { useEffect } from 'react';
import { Dialog } from 'radix-ui';
import { Button } from '@canvas/design';
import { useSession } from '../../../editor/Editor';
import { useStore } from '../store';
import { downloadExport } from '../commands';
import { exportChecksStore } from './checksStore';

const close = () => exportChecksStore.set({ ...exportChecksStore.get(), open: false });

/**
 * Shown when a download is stopped by the checks (a broken link, a secret, a local path): what they
 * found, with the choice to fix it first or download anyway. The same rule Claude follows.
 */
export function ExportChecksDialog() {
  const session = useSession();
  const { open: wanted, path, format, blockers } = useStore(exportChecksStore);
  // Checks that come back after the person moved to another doc are about that other doc.
  const open = wanted && path === session.path;
  useEffect(() => {
    if (exportChecksStore.get().path !== session.path) close();
    return close;
  }, [session]);
  const what = format === 'docx' ? 'Word file' : 'review copy';
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dc-switcher-overlay" />
        <Dialog.Content className="dc-switcher dc-export-checks">
          <Dialog.Title className="dc-export-checks-title">Fix these before sharing?</Dialog.Title>
          <Dialog.Description className="dc-export-checks-lead">
            The checks found {blockers.length === 1 ? 'a problem' : `${blockers.length} problems`}{' '}
            in this document. Anyone who gets the {what} would see{' '}
            {blockers.length === 1 ? 'it' : 'them'}.
          </Dialog.Description>
          <ul className="dc-export-checks-list">
            {blockers.map((b, i) => (
              <li key={i}>
                {b.message}
                {b.quote && <q className="dc-export-checks-quote">{b.quote}</q>}
              </li>
            ))}
          </ul>
          <div className="dc-export-checks-actions">
            <Dialog.Close asChild>
              <Button variant="primary">Fix them first</Button>
            </Dialog.Close>
            <Button
              variant="ghost"
              onClick={() => {
                close();
                void downloadExport(session, format, true);
              }}
            >
              Download anyway
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
