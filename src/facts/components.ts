// Files that are not plain TypeScript: Svelte components, and modules with the
// names that Svelte gives a meaning (`counter.svelte.ts` with `$state`).
import * as path from 'node:path';
import { Changed } from './rewrite.js';
import { HELPERS, withoutRunes } from './runes.js';
import { componentName, componentText } from './svelte.js';

/** The file as TypeScript; undefined when it is plain TypeScript already. */
export function plainTypeScript(rel: string, text: string): Changed | undefined {
  if (rel.endsWith('.svelte')) {
    const component = componentText(text, componentName(path.posix.basename(rel)), HELPERS);
    const plain = withoutRunes(component.text, true);
    return new Changed(text, plain.text, [plain, component]);
  }
  if (!/\.svelte\.[jt]s$/.test(rel)) return undefined;
  const plain = withoutRunes(text, false);
  return new Changed(text, `${plain.text}\ndeclare function $$derived<T>(f: () => T): T;\n`, [plain]);
}
