import { useEffect, useState } from 'react';

/** Wide enough for the comment and suggestion rail beside the page; below this, panels and docks. */
export const WIDE = '(min-width: 1240px)';

/** Whether a media query matches now, following changes. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setMatches(mq.matches);
    mq.addEventListener('change', on);
    on();
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}
