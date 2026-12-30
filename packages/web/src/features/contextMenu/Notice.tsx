import { Button } from '@canvas/design';
import { clearNotice, useNotice } from '../../lib/notice';

/** The notice on screen, if there is one. The live region reads its words, so they are hidden here. */
export function Notice() {
  const notice = useNotice();
  if (!notice) return null;
  const { text, action } = notice;
  return (
    <div className="dc-notice">
      <span aria-hidden="true">{text}</span>
      {action && (
        <Button
          size="sm"
          onClick={() => {
            clearNotice();
            action.run();
          }}
        >
          {action.label}
        </Button>
      )}
    </div>
  );
}
