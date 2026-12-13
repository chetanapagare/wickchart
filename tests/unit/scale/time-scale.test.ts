import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RIGHT_MARGIN_BARS,
  DEFAULT_TIME_LIMITS,
  barIndexAtX,
  clampRightIndex,
  clampSpacing,
  createTimeScale,
  fitAll,
  indexToX,
  isLastBarVisible,
  panByBars,
  panByPixels,
  resizeWidth,
  scrollToLatest,
  visibleBars,
  visibleIndexRange,
  xToIndex,
  zoomAt,
} from '../../../src/core/scale/time-scale';
import type { TimeScaleLimits, TimeScaleState } from '../../../src/core/scale/types';

const LIMITS = DEFAULT_TIME_LIMITS;
const LENGTH = 100;

/** 100 bars (indices 0..99) and 3 bars of empty space on the right: x = width is index 102. */
const S: TimeScaleState = { width: 800, barSpacing: 8, rightIndex: 102 };

const close = (actual: number, expected: number, tolerance = 1e-9): void => {
  expect(Math.abs(actual - expected)).toBeLessThan(tolerance);
};

describe('defaults', () => {
  it('match the contract', () => {
    expect(DEFAULT_RIGHT_MARGIN_BARS).toBe(3);
    expect(DEFAULT_TIME_LIMITS).toEqual({ minBarSpacing: 0.5, maxBarSpacing: 100, maxRightOffsetBars: 30, minVisibleBars: 2 });
  });
});

describe('createTimeScale', () => {
  it('starts at the newest bar with the default margin and spacing', () => {
    expect(createTimeScale(800, LENGTH)).toEqual({ width: 800, barSpacing: 8, rightIndex: 102 });
  });

  it('clamps the requested spacing to the limits', () => {
    expect(createTimeScale(800, LENGTH, LIMITS, 1000).barSpacing).toBe(100);
    expect(createTimeScale(800, LENGTH, LIMITS, 0.01).barSpacing).toBe(0.5);
    expect(createTimeScale(800, LENGTH, LIMITS, 20).barSpacing).toBe(20);
  });

  it('puts the right margin after a single bar', () => {
    expect(createTimeScale(800, 1).rightIndex).toBe(3);
  });

  it('copes with no bars at all', () => {
    expect(createTimeScale(800, 0).rightIndex).toBe(DEFAULT_RIGHT_MARGIN_BARS - 1);
  });

  it('clamps the right index with the limits it was given', () => {
    const tight: TimeScaleLimits = { ...LIMITS, maxRightOffsetBars: 1 };
    expect(createTimeScale(800, 10, tight).rightIndex).toBe(10);
  });
});

describe('indexToX and xToIndex', () => {
  it('put rightIndex at x = width (the right edge is the anchor)', () => {
    expect(indexToX(S, S.rightIndex)).toBe(800);
    expect(indexToX(S, S.rightIndex - 1)).toBe(792);
    expect(xToIndex(S, 800)).toBe(102);
  });

  it('map the newest bar and the left edge to known pixels', () => {
    expect(indexToX(S, 99)).toBe(776);
    expect(indexToX(S, 2)).toBe(0);
    expect(xToIndex(S, 776)).toBe(99);
    expect(xToIndex(S, 0)).toBe(2);
  });

  it('round-trip: xToIndex(indexToX(i)) is i', () => {
    for (const index of [-3, 0, 0.25, 1.5, 50, 99.75, 102, 5000.125]) {
      close(xToIndex(S, indexToX(S, index)), index);
    }
  });

  it('grow to the right with the index', () => {
    expect(indexToX(S, 51)).toBeGreaterThan(indexToX(S, 50));
    expect(indexToX(S, 51) - indexToX(S, 50)).toBe(8);
  });
});

describe('visibleIndexRange', () => {
  it('returns the fractional indices at x = 0 and x = width', () => {
    expect(visibleIndexRange(S)).toEqual({ from: 2, to: 102 });
  });

  it('follows zoom: wider bars show fewer indices', () => {
    const { from, to } = visibleIndexRange({ ...S, barSpacing: 16 });
    expect(to - from).toBe(50);
  });
});

