import { Fragment, useEffect, useState, useSyncExternalStore, type MouseEvent } from 'react';
import {
  ConnectionNotice,
  ConnectionNoticeSlot,
  FilesHome,
  TooltipProvider,
  type HomeFile,
} from '@canvas/design';
import { keptPaths, subscribeKept } from '../../lib/openSessions';
import { useTheme } from '@canvas/design';
import { formatWords } from '../status/counts';
import { copyDoc, createDoc, deleteDoc, searchText, undeleteDoc } from './api';
import { docHref, isPlainClick, markCreated, navigate, whereAllFiles } from './navigate';
import { NewDocDialog } from './NewDoc';
import { freePath } from './paths';
import { hasMath, pictureOf, readyForMath } from './picture';
import { QuickSwitcher } from './QuickSwitcher';
import { retitle } from './retitle';
import { useHome, type Home } from './useHome';
import { relativeTime, reviewLabels } from './useDocs';

const words = { one: 'document', many: 'documents' };

/** The page of every doc in the project, shown when the link names none. */
export function Workspace() {
  const home = useHome();
  const isKeeping = useSyncExternalStore(subscribeKept, keptPaths).length > 0;
  // This list stands in for the page of all files while nothing answers, and gives way to it then.
  const [stands, setStands] = useState(false);
  const isBack = !home.problem && !isKeeping;
  useEffect(() => {
    let left = false;
    if (isBack)
      void whereAllFiles().then((href) => {
        if (left) return;
        if (href) location.replace(href);
        else setStands(true);
      });
    else setStands(true);
    return () => {
      left = true;
    };
  }, [isBack]);
  const { shown: theme } = useTheme();
  const [, setMathReady] = useState(false);
  const needsMath = !!home.docs?.some((doc) => doc.start && hasMath(doc.start));
  useEffect(() => {
    if (needsMath) void readyForMath().then(() => setMathReady(true));
  }, [needsMath]);
  useEffect(() => {
    document.title = 'Documents · doc-canvas';
  }, []);

  const changed = async <T,>(change: Promise<T>): Promise<T> => {
    const result = await change;
    await home.reload();
    return result;
  };
  if (!stands) return null;
  return (
    <TooltipProvider>
      <KeptWords />
      <div onClickCapture={openHere}>
        <FilesHome
          words={words}
          files={home.docs?.map((doc) => fileOf(doc, theme)) ?? null}
          problem={home.problem}
          onNew={async (title) => {
            const path = await createDoc(title, (n) => freePath(title, n));
            markCreated(path);
            navigate(docHref(path));
          }}
          onSearch={(words) => searchText(words).then((hits) => hits.map((hit) => hit.path))}
          onRename={(file, title) => changed(retitle(file.path, title))}
          onCopy={async (file) => {
            const path = await copyDoc(file.path);
            try {
              await changed(retitle(path, copyTitle(file.title, home.docs ?? [])));
            } catch (err) {
              // A copy that says it is the first one is worse than none.
              await deleteDoc(path).catch(() => {});
              throw err;
            }
            return path;
          }}
          onDelete={async (file) => {
            const id = await changed(deleteDoc(file.path));
            return { id, back: () => changed(undeleteDoc(id)) };
          }}
          deleted={home.deleted.map(({ deletedAt, ...doc }) => ({
            ...doc,
            when: relativeTime(deletedAt),
          }))}
          onPutBack={(file) => changed(undeleteDoc(file.id)).then(() => file.path)}
        />
      </div>
      <QuickSwitcher />
      <NewDocDialog />
    </TooltipProvider>
  );
}

/** Says so while words of a document that the person has left are not saved yet. */
function KeptWords() {
  const paths = useSyncExternalStore(subscribeKept, keptPaths);
  return (
    <div className="dc-kept-words">
      <ConnectionNoticeSlot>
        {paths.length > 0 && (
          <ConnectionNotice tone="offline">
            <span>
              {paths.map((path, i) => (
                <Fragment key={path}>
                  {i > 0 && ', '}
                  <a href={docHref(path)}>{path}</a>
                </Fragment>
              ))}{' '}
              {paths.length > 1 ? 'have' : 'has'} words that are not saved yet. They are kept while
              this tab is open.
            </span>
          </ConnectionNotice>
        )}
      </ConnectionNoticeSlot>
    </div>
  );
}

function fileOf(doc: NonNullable<Home['docs']>[number], theme: 'light' | 'dark'): HomeFile {
  const state = doc.reviewState === 'draft' ? '' : `${reviewLabels[doc.reviewState]}, `;
  return {
    path: doc.path,
    title: doc.title,
    about: `${state}${formatWords(doc.words)}, changed ${relativeTime(doc.updatedAt)}`,
    href: docHref(doc.path),
    picture: doc.start === undefined ? undefined : pictureOf(doc.start, theme),
    problem: doc.problem,
    ask: doc.ask,
  };
}

/** `Plan copy`, or `Plan copy 2` where there is one already. */
export function copyTitle(title: string, docs: { title: string }[]): string {
  const taken = new Set(docs.map((doc) => doc.title));
  for (let n = 1; ; n++) {
    const copy = `${title} copy${n > 1 ? ` ${n}` : ''}`;
    if (!taken.has(copy)) return copy;
  }
}

/** Opens a doc without loading the page again. */
function openHere(e: MouseEvent): void {
  const link = (e.target as Element).closest<HTMLAnchorElement>('a.dc-file-open');
  if (!link || !isPlainClick(e)) return;
  e.preventDefault();
  navigate(link.href);
}
