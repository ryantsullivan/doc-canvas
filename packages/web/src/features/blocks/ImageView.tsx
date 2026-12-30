import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronDown, ImageOff } from '@canvas/design/icons';
import { Button, MenuRadioGroup, MenuRadioItem, ToolbarButton } from '@canvas/design';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { runCommand } from '../../lib/commands';
import { BlockBar } from './BlockBar';
import { BlockMenu } from './BlockMenu';
import { requestEdit } from './bus';
import { MIN_WIDTH, setImageWidth, sizeItems } from './imageSize';
import { fileUrl } from './paths';

/** An image smaller than this has its buttons under it, or they would cover it. */
const LOW = 160;
const NARROW = 340;

/**
 * An image from the repo, shown through the studio's file route. Its edges can be pulled to make it
 * wider or narrower, and while it is selected it has buttons for its size, its alt text, another
 * picture in its place and a comment.
 */
export function imageView(docPath: string) {
  return function ImageView({ node, selected, editor, getPos }: ReactNodeViewProps) {
    const src = String(node.attrs.src ?? '');
    const alt = String(node.attrs.alt ?? '');
    const url = fileUrl(docPath, src);
    const [failed, setFailed] = useState<string | null>(null);
    // The page's own rules refuse to load it, so it is not asked for.
    const isElsewhere = /^(?:https?:)?\/\//i.test(src);
    const broken = isElsewhere || failed === url;
    const picture = useRef<HTMLImageElement>(null);
    /** The width while an edge is being pulled. */
    const [pulled, setPulled] = useState<number | null>(null);
    const [low, setLow] = useState(false);
    const width = pulled ?? (node.attrs.width as number | null) ?? undefined;

    const at = (act: (pos: number) => void) => () => {
      const pos = getPos();
      if (typeof pos === 'number') act(pos);
    };
    /** Commands act on the selected image. */
    const run = (id: string) =>
      at((pos) => {
        editor.commands.setNodeSelection(pos);
        runCommand(id, editor);
      });

    const pull = (side: 1 | -1) => (e: ReactPointerEvent<HTMLElement>) => {
      const img = picture.current;
      if (!img || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const handle = e.currentTarget;
      handle.setPointerCapture(e.pointerId);
      const start = img.offsetWidth;
      const most = img.closest('.dc-image')!.parentElement!.offsetWidth;
      let now = start;
      const move = (m: PointerEvent) => {
        // The image is centered, so both edges move.
        const wanted = start + (m.clientX - e.clientX) * 2 * side;
        now = Math.round(Math.min(most, Math.max(MIN_WIDTH, wanted)));
        setPulled(now);
      };
      const done = (m: PointerEvent) => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', done);
        handle.removeEventListener('pointercancel', done);
        setPulled(null);
        if (m.type === 'pointerup' && now !== start)
          at((pos) => {
            setImageWidth(editor, pos, now);
            editor.commands.setNodeSelection(pos);
          })();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', done);
      handle.addEventListener('pointercancel', done);
    };

    return (
      <NodeViewWrapper
        as="figure"
        className="dc-image"
        data-selected={selected || undefined}
        data-low={low || undefined}
        data-drag-handle=""
      >
        {broken ? (
          <div className="dc-image-missing" role="group" aria-label={alt || 'Image'}>
            <ImageOff size={18} aria-hidden="true" />
            <span>
              {isElsewhere
                ? 'Pictures from other websites are not loaded, so no website learns who opens this document. Add a copy from your computer to show it here.'
                : 'There is no picture at this place in the project.'}
            </span>
            <code>{src}</code>
            {editor.isEditable && (
              <Button size="sm" contentEditable={false} onClick={run('image.replace')}>
                Add a copy
              </Button>
            )}
          </div>
        ) : (
          <img
            ref={picture}
            src={url}
            alt={alt}
            title={(node.attrs.title as string | null) ?? undefined}
            // An attribute, not a style: the page's own rule keeps it inside the text.
            width={width}
            draggable={false}
            onLoad={(e) =>
              setLow(e.currentTarget.offsetHeight < LOW || e.currentTarget.offsetWidth < NARROW)
            }
            onError={() => setFailed(url)}
          />
        )}
        {editor.isEditable && (
          <>
            {!broken && (
              <>
                {/* For a pointer. The Size menu does the same from the keyboard. */}
                <span className="dc-image-edge" data-side="left" onPointerDown={pull(-1)} />
                <span className="dc-image-edge" data-side="right" onPointerDown={pull(1)} />
              </>
            )}
            {!selected ? (
              <div className="dc-image-bar" contentEditable={false} data-block-toolbar="">
                <button
                  type="button"
                  className="dc-image-alt"
                  data-empty={alt ? undefined : ''}
                  aria-label={alt ? `Edit alt text: ${alt}` : 'Add alt text'}
                  onClick={at((pos) => requestEdit(editor, { kind: 'alt', pos }))}
                >
                  {alt ? 'Alt text' : 'Add alt text'}
                </button>
              </div>
            ) : (
              <BlockBar editor={editor} name="Image">
                {!broken && (
                  <BlockMenu
                    label="Image size"
                    onPicked={() => editor.view.focus()}
                    trigger={
                      <button type="button" className="dc-bubble-button dc-bubble-button-wide">
                        Size <ChevronDown size={12} aria-hidden="true" />
                      </button>
                    }
                  >
                    {(pick) => {
                      const sizes = sizeItems(editor);
                      return (
                        <MenuRadioGroup
                          value={sizes.find((size) => size.checked)?.id ?? ''}
                          onValueChange={pick((id: string) => run(id)())}
                        >
                          {sizes.map(({ id, label }) => (
                            <MenuRadioItem key={id} value={id}>
                              {label}
                            </MenuRadioItem>
                          ))}
                        </MenuRadioGroup>
                      );
                    }}
                  </BlockMenu>
                )}
                <ToolbarButton
                  label={alt ? `Edit alt text: ${alt}` : 'Add alt text'}
                  wide
                  onClick={at((pos) => requestEdit(editor, { kind: 'alt', pos }))}
                >
                  <span>{alt ? 'Alt text' : 'Add alt text'}</span>
                </ToolbarButton>
                <ToolbarButton label="Replace the image" wide onClick={run('image.replace')}>
                  <span>Replace</span>
                </ToolbarButton>
              </BlockBar>
            )}
          </>
        )}
      </NodeViewWrapper>
    );
  };
}
