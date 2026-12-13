import { describe, expect, it } from 'vitest';
import * as scale from '../../../src/core/scale';
import type { BarRange, NiceTicks, PricePadding, PriceRange, PriceScaleState, TimeScaleLimits, TimeScaleState } from '../../../src/core/scale';

describe('scale barrel', () => {
  it('re-exports every function and constant of the time and price scales', () => {
    expect(Object.keys(scale).sort()).toEqual(
      [
        'DEFAULT_PRICE_PADDING',
        'DEFAULT_RIGHT_MARGIN_BARS',
        'DEFAULT_TIME_LIMITS',
        'autoFitRange',
        'barIndexAtX',
        'clampRightIndex',
        'clampSpacing',
        'createPriceScale',
        'createTimeScale',
        'dragScale',
        'fitAll',
        'formatPrice',
        'indexToX',
        'isLastBarVisible',
        'niceTicks',
        'panByBars',
        'panByPixels',
        'priceToY',
        'resetToAuto',
        'resizeHeight',
        'resizeWidth',
        'scaleRange',
        'scrollToLatest',
        'setManualRange',
        'shiftRange',
        'visibleBars',
        'visibleIndexRange',
        'withVisibleBars',
        'xToIndex',
        'yToPrice',
        'zoomAt',
      ].sort(),
    );
  });

  it('re-exports the shared types', () => {
    // Compile-time check: these names must be importable from the barrel as types.
    const shapes: [TimeScaleState, TimeScaleLimits, BarRange, PriceRange, PriceScaleState, NiceTicks, PricePadding] = [
      { width: 1, barSpacing: 1, rightIndex: 0 },
      scale.DEFAULT_TIME_LIMITS,
      { first: 0, last: 0 },
      { min: 0, max: 1 },
      scale.createPriceScale(10, { min: 0, max: 1 }),
      { step: 1, decimals: 0, values: [] },
      scale.DEFAULT_PRICE_PADDING,
    ];
    expect(shapes).toHaveLength(7);
  });
});
