// A recording stand-in for CanvasRenderingContext2D. Every method call and every property assignment is logged
// in `calls` (property assignments as "set <name>"). measureText is deterministic: width = characters * font px * 0.6.

export interface Call {
  name: string;
  args: unknown[];
}

export interface MockContext extends CanvasRenderingContext2D {
  readonly calls: Call[];
  /** Calls with this name, in order. Property assignments are named "set fillStyle" and so on. */
  named(name: string): Call[];
  count(name: string): number;
  /** Forgets the log (the current property values stay). */
  reset(): void;
}

const METHODS = [
  'save', 'restore', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'rect', 'arc', 'arcTo', 'ellipse', 'roundRect',
  'quadraticCurveTo', 'bezierCurveTo', 'fill', 'stroke', 'clip', 'fillRect', 'strokeRect', 'clearRect',
  'fillText', 'strokeText', 'setLineDash', 'setTransform', 'resetTransform', 'transform', 'translate', 'scale', 'rotate',
];

export function createMockContext(charWidthFactor = 0.6): MockContext {
  const calls: Call[] = [];
  const values: Record<string, unknown> = {
    font: '10px sans-serif',
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    textAlign: 'start',
    textBaseline: 'alphabetic',
  };

  const members: Record<string, unknown> = {
    calls,
    named: (name: string): Call[] => calls.filter((c) => c.name === name),
    count: (name: string): number => calls.filter((c) => c.name === name).length,
    reset: (): void => {
      calls.length = 0;
    },
    measureText: (text: string): { width: number } => {
      calls.push({ name: 'measureText', args: [text] });
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(String(values.font))?.[1] ?? 10);
      return { width: text.length * size * charWidthFactor };
    },
  };
  for (const name of METHODS) {
    members[name] = (...args: unknown[]): void => {
      calls.push({ name, args });
    };
  }

  return new Proxy(members, {
    get: (target, prop: string) => (prop in target ? target[prop] : values[prop]),
    set: (_target, prop: string, value: unknown) => {
      calls.push({ name: `set ${prop}`, args: [value] });
      values[prop] = value;
      return true;
    },
  }) as unknown as MockContext;
}
