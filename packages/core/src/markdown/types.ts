/** ProseMirror JSON, the shape Tiptap and y-tiptap exchange. */
export interface PMMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface PMNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: PMNode[];
  marks?: PMMark[];
  text?: string;
}

export interface ParsedDocument {
  /** The YAML frontmatter between the `---` fences, without the fences, or null when there is none. */
  frontmatter: string | null;
  doc: PMNode;
}
