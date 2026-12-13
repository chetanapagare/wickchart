import { describe, expect, it } from 'vitest';
import { DisposableBag } from '../../../src/platform/disposable';

describe('DisposableBag', () => {
  it('runs every disposer once, newest first, and is empty afterwards', () => {
    const bag = new DisposableBag();
    const order: number[] = [];
    bag.add(() => order.push(1));
    bag.add(() => order.push(2));
    expect(bag.size).toBe(2);
    bag.dispose();
    expect(order).toEqual([2, 1]);
    expect(bag.size).toBe(0);
    bag.dispose();
    expect(order).toEqual([2, 1]);
  });

  it('keeps disposing when one disposer throws', () => {
    const bag = new DisposableBag();
    const ran: string[] = [];
    bag.add(() => ran.push('first'));
    bag.add(() => {
      throw new Error('boom');
    });
    bag.add(() => ran.push('last'));
    expect(() => bag.dispose()).not.toThrow();
    expect(ran).toEqual(['last', 'first']);
  });

  it('disposes at once anything added after disposal', () => {
    const bag = new DisposableBag();
    bag.dispose();
    let ran = false;
    bag.add(() => {
      ran = true;
    });
    expect(ran).toBe(true);
    expect(bag.size).toBe(0);
  });

  it('lets a single disposer be removed again by the function it returned', () => {
    const bag = new DisposableBag();
    let ran = false;
    const remove = bag.add(() => {
      ran = true;
    });
    remove();
    bag.dispose();
    expect(ran).toBe(false);
  });
});
