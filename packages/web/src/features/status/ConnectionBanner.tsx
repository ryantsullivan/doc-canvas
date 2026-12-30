import { useEffect, useRef, useState } from 'react';
import { useCurrentEditor } from '@tiptap/react';
import { Button, ConnectionNotice, ConnectionNoticeSlot } from '@canvas/design';
import { askBeforeLeaving } from '../../lib/openSessions';
import { useConnection, useGone, useNotUtf8 } from '../../lib/useSession';
import { useSession } from '../../editor/Editor';

/** How long "Back online" stays before it goes. */
const BACK_MS = 4000;

/**
 * Says so when the studio stops: the page stays editable and keeps the text, and it syncs on return.
 * Also asks before the tab closes while edits have not reached the studio.
 */
export function ConnectionBanner() {
  const { status, synced, hasUnsyncedEdits, problem } = useConnection();
  const session = useSession();
  const { editor } = useCurrentEditor();
  const gone = useGone();
  const notUtf8 = useNotUtf8();
  const [back, setBack] = useState(false);
  const wasOffline = useRef(false);
  /** A page that is only being opened was not offline before. */
  const wasThere = useRef(false);
  const offline = status === 'offline';

  useEffect(() => {
    if (offline) {
      wasOffline.current = wasThere.current;
      setBack(false);
      return;
    }
    if (synced) wasThere.current = true;
    if (wasOffline.current && status === 'connected' && synced && !hasUnsyncedEdits) {
      wasOffline.current = false;
      setBack(true);
      const t = setTimeout(() => setBack(false), BACK_MS);
      return () => clearTimeout(t);
    }
  }, [offline, status, synced, hasUnsyncedEdits]);

  useEffect(() => {
    if (!hasUnsyncedEdits) return;
    addEventListener('beforeunload', askBeforeLeaving);
    return () => removeEventListener('beforeunload', askBeforeLeaving);
  }, [hasUnsyncedEdits]);

  return (
    <ConnectionNoticeSlot>
      {offline && (
        <ConnectionNotice tone="offline">
          {problem
            ? `The canvas cannot open this file again. ${problem} Your document stays here, and is saved once the file is fixed.`
            : synced
              ? 'The canvas has stopped. Your document stays here, and is saved once it is back.'
              : 'The canvas has stopped. This document opens once it is back.'}
        </ConnectionNotice>
      )}
      {!offline && notUtf8 && (
        <ConnectionNotice tone="offline">
          The file was changed outside the canvas and is no longer UTF-8 text. What you write here
          is not saved until the file is UTF-8 again. The AI can convert it for you.
        </ConnectionNotice>
      )}
      {!offline && !notUtf8 && gone && (
        <ConnectionNotice tone="offline">
          <span>
            The file was moved or deleted outside the canvas. What you write here is not saved.{' '}
            <a href="./">See all files</a>
          </span>
          <Button
            size="sm"
            onClick={() => {
              session.meta.delete('gone');
              editor?.commands.focus(undefined, { scrollIntoView: false });
            }}
          >
            Save it here again
          </Button>
        </ConnectionNotice>
      )}
      {!offline && !gone && !notUtf8 && back && (
        <ConnectionNotice tone="back">Back online. Your changes are saved.</ConnectionNotice>
      )}
    </ConnectionNoticeSlot>
  );
}
