import { useEffect } from 'react';
import type { AnyExtension } from '@tiptap/core';
import { ReactNodeViewRenderer, useCurrentEditor } from '@tiptap/react';
import './blocks.css';
import { registerCommands, runCommand } from '../../lib/commands';
import { useSession } from '../../editor/Editor';
import { CalloutView } from './CalloutView';
import { CodeBlockView } from './CodeBlockView';
import { BlockKeys, blockCommands } from './commands';
import { coreNode } from './core';
import { DetailsView } from './details';
import { guarded } from './guarded';
import { embedView } from './EmbedView';
import { diagramView } from '../diagrams';
import { AltEditor, MathEditor } from './EditPopovers';
import { FootnoteDefView, FootnoteRefView, Footnotes } from './footnotes';
import { highlightPlugin } from './highlight';
import { imageUpload } from './images';
import { imageView } from './ImageView';
import { OrderedTasks, TaskItemView } from './lists';
import { BlockMathView, InlineMathView } from './math';
import { ChartEditor, chartView } from '../charts';
import { RawView } from './RawView';
import { AroundBlocks, RightToLeft } from './direction';
import { HeaderRows } from './table';
import { BlockEdges } from './edges';
import { TableToolbar } from './TableToolbar';

/**
 * Node views, decorations and keys for the rich blocks. Every node keeps core's name, attributes and
 * content; only how it is drawn and edited changes.
 */
export function blockExtensions(docPath: string): AnyExtension[] {
  return [...blockViews(docPath), imageUpload(docPath), BlockKeys, HeaderRows, BlockEdges];
}

/** How the rich blocks are drawn: all that a page which is only read needs. */
export function blockViews(docPath: string): AnyExtension[] {
  return [
    coreNode('codeBlock').extend({
      addNodeView: () => ReactNodeViewRenderer(guarded(CodeBlockView)),
      addProseMirrorPlugins() {
        return [...(this.parent?.() ?? []), highlightPlugin()];
      },
    }),
    coreNode('callout').extend({ addNodeView: () => ReactNodeViewRenderer(guarded(CalloutView)) }),
    DetailsView,
    FootnoteRefView,
    FootnoteDefView,
    Footnotes,
    BlockMathView,
    InlineMathView,
    TaskItemView,
    OrderedTasks,
    coreNode('image').extend({
      addNodeView: () => ReactNodeViewRenderer(guarded(imageView(docPath))),
    }),
    coreNode('diagram').extend({
      addNodeView: () => ReactNodeViewRenderer(guarded(diagramView(docPath))),
    }),
    coreNode('chart').extend({
      addNodeView: () => ReactNodeViewRenderer(guarded(chartView(docPath))),
    }),
    coreNode('embed').extend({
      addNodeView: () => ReactNodeViewRenderer(guarded(embedView(docPath))),
    }),
    coreNode('rawBlock').extend({ addNodeView: () => ReactNodeViewRenderer(guarded(RawView)) }),
    coreNode('table').configure({ renderWrapper: true }),
    RightToLeft,
    AroundBlocks,
  ];
}

declare global {
  interface Window {
    /** Development only: lets end-to-end tests run a command by id. */
    __dcRunCommand?: (id: string) => boolean;
  }
}

/** The floating table toolbar and the formula and alt-text popovers; registers the commands. */
export function BlocksUI() {
  const { editor } = useCurrentEditor();
  const session = useSession();
  useEffect(() => registerCommands(blockCommands(session.path)), [session.path]);
  useEffect(() => {
    if (!import.meta.env.DEV || !editor) return;
    window.__dcRunCommand = (id) => runCommand(id, editor);
    return () => {
      delete window.__dcRunCommand;
    };
  }, [editor]);
  return (
    <>
      <TableToolbar />
      <MathEditor />
      <AltEditor />
      <ChartEditor />
    </>
  );
}
