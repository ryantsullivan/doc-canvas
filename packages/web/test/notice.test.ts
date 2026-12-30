import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/lib/announce', () => ({ announce: () => {} }));
const { clearNotice, currentNotice, notify } = await import('../src/lib/notice');

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  clearNotice();
  vi.useRealTimers();
});

it('shows messages that arrive together, together', () => {
  notify('a.png could not be added.');
  notify('b.png could not be added.');
  notify('b.png could not be added.');
  expect(currentNotice()?.text).toBe('a.png could not be added.\nb.png could not be added.');
});

it('replaces an older message, and goes away by itself or when the action has worked', () => {
  notify('First.');
  vi.advanceTimersByTime(2000);
  notify('Second.');
  expect(currentNotice()?.text).toBe('Second.');
  vi.advanceTimersByTime(6000);
  expect(currentNotice()).toBeNull();
  notify('Third.');
  clearNotice();
  expect(currentNotice()).toBeNull();
});
