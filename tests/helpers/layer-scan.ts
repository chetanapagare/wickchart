import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

export type Rule = 'bare-import' | 'import-outside-core' | 'dom-or-host-global' | 'nondeterministic-call';

export interface Violation {
  file: string;
  rule: Rule;
  detail: string;
}

/** Globals that tie code to a browser or to Node. The portable core must not touch them. */
const FORBIDDEN_GLOBALS = [
  'window', 'document', 'navigator', 'localStorage', 'sessionStorage',
  'HTMLElement', 'HTMLCanvasElement', 'CanvasRenderingContext2D', 'OffscreenCanvas',
  'ResizeObserver', 'MutationObserver', 'IntersectionObserver',
  'PointerEvent', 'MouseEvent', 'TouchEvent', 'WheelEvent', 'KeyboardEvent',
  'requestAnimationFrame', 'cancelAnimationFrame',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'process', 'Buffer', 'require', 'fetch', 'WebSocket',
];

/** Clock and randomness reads make the core non-deterministic; inject them instead. */
const NONDETERMINISTIC = [/\bDate\.now\s*\(/, /\bperformance\.now\s*\(/, /\bMath\.random\s*\(/];

// Whole word, not a property access (`a.window`), and not an object key or type member (`{ window: 1 }`).
// Real uses of a DOM or Node global are also caught by `tsc -p tsconfig.core.json`, which has no DOM or Node typings.
const GLOBALS_RE = new RegExp(`(?<![\\w$.])(?:${FORBIDDEN_GLOBALS.join('|')})(?![\\w$])(?!\\s*\\??\\s*:)`, 'g');

// A string literal, or a block comment, or a line comment. Strings are matched first so that
// "//" inside a string is not mistaken for a comment.
const TOKEN = /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

const stripComments = (source: string): string => source.replace(TOKEN, (_m, str?: string) => str ?? ' ');
const stripCommentsAndStrings = (source: string): string => source.replace(TOKEN, (_m, str?: string) => (str ? '""' : ' '));

const IMPORT_PATTERNS = [
  /\bfrom\s*(['"])([^'"\n]+)\1/g,
  /\bimport\s*(['"])([^'"\n]+)\1/g,
  /\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g,
  /\brequire\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g,
];

export function importSpecifiers(source: string): string[] {
  const text = stripComments(source);
  const specifiers: string[] = [];
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of text.matchAll(pattern)) specifiers.push(match[2]!);
  }
  return specifiers;
}

/** Checks one source file against the layer rules. `coreRoot` is the src/core directory. */
export function scanSource(file: string, source: string, coreRoot: string): Violation[] {
  const violations: Violation[] = [];

  for (const specifier of importSpecifiers(source)) {
    if (!specifier.startsWith('.')) {
      violations.push({ file, rule: 'bare-import', detail: `imports "${specifier}": core has no dependencies and no host modules` });
      continue;
    }
    const rel = relative(coreRoot, resolve(dirname(file), specifier));
    if (rel.startsWith('..') || isAbsolute(rel)) {
      violations.push({ file, rule: 'import-outside-core', detail: `imports "${specifier}", which resolves outside src/core` });
    }
  }

  const code = stripCommentsAndStrings(source);
  for (const match of code.matchAll(GLOBALS_RE)) {
    violations.push({ file, rule: 'dom-or-host-global', detail: `uses "${match[0]}"` });
  }
  for (const pattern of NONDETERMINISTIC) {
    const match = pattern.exec(code);
    if (match) violations.push({ file, rule: 'nondeterministic-call', detail: `calls ${match[0].replace(/\s*\($/, '()')}` });
  }
  return violations;
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else yield path;
  }
}

/** Scans every source file under `coreRoot` (test files excluded). */
export function scanCoreDir(coreRoot: string): Violation[] {
  const root = resolve(coreRoot);
  if (!existsSync(root)) return [];
  return [...walk(root)]
    .filter((file) => /\.(ts|tsx|js|mjs)$/.test(file) && !/\.test\./.test(file))
    .flatMap((file) => scanSource(file, readFileSync(file, 'utf8'), root));
}
