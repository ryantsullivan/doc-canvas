import { useCallback, useEffect, useRef, useState } from 'react';
import { useCurrentEditor } from '@tiptap/react';
import { Page } from '../editor/Editor';
import { CanvasBody, CanvasShell, Rail, StatusBarShell, TooltipProvider } from '@canvas/design';
import { registerLiveRegion } from '../lib/announce';
import { setPageWidth, usePageWidth } from '../lib/pageWidth';
import { registerCommands } from '../lib/commands';
import { useAskedHeading } from './useAskedHeading';
import { useReadyToWrite } from './useReadyToWrite';
import { useTabTitle } from './title';
import { TopBar } from './TopBar';
import { ConnectionBanner, StatusBar } from '../features/status';
import { CommentsRail } from '../features/comments';
import { ConflictView } from '../features/conflict';
import { HistoryPanel, HistoryPreview } from '../features/history';
import { SuggestionsRail } from '../features/suggestions';
import { FirstSteps } from '../features/firstSteps';
import { BlocksUI } from '../features/blocks';
import { Backlinks, FindBar, NavigationLayer, Outline } from '../features/navigation';
import { Menus } from '../features/menus';
import { RuleOffer } from '../features/style';
import { ContextMenu, Notice, PageContextMenu } from '../features/contextMenu';

/**
 * The canvas layout: a quiet top bar, the page at reading width with a rail on each side, and a status
 * bar. The chrome fades while the person types and returns when the pointer moves.
 */
export function Shell() {
  const typing = useTypingState();
  const width = usePageWidth();
  useEffect(() => registerCommands(viewCommands), []);
  useTabTitle();
  useReadyToWrite();
  useAskedHeading();
  return (
    <TooltipProvider>
      <CanvasShell typing={typing} width={width}>
        <TopBar />
        <ConnectionBanner />
        <CanvasBody>
          <Rail side="left" label="Outline">
            <Outline />
          </Rail>
          <main id="dc-page" className="dc-main">
            <FindBar />
            <Page />
            <FirstSteps />
            <ConflictView />
            <HistoryPreview />
            <BlocksUI />
            <Backlinks />
            <Menus />
            <PageContextMenu />
          </main>
          <Rail side="right" label="Comments and suggestions">
            <CommentsRail />
            <SuggestionsRail />
          </Rail>
        </CanvasBody>
        <StatusBarShell>
          <StatusBar />
        </StatusBarShell>
        <HistoryPanel />
        <NavigationLayer />
        <ContextMenu />
        <RuleOffer />
        <Notice />
        <div
          id="dc-live"
          ref={registerLiveRegion}
          className="dc-sr-only"
          aria-live="polite"
          role="status"
        />
      </CanvasShell>
    </TooltipProvider>
  );
}

const viewCommands = [
  {
    id: 'view.pageWidth.wide',
    title: 'Wide page',
    group: 'View',
    keywords: ['width', 'full'],
    run: () => setPageWidth('wide'),
  },
  {
    id: 'view.pageWidth.standard',
    title: 'Standard page width',
    group: 'View',
    keywords: ['width', 'narrow'],
    run: () => setPageWidth('standard'),
  },
];

/** How long after the last key the person counts as typing. */
const TYPING_MS = 2000;

/** True while the person is typing in the page: until they pause, move the pointer or leave the page. */
function useTypingState(): boolean {
  const { editor } = useCurrentEditor();
  const [typing, setTyping] = useState(false);
  const last = useRef(0);
  const stop = useCallback(() => {
    // Ignore the small pointer jitter browsers report while keys are pressed.
    if (Date.now() - last.current > 300) setTyping(false);
  }, []);
  useEffect(() => {
    const dom = editor?.view.dom;
    if (!dom) return;
    let pause: ReturnType<typeof setTimeout> | undefined;
    const end = () => {
      clearTimeout(pause);
      setTyping(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.key.length > 1) return;
      last.current = Date.now();
      setTyping(true);
      clearTimeout(pause);
      pause = setTimeout(end, TYPING_MS);
    };
    dom.addEventListener('keydown', onKey);
    dom.addEventListener('focusout', end);
    addEventListener('pointermove', stop);
    return () => {
      clearTimeout(pause);
      dom.removeEventListener('keydown', onKey);
      dom.removeEventListener('focusout', end);
      removeEventListener('pointermove', stop);
    };
  }, [editor, stop]);
  return typing;
}