describe('visibleBars', () => {
  it('clips the right end to the last bar', () => {
    expect(visibleBars(S, LENGTH)).toEqual({ first: 2, last: 99 });
  });

  it('clips the left end to bar 0 and shows a short series whole', () => {
    expect(visibleBars({ width: 800, barSpacing: 8, rightIndex: 52 }, 50)).toEqual({ first: 0, last: 49 });
  });

  it('is null when there are no bars', () => {
    expect(visibleBars(S, 0)).toBeNull();
  });

  it('handles one bar', () => {
    expect(visibleBars({ width: 800, barSpacing: 8, rightIndex: 3 }, 1)).toEqual({ first: 0, last: 0 });
  });

  it('is null when every bar is off screen, on either side', () => {
    expect(visibleBars({ width: 100, barSpacing: 10, rightIndex: -5 }, 10)).toBeNull();
    expect(visibleBars({ width: 100, barSpacing: 10, rightIndex: 1000 }, 10)).toBeNull();
  });

  it('counts a bar centred on an edge (half of it is visible)', () => {
    const edge: TimeScaleState = { width: 100, barSpacing: 10, rightIndex: 10 };
    expect(indexToX(edge, 0)).toBe(0);
    expect(indexToX(edge, 10)).toBe(100);
    expect(visibleBars(edge, 20)).toEqual({ first: 0, last: 10 });
  });

  it('counts a bar that only touches an edge, but not one entirely outside', () => {
    // rightIndex 10.5: bar 0 spans x = -10..0 (touches the left edge), bar 11 spans x = 100..110 (touches the right edge).
    expect(visibleBars({ width: 100, barSpacing: 10, rightIndex: 10.5 }, 20)).toEqual({ first: 0, last: 11 });
    // rightIndex 11: bar 0 spans x = -15..-5, entirely outside.
    expect(visibleBars({ width: 100, barSpacing: 10, rightIndex: 11 }, 20)).toEqual({ first: 1, last: 11 });
    // rightIndex 9.5: bar 10 spans x = 100..110 and touches the right edge. At 9.4 it spans x = 101..111: outside.
    expect(visibleBars({ width: 100, barSpacing: 10, rightIndex: 9.5 }, 20)).toEqual({ first: 0, last: 10 });
    expect(visibleBars({ width: 100, barSpacing: 10, rightIndex: 9.4 }, 20)).toEqual({ first: 0, last: 9 });
  });
});

describe('clampSpacing', () => {
  it('limits spacing at both ends and leaves the inside alone', () => {
    expect(clampSpacing(0.1, LIMITS)).toBe(0.5);
    expect(clampSpacing(250, LIMITS)).toBe(100);
    expect(clampSpacing(8, LIMITS)).toBe(8);
  });
});

describe('clampRightIndex', () => {
  // Length 100: maxRight = 99 + 30 = 129, minRight = min(129, 2 - 1) = 1.
  it('limits the right index at both ends', () => {
    expect(clampRightIndex({ ...S, rightIndex: 500 }, LENGTH, LIMITS).rightIndex).toBe(129);
    expect(clampRightIndex({ ...S, rightIndex: -50 }, LENGTH, LIMITS).rightIndex).toBe(1);
    expect(clampRightIndex({ ...S, rightIndex: 50 }, LENGTH, LIMITS).rightIndex).toBe(50);
  });

  it('keeps both limits sensible for a one-bar series', () => {
    expect(clampRightIndex({ ...S, rightIndex: 500 }, 1, LIMITS).rightIndex).toBe(30);
    expect(clampRightIndex({ ...S, rightIndex: -5 }, 1, LIMITS).rightIndex).toBe(1);
  });

  it('lets the maximum win when the limits cross', () => {
    const tight: TimeScaleLimits = { ...LIMITS, maxRightOffsetBars: 0, minVisibleBars: 5 };
    expect(clampRightIndex({ ...S, rightIndex: 50 }, 3, tight).rightIndex).toBe(2);
    expect(clampRightIndex({ ...S, rightIndex: -50 }, 3, tight).rightIndex).toBe(2);
  });

  it('returns the state unchanged (as a new object) when there are no bars', () => {
    const state = { ...S, rightIndex: -50 };
    const result = clampRightIndex(state, 0, LIMITS);
    expect(result).toEqual(state);
    expect(result).not.toBe(state);
  });

  it('only changes rightIndex', () => {
    expect(clampRightIndex({ ...S, rightIndex: 500 }, LENGTH, LIMITS)).toEqual({ width: 800, barSpacing: 8, rightIndex: 129 });
  });
});

describe('panByPixels', () => {
  it('moves content with the pointer: dx > 0 reveals older bars', () => {
    const panned = panByPixels(S, 80, LENGTH, LIMITS);
    expect(panned.rightIndex).toBe(92);
    expect(visibleIndexRange(panned).from).toBeLessThan(visibleIndexRange(S).from);
  });

  it('dx < 0 reveals newer bars', () => {
    expect(panByPixels(S, -40, LENGTH, LIMITS).rightIndex).toBe(107);
  });

  it('stops at both limits', () => {
    expect(panByPixels(S, 1e6, LENGTH, LIMITS).rightIndex).toBe(1);
    expect(panByPixels(S, -1e6, LENGTH, LIMITS).rightIndex).toBe(129);
  });

  it('keeps width and spacing', () => {
    const panned = panByPixels(S, 10, LENGTH, LIMITS);
    expect([panned.width, panned.barSpacing]).toEqual([800, 8]);
  });
});

