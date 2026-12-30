import { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { FileText } from '@canvas/design/icons';
import { pickerStore } from './docLinks';

/** The list `@` opens: docs in the workspace, filtered as the person types. */
export function DocPicker() {
  const state = useSyncExternalStore(pickerStore.subscribe, pickerStore.get);
  if (!state.open || !state.rect) return null;
  const top = Math.min(state.rect.bottom + 6, innerHeight - 280);
  const left = Math.min(state.rect.left, innerWidth - 380);
  return createPortal(
    <div className="dc-menu dc-doc-picker" style={{ top, left }}>
      <p className="dc-menu-heading" id="dc-doc-picker-label">
        Link to a document
      </p>
      <ul id="dc-doc-picker" role="listbox" aria-labelledby="dc-doc-picker-label">
        {state.items.map((d, i) => (
          <li
            key={d.path}
            id={`dc-doc-option-${i}`}
            role="option"
            aria-selected={i === state.active}
            className="dc-menu-item dc-doc-option"
            onMouseMove={() => i !== state.active && pickerStore.setActive(i)}
            onMouseDown={(e) => {
              e.preventDefault();
              state.choose(d);
            }}
          >
            <FileText size={15} aria-hidden="true" className="dc-doc-option-icon" />
            <span className="dc-doc-option-words">
              <span>{d.title}</span>
              <span className="dc-doc-option-path">{d.path}</span>
            </span>
          </li>
        ))}
      </ul>
      {state.items.length === 0 && (
        <p className="dc-doc-picker-empty">
          {state.loading ? 'Looking for documents' : 'No documents match'}
        </p>
      )}
    </div>,
    document.body,
  );
}
