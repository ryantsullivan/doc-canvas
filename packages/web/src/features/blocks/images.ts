import { Extension, type Editor } from '@tiptap/core';
import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { ROUTES } from '@doc-canvas/core';
import { announce } from '../../lib/announce';
import { notify } from '../../lib/notice';
import { showBlock } from '../../lib/showBlock';

interface Placeholder {
  id: string;
  name: string;
}

type Meta = { add: Placeholder & { pos: number } } | { remove: string };

const uploadKey = new PluginKey<DecorationSet>('dcImageUpload');

function placeholderWidget(p: Placeholder): HTMLElement {
  const el = document.createElement('div');
  el.className = 'dc-image-uploading';
  el.setAttribute('role', 'status');
  el.contentEditable = 'false';
  const spinner = document.createElement('span');
  spinner.className = 'dc-spinner';
  spinner.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.textContent = `Adding ${p.name}…`;
  el.append(spinner, text);
  return el;
}

function placeholderPos(state: EditorState, id: string): number | null {
  const set = uploadKey.getState(state);
  const found = set?.find(undefined, undefined, (spec: { id?: string }) => spec.id === id);
  return found?.[0]?.from ?? null;
}

/** Where a block image can go at or after `pos`: after the innermost block that can hold one. */
export function blockInsertPos(state: EditorState, pos: number): number {
  const $pos = state.doc.resolve(pos);
  const image = state.schema.nodes.image!;
  for (let d = $pos.depth; d > 0; d--) {
    const parent = $pos.node(d - 1);
    const index = $pos.index(d - 1) + 1;
    if (parent.canReplaceWith(index, index, image)) return $pos.after(d);
  }
  return $pos.depth === 0 ? pos : $pos.after(1);
}

export function isImageFile(f: File): boolean {
  return f.type.startsWith('image/');
}

/** Sends one file to the studio, which saves it next to the doc and answers with its relative path. */
export async function uploadAsset(docPath: string, file: File): Promise<string> {
  const url = `${ROUTES.assets}?doc=${encodeURIComponent(docPath)}&name=${encodeURIComponent(file.name || 'image.png')}`;
  const res = await fetch(url, {
    method: 'POST',
    body: file,
    headers: { 'content-type': file.type || 'application/octet-stream' },
  });
  if (!res.ok) throw new Error(`upload failed (${String(res.status)})`);
  const { src } = (await res.json()) as { src: string };
  return src;
}

/** Puts an image at `pos`, in place of an empty line right before it. Gives where it is. */
function placeImage(tr: Transaction, pos: number, src: string): number {
  const { nodes } = tr.doc.type.schema;
  const image = nodes.image!.create({ src, alt: '' });
  const line = tr.doc.resolve(pos).nodeBefore;
  if (!line || line.type !== nodes.paragraph || line.content.size) {
    tr.insert(pos, image);
    return pos;
  }
  const from = pos - line.nodeSize;
  const { empty, head } = tr.selection;
  const writesHere = empty && head > from && head < pos;
  tr.replaceWith(from, pos, image);
  if (!writesHere) return from;
  // The person goes on writing after it.
  const end = from + image.nodeSize;
  if (!tr.doc.resolve(end).nodeAfter?.isTextblock) tr.insert(end, nodes.paragraph!.create());
  tr.setSelection(TextSelection.create(tr.doc, end + 1));
  return from;
}

let counter = 0;

/** Uploads image files and inserts each where it was dropped, with a calm placeholder meanwhile. */
export function insertImages(view: EditorView, docPath: string, files: File[], at?: number): void {
  const images = files.filter(isImageFile);
  if (!images.length) return;
  const pos = blockInsertPos(view.state, at ?? view.state.selection.to);
  const from = scrollY;
  for (const file of images) {
    const p = { id: `upload-${String(++counter)}`, name: file.name || 'image', pos };
    view.dispatch(view.state.tr.setMeta(uploadKey, { add: p } satisfies Meta));
    void uploadAsset(docPath, file).then(
      (src) => {
        if (view.isDestroyed) return;
        // The placeholder's spot can be deleted while the file uploads; then the image goes in at
        // the cursor instead, so what the announcement says is always true.
        const where =
          placeholderPos(view.state, p.id) ?? blockInsertPos(view.state, view.state.selection.to);
        const tr = view.state.tr.setMeta(uploadKey, { remove: p.id } satisfies Meta);
        const placed = placeImage(tr, where, src);
        view.dispatch(tr);
        showBlock(view, placed, from);
        announce(`${p.name} added. Add alt text so everyone can follow the image.`);
      },
      () => {
        if (view.isDestroyed) return;
        view.dispatch(view.state.tr.setMeta(uploadKey, { remove: p.id } satisfies Meta));
        notify(`${p.name} could not be added. Try again in a moment.`);
      },
    );
  }
}

