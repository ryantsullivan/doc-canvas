/**
 * Screen-reader announcements through one polite live region. Several announcements in quick
 * succession are joined so none is cut off.
 */
let region: HTMLElement | null = null;
let pending: string[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

export function registerLiveRegion(el: HTMLElement | null): void {
  region = el;
}

export function announce(message: string): void {
  pending.push(message);
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (!region) return;
    // Clearing first makes assistive tech read a repeated message again.
    region.textContent = '';
    const text = pending.join(' ');
    pending = [];
    requestAnimationFrame(() => {
      if (region) region.textContent = text;
    });
  }, 150);
}
