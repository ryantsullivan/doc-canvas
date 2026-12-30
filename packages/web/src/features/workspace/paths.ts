/** `Q3 launch plan` → `q3-launch-plan.md`, in `folder`. */
export function pathFor(name: string, folder: string): string {
  const words = name
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  // Whole characters only, and few enough that no script makes a name too long for a disk.
  const slug = Array.from(words).slice(0, 60).join('').replace(/-+$/, '') || 'untitled';
  return `${folder ? `${folder}/` : ''}${slug}.md`;
}

/** Why a path cannot be a new doc, in a plain sentence, or null when it can. */
export function pathProblem(path: string): string | null {
  const p = path.trim();
  if (!p) return 'Give the document a file name.';
  if (!/\.md$/i.test(p)) return 'The file name must end in .md.';
  if (p.startsWith('/') || /^[a-z]:/i.test(p) || p.includes('\\'))
    return 'Use a path inside the project, such as notes/plan.md.';
  if (p.split('/').some((s) => s === '..' || s === '.' || s === '' || s.startsWith('.')))
    return 'Use a path inside the project without hidden folders, such as notes/plan.md.';
  return null;
}

/** The file of a new doc with this title: beside a taken name, the next one with a number. */
export function freePath(title: string, n: number): string {
  return pathFor(title, '').replace(/\.md$/, n > 1 ? `-${n}.md` : '.md');
}
