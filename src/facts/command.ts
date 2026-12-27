// `pc-fe-ts facts <folder> --out <folder>`: the facts of a project for
// `panopticode scan`.
import { Calls } from './calls.js';
import type { Fn } from './ir.js';
import { loopingFields } from './loops.js';
import { Made } from './made.js';
import { Project } from './project.js';
import { RequestCode } from './requests.js';
import { reached } from './reach.js';
import { readRows } from './rows.js';
import { writeFacts } from './write.js';

interface FactsOptions {
  folder: string;
  out: string;
  leaveOut?: RegExp;
  /** a file with the rows of the rules for a frontend, as JSON */
  rows?: string;
  version: string;
  say: (line: string) => void;
}

export function writeProject(o: FactsOptions): void {
  const p = new Project(o.folder, o.leaveOut, o.rows ? readRows(o.rows) : undefined);
  for (const w of p.warnings) o.say(w);
  const made = new Made(p);
  const fns: Fn[] = [];
  for (const [n, fn] of p.code) {
    try {
      new RequestCode(p, fn, n, made).run();
    } catch (e) {
      if (process.env.PC_FACTS_STOP) throw e;
      fn.failed = 'error';
      fn.blocks = [];
      o.say(`${fn.name}: the code is not readable: ${e instanceof Error ? e.message : String(e)}`);
    }
    fns.push(fn);
  }
  fns.push(...made.all.values(), ...p.entries.middleware.callers());
  new Calls(p, fns).run();
  const all = reached(fns, p);
  const files = writeFacts(all, p, loopingFields(p), o.out, o.version);
  o.say(`${p.files.length} files, ${all.length} functions, ${files} files of facts`);
}
