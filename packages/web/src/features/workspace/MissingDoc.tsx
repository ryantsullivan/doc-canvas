import { useEffect } from 'react';
import { Button } from '@canvas/design';
import { NewDocDialog, openNewDoc } from './NewDoc';
import { docHref, goToAllFiles, navigate } from './navigate';
import { QuickSwitcher } from './QuickSwitcher';

/** What a link to a doc that is not there opens, in place of a page that would keep nothing. */
export function MissingDoc({
  path,
  problem,
  onMade,
}: {
  path: string;
  /** Why it cannot be opened, when it is there. */
  problem: string | null;
  onMade: () => void;
}) {
  useEffect(() => {
    document.title = `${problem ? 'Document not opened' : 'Document not found'} · doc-canvas`;
  }, [problem]);
  return (
    <main className="dc-workspace dc-missing">
      <h1>{problem ? 'This document cannot be opened' : 'This document is not here'}</h1>
      {problem ? (
        <p>
          <span className="dc-missing-path">{path}</span> was not changed. {problem}
        </p>
      ) : (
        <p>
          There is no document at <span className="dc-missing-path">{path}</span>. It may have been
          renamed, moved or deleted.
        </p>
      )}
      <div className="dc-missing-actions">
        <Button variant="primary" onClick={() => void goToAllFiles()}>
          All files
        </Button>
        <Button onClick={openNewDoc}>New document</Button>
      </div>
      <QuickSwitcher />
      <NewDocDialog onOpen={(made) => (made === path ? onMade() : navigate(docHref(made)))} />
    </main>
  );
}