describe('panByBars', () => {
  it('moves toward newer bars when positive', () => {
    expect(panByBars(S, 5, LENGTH, LIMITS).rightIndex).toBe(107);
    expect(panByBars(S, -10, LENGTH, LIMITS).rightIndex).toBe(92);
  });

  it('stops at both limits', () => {
    expect(panByBars(S, 1000, LENGTH, LIMITS).rightIndex).toBe(129);
    expect(panByBars(S, -1000, LENGTH, LIMITS).rightIndex).toBe(1);
  });
});

describe('zoomAt', () => {
  it('widens the bars when factor > 1 and keeps the index under the anchor', () => {
    const anchorX = 400;
    const zoomed = zoomAt(S, 1.5, anchorX, LENGTH, LIMITS);
    expect(zoomed.barSpacing).toBe(12);
    close(xToIndex(zoomed, anchorX), xToIndex(S, anchorX));
  });

  it('narrows the bars when factor < 1 and keeps the anchor', () => {
    const zoomed = zoomAt(S, 0.5, 700, LENGTH, LIMITS);
    expect(zoomed.barSpacing).toBe(4);
    close(xToIndex(zoomed, 700), xToIndex(S, 700));
  });

  it('leaves the right edge alone when anchored there', () => {
    expect(zoomAt(S, 2, S.width, LENGTH, LIMITS).rightIndex).toBe(S.rightIndex);
  });

  it('keeps the left edge index when anchored at x = 0', () => {
    close(visibleIndexRange(zoomAt(S, 1.5, 0, LENGTH, LIMITS)).from, visibleIndexRange(S).from);
  });

  it('respects the spacing limits', () => {
    expect(zoomAt(S, 100, 400, LENGTH, LIMITS).barSpacing).toBe(100);
    expect(zoomAt(S, 0.001, 400, LENGTH, LIMITS).barSpacing).toBe(0.5);
  });

  it('still keeps the anchor when the spacing limit cuts the zoom short', () => {
    const zoomed = zoomAt(S, 100, 400, LENGTH, LIMITS);
    close(xToIndex(zoomed, 400), xToIndex(S, 400));
  });

  it('clamps the right index when zooming out would leave too much empty space', () => {
    const zoomed = zoomAt({ width: 800, barSpacing: 8, rightIndex: 100 }, 0.5, 0, LENGTH, LIMITS);
    expect(zoomed.barSpacing).toBe(4);
    expect(zoomed.rightIndex).toBe(129);
  });

  it('ignores a factor that is zero, negative or not finite', () => {
    for (const factor of [0, -2, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const result = zoomAt(S, factor, 400, LENGTH, LIMITS);
      expect(result).toEqual(S);
      expect(result).not.toBe(S);
    }
  });
});

describe('resizeWidth', () => {
  it('keeps the right edge: spacing and rightIndex stay, only width changes', () => {
    const wider = resizeWidth(S, 1000, LENGTH, LIMITS);
    expect(wider).toEqual({ width: 1000, barSpacing: 8, rightIndex: 102 });
    expect(indexToX(wider, wider.rightIndex)).toBe(1000);
  });

  it('shows more bars on the left when wider and fewer when narrower', () => {
    expect(visibleIndexRange(resizeWidth(S, 1000, LENGTH, LIMITS)).from).toBe(-23);
    expect(visibleIndexRange(resizeWidth(S, 400, LENGTH, LIMITS)).from).toBe(52);
  });
});

describe('scrollToLatest', () => {
  const panned = { ...S, rightIndex: 50 };

  it('puts the default margin right of the newest bar', () => {
    expect(scrollToLatest(panned, LENGTH, LIMITS)).toEqual({ width: 800, barSpacing: 8, rightIndex: 102 });
  });

  it('honours a custom margin', () => {
    expect(scrollToLatest(panned, LENGTH, LIMITS, 0).rightIndex).toBe(99);
    expect(scrollToLatest(panned, LENGTH, LIMITS, 10).rightIndex).toBe(109);
  });

  it('clamps an oversized margin to the limit', () => {
    expect(scrollToLatest(panned, LENGTH, LIMITS, 100).rightIndex).toBe(129);
  });

  it('works with no bars', () => {
    expect(scrollToLatest(panned, 0, LIMITS).rightIndex).toBe(DEFAULT_RIGHT_MARGIN_BARS - 1);
  });
});

describe('fitAll', () => {
  it('sets the spacing so that every bar and the margin fit the width', () => {
    const fitted = fitAll({ ...S, barSpacing: 50 }, 97, LIMITS);
    expect(fitted).toEqual({ width: 800, barSpacing: 8, rightIndex: 99 });
    expect(visibleBars(fitted, 97)).toEqual({ first: 0, last: 96 });
  });

  it('clamps the spacing at both ends', () => {
    expect(fitAll(S, 2, LIMITS).barSpacing).toBe(100);
    expect(fitAll(S, 100000, LIMITS).barSpacing).toBe(0.5);
  });

  it('honours a custom margin', () => {
    expect(fitAll(S, 80, LIMITS, 0)).toEqual({ width: 800, barSpacing: 10, rightIndex: 79 });
  });

  it('never produces NaN or Infinity, even with nothing to fit', () => {
    const empty = fitAll(S, 0, LIMITS, 0);
    expect(Number.isFinite(empty.barSpacing)).toBe(true);
    expect(Number.isFinite(empty.rightIndex)).toBe(true);
    expect(Number.isFinite(fitAll({ ...S, width: 0 }, 0, LIMITS, 0).barSpacing)).toBe(true);
  });
});

describe('isLastBarVisible', () => {
  it('is true when the newest bar is inside the plot', () => {
    expect(isLastBarVisible(S, LENGTH)).toBe(true);
  });

  it('is inclusive at the right edge and false just beyond it', () => {
    expect(isLastBarVisible({ ...S, rightIndex: 99 }, LENGTH)).toBe(true);
    expect(isLastBarVisible({ ...S, rightIndex: 98.9 }, LENGTH)).toBe(false);
  });

  it('is inclusive at the left edge and false just beyond it', () => {
    expect(isLastBarVisible({ ...S, rightIndex: 199 }, LENGTH)).toBe(true);
    expect(isLastBarVisible({ ...S, rightIndex: 199.5 }, LENGTH)).toBe(false);
  });

  it('is false with no bars', () => {
    expect(isLastBarVisible(S, 0)).toBe(false);
  });
});

describe('barIndexAtX', () => {
  it('returns the nearest bar', () => {
    const centre = indexToX(S, 50);
    expect(barIndexAtX(S, centre, LENGTH)).toBe(50);
    expect(barIndexAtX(S, centre + 3.9, LENGTH)).toBe(50);
    expect(barIndexAtX(S, centre - 3.9, LENGTH)).toBe(50);
    expect(barIndexAtX(S, centre + 4.1, LENGTH)).toBe(51);
    expect(barIndexAtX(S, centre - 4.1, LENGTH)).toBe(49);
  });

  it('is null without bars', () => {
    expect(barIndexAtX(S, 400, 0)).toBeNull();
  });

  it('is null left of the first bar and right of the last', () => {
    expect(barIndexAtX(S, indexToX(S, -0.6), LENGTH)).toBeNull();
    expect(barIndexAtX(S, indexToX(S, 99.6), LENGTH)).toBeNull();
    expect(barIndexAtX(S, S.width, LENGTH)).toBeNull();
  });

  it('keeps the first and last bars selectable and never returns -0', () => {
    expect(barIndexAtX(S, indexToX(S, -0.4), LENGTH)).toBe(0);
    expect(barIndexAtX(S, indexToX(S, 99.4), LENGTH)).toBe(99);
  });

  it('is null for an x that is not a number', () => {
    expect(barIndexAtX(S, Number.NaN, LENGTH)).toBeNull();
  });
});

describe('purity', () => {
  it('never mutates its arguments and returns new objects', () => {
    const state = Object.freeze({ ...S });
    const limits = Object.freeze({ ...LIMITS });
    const results = [
      clampRightIndex(state, LENGTH, limits),
      clampRightIndex(state, 0, limits),
      panByPixels(state, 10, LENGTH, limits),
      panByBars(state, 1, LENGTH, limits),
      zoomAt(state, 1.2, 100, LENGTH, limits),
      zoomAt(state, 0, 100, LENGTH, limits),
      resizeWidth(state, 500, LENGTH, limits),
      scrollToLatest(state, LENGTH, limits),
      fitAll(state, LENGTH, limits),
    ];
    for (const result of results) expect(result).not.toBe(state);
    expect(state).toEqual(S);
    expect(limits).toEqual(LIMITS);
  });
});
