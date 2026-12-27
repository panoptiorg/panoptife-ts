// The functions that the code of the project can reach. A package has many
// others, and what they do says nothing about the project.
import { Site, type Fn } from './ir.js';
import type { Project } from './project.js';

export function reached(fns: readonly Fn[], p: Project): Fn[] {
  const start = new Map<string, Fn>();
  const found = new Set<Fn>();
  const work: Fn[] = [];
  const add = (fn: Fn | undefined): void => {
    if (!fn || found.has(fn)) return;
    found.add(fn);
    work.push(fn);
  };
  for (const [n, fn] of p.code) {
    if (n.kind === n.getSourceFile().kind) start.set(fn.file, fn);
    if (!p.isInstalled(n.getSourceFile())) add(fn);
  }
  while (work.length) {
    const fn = work.pop()!;
    add(start.get(fn.file));
    for (const f of fn.later) add(f);
    for (const b of fn.blocks) {
      for (const x of b.items) {
        const isCall = x instanceof Site;
        if (isCall) for (const t of x.targets) add(t.fn);
        for (const v of isCall ? [...x.args, x.value, x.receiver] : [x.from, x.to]) {
          if (!v) continue;
          add(v.now.fn);
          // a variable of a module gets its value when the module starts
          const symbol = v.now.symbol;
          if (symbol) add(start.get(symbol.slice(0, symbol.lastIndexOf(':'))));
        }
      }
      for (const j of b.joins) for (const w of j.joined ?? []) add(w.value.now.fn);
      add(b.returns?.now.fn);
    }
  }
  return fns.filter((fn) => found.has(fn));
}
