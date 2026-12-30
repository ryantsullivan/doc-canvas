import { createStore } from '../store';

export type ExportFormat = 'docx' | 'html';

/** One problem the checks found, as the studio's export route reports it. */
export interface ExportBlocker {
  message: string;
  quote: string;
  blockId: string;
}

export const exportChecksStore = createStore<{
  open: boolean;
  /** The doc the checks ran on: the dialog shows only over that doc. */
  path: string;
  format: ExportFormat;
  blockers: ExportBlocker[];
}>({ open: false, path: '', format: 'docx', blockers: [] });
