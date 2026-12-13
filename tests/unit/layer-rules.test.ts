import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scanCoreDir, scanSource } from '../helpers/layer-scan';

const CORE = '/p/src/core';
const FILE = '/p/src/core/data/store.ts';
const rules = (code: string): string[] => scanSource(FILE, code, CORE).map((v) => v.rule);

describe('layer-scan (the rule checker itself)', () => {
  it('flags DOM and host globals', () => {
    expect(rules('const w = window.innerWidth;')).toEqual(['dom-or-host-global']);
    expect(rules('requestAnimationFrame(tick);')).toEqual(['dom-or-host-global']);
    expect(rules('const t = setTimeout(f, 10);')).toEqual(['dom-or-host-global']);
    expect(rules('const e = process.env.X;')).toEqual(['dom-or-host-global']);
  });

  it('ignores the same words in comments, strings and property names', () => {
    expect(rules('// window and document are banned\nconst s = "window";')).toEqual([]);
    expect(rules('/* setTimeout */ const a = { window: 1 }; a.window;')).toEqual([]);
    expect(rules('const windowSize = 1; const processTick = 2;')).toEqual([]);
    expect(rules('interface View { window?: number; document: string }')).toEqual([]);
    expect(rules('const x = window;')).toEqual(['dom-or-host-global']);
    expect(rules("const url = 'http://example.com'; const n = 1;")).toEqual([]);
  });

  it('flags imports that leave src/core or pull in dependencies', () => {
    expect(rules("import { draw } from '../../render/canvas';")).toEqual(['import-outside-core']);
    expect(rules("export * from '../../platform/dom';")).toEqual(['import-outside-core']);
    expect(rules("import lodash from 'lodash';")).toEqual(['bare-import']);
    expect(rules("import fs from 'node:fs';")).toEqual(['bare-import']);
    expect(rules("const m = await import('../../api/index');")).toEqual(['import-outside-core']);
    expect(rules("import {\n  a,\n  b,\n} from '../../feed/replay';")).toEqual(['import-outside-core']);
  });

  it('allows imports inside src/core', () => {
    expect(rules("import { a } from './sibling'; import { b } from '../scale/ticks';")).toEqual([]);
    expect(rules("import type { Bar } from '../types';")).toEqual([]);
  });

  it('flags clock and randomness reads', () => {
    expect(rules('const t = Date.now();')).toEqual(['nondeterministic-call']);
    expect(rules('const t = performance.now();')).toEqual(['nondeterministic-call']);
    expect(rules('const r = Math.random();')).toEqual(['nondeterministic-call']);
    expect(rules('const d = new Date(1700000000000);')).toEqual([]);
  });
});

describe('src/core obeys the layer rules', () => {
  it('has no DOM, host, cross-layer or dependency imports and no clock reads', () => {
    const coreDir = fileURLToPath(new URL('../../src/core', import.meta.url));
    expect(scanCoreDir(coreDir)).toEqual([]);
  });
});
