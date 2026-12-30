import { describe, expect, it } from 'vitest';
import { SVG_ELEMENTS } from '@doc-canvas/diagram/elements';
import { CANVAS_SVG_ELEMENTS } from '../src/features/diagrams/sanitize';

describe('the canvas SVG allowlist', () => {
  it('keeps every element the diagram validator allows', () => {
    const missing = [...SVG_ELEMENTS].filter((n) => !CANVAS_SVG_ELEMENTS.has(n.toLowerCase()));
    expect(missing).toEqual([]);
  });

  it('never allows an element that can run code, fetch or embed', () => {
    const risky = [
      'script',
      'foreignobject',
      'image',
      'a',
      'iframe',
      'object',
      'embed',
      'style',
      'animate',
      'animatemotion',
      'animatetransform',
      'set',
      'feimage',
      'video',
      'audio',
      'link',
      'meta',
    ];
    expect(risky.filter((n) => CANVAS_SVG_ELEMENTS.has(n))).toEqual([]);
    const validator = new Set([...SVG_ELEMENTS].map((n) => n.toLowerCase()));
    expect(risky.filter((n) => validator.has(n))).toEqual([]);
  });
});