/** Opens the file picker, and hands over what is chosen. */
function pickFiles(multiple: boolean, take: (files: File[]) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.multiple = multiple;
  input.className = 'dc-sr-only';
  input.addEventListener('change', () => {
    const files = [...(input.files ?? [])];
    input.remove();
    if (files.length) take(files);
  });
  input.addEventListener('cancel', () => input.remove());
  document.body.append(input);
  input.click();
}

/** Opens the file picker and adds the chosen images at the cursor. */
export function pickImages(editor: Editor, docPath: string): void {
  pickFiles(true, (files) => insertImages(editor.view, docPath, files));
}

/** Puts another picture in the place of the image at `pos`. It keeps its size and its alt text. */
export function replaceImage(editor: Editor, docPath: string, pos: number): void {
  const before = editor.state.doc.nodeAt(pos);
  // The image may move while the picture is chosen and sent.
  let at: number | null = pos;
  const follow = ({ transaction: tr }: { transaction: Transaction }) => {
    if (at === null) return;
    const moved = tr.mapping.mapResult(at);
    at = moved.deleted && tr.doc.nodeAt(moved.pos)?.type !== before?.type ? null : moved.pos;
  };
  editor.on('transaction', follow);
  pickFiles(false, ([file]) => {
    void uploadAsset(docPath, file!)
      .then(
        (src) => {
          if (editor.isDestroyed) return;
          const node = at === null ? null : editor.state.doc.nodeAt(at);
          if (at === null || node?.type.name !== 'image')
            return notify('The image was not replaced, because it is no longer in the document.');
          const tr = editor.state.tr.setNodeMarkup(at, undefined, { ...node.attrs, src });
          editor.view.dispatch(tr);
          notify(
            node.attrs.alt
              ? 'Image replaced. Check that its alt text still describes it.'
              : 'Image replaced.',
          );
        },
        () => notify(`${file!.name || 'The image'} could not be added. Try again in a moment.`),
      )
      .finally(() => editor.off('transaction', follow));
  });
}

/** Paste or drop image files to add them; placeholders while they upload. */
export function imageUpload(docPath: string) {
  return Extension.create({
    name: 'dcImageUpload',
    addProseMirrorPlugins() {
      return [
        new Plugin<DecorationSet>({
          key: uploadKey,
          state: {
            init: () => DecorationSet.empty,
            apply(tr: Transaction, set: DecorationSet) {
              let next = set.map(tr.mapping, tr.doc);
              const meta = tr.getMeta(uploadKey) as Meta | undefined;
              if (meta && 'add' in meta) {
                const { pos, ...p } = meta.add;
                next = next.add(tr.doc, [
                  Decoration.widget(pos, () => placeholderWidget(p), { id: p.id, side: -1 }),
                ]);
              } else if (meta && 'remove' in meta) {
                next = next.remove(
                  next.find(undefined, undefined, (s: { id?: string }) => s.id === meta.remove),
                );
              }
              return next;
            },
          },
          props: {
            decorations: (state) => uploadKey.getState(state),
            handlePaste(view, event) {
              const files = [...(event.clipboardData?.files ?? [])].filter(isImageFile);
              if (!files.length) return false;
              insertImages(view, docPath, files);
              return true;
            },
            handleDrop(view, event) {
              const files = [...(event.dataTransfer?.files ?? [])].filter(isImageFile);
              if (!files.length) return false;
              const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
              insertImages(view, docPath, files, at?.pos);
              event.preventDefault();
              return true;
            },
          },
        }),
      ];
    },
  });
}
