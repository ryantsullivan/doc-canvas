import { useEffect } from 'react';
import { useCurrentEditor } from '@tiptap/react';
import { useSession } from '../../editor/Editor';
import { runCommand } from '../../lib/commands';
import { QuickSwitcher } from '../workspace/QuickSwitcher';
import { NewDocDialog } from '../workspace/NewDoc';
import { BlockHandle } from './blocks/BlockHandle';
import { DocPicker } from './links/DocPicker';
import { registerNavigationCommands } from './commands';
import { ExportChecksDialog } from './export/ExportChecks';

/** The navigation slice's floating parts and commands; mounted once inside the doc view. */
export function NavigationLayer() {
  const session = useSession();
  const { editor } = useCurrentEditor();
  useEffect(() => registerNavigationCommands(session), [session]);

  // Development builds let end-to-end tests run a command by id, as the command menu does.
  useEffect(() => {
    if (!import.meta.env.DEV || !editor) return;
    const w = window as unknown as { __dcRunCommand?: (id: string) => boolean };
    w.__dcRunCommand = (id) => runCommand(id, editor);
    return () => {
      delete w.__dcRunCommand;
    };
  }, [editor]);

  return (
    <>
      <BlockHandle />
      <DocPicker />
      <QuickSwitcher current={session.path} />
      <NewDocDialog current={session.path} />
      <ExportChecksDialog />
    </>
  );
}
