// What the branches of a function tell. After `if (!isId(x)) return;` the call
// isId(x) gave true. Each way out of the block with the branch says so. Then the
// engine can join the ways of several checks, and it can tell what a caller
// knows when this function ended with true.
import { Outcome, TypeClass } from '../flowir/pb.js';
import type { BlockObj, CheckObj } from '../flowir/package.js';
import type { Block, Fn, Site, Value } from './ir.js';

export class Checks {
  constructor(
    private readonly fn: Fn,
    private readonly node: (v: Value) => number,
    private readonly sites: ReadonlyMap<Site, number>,
  ) {}

  state(b: Block, out: BlockObj): void {
    const joined = b.joins.filter((j) => j.now === j && isJoin(j)).flatMap((j) =>
      j.joined!.flatMap(({ from, value }) =>
        this.outcomes(value).map(({ outcome, onlyWhen }) => ({ value: this.node(j), outcome, onlyWhen, from: from!.id + 1 })),
      ),
    );
    if (joined.length) out.joined = joined;
    if (b.test && b.succs.length === 2 && b.succs[0] !== b.succs[1]) {
      const checks = [true, false].flatMap((is, way) => {
        const c = this.truth(b.test!, is);
        return c ? [{ ...c, way }] : [];
      });
      if (checks.length) out.checks = checks;
    }
    if (b.end === 'return' && this.fn.result.type.cls === TypeClass.BOOL) out.endings = this.endings(b);
  }

  /** How the function can end after the block. */
  private endings(b: Block): BlockObj['endings'] {
    const v = b.returns?.now;
    if (!v) return [{ result: 0, outcome: Outcome.FALSE, onlyWhen: [] }];
    if (!b.joins.includes(v) || !isJoin(v)) return this.outcomes(v).map((o) => ({ result: 0, ...o }));
    return v.joined!.flatMap(({ from, value }) => this.outcomes(value).map((o) => ({ result: 0, ...o, from: from!.id + 1 })));
  }

  /** Each outcome that the value can have, with what is true then. */
  private outcomes(v0: Value): Array<{ outcome: number; onlyWhen: CheckObj[] }> {
    const v = v0.now;
    if (v.isConst) return [{ outcome: v.text === 'true' ? Outcome.TRUE : Outcome.FALSE, onlyWhen: [] }];
    return [true, false].map((is) => {
      const c = this.truth(v, is);
      return { outcome: is ? Outcome.TRUE : Outcome.FALSE, onlyWhen: c ? [c] : [] };
    });
  }

  /** What is true when the value of a condition is true, or false. */
  private truth(v0: Value, is: boolean): CheckObj | undefined {
    const v = v0.now;
    if (v.isConst) return undefined;
    const t = v.tells;
    if (t && 'same' in t) return this.truth(t.same, is === t.when);
    if (t) {
      const x = t.constant.now;
      return is === t.when && !x.isConst ? { value: this.node(x) } : undefined;
    }
    const isText = v.type.cls !== TypeClass.BOOL && v.type.cls !== TypeClass.INTERFACE;
    const outcome = isText ? (is ? Outcome.NOT_NIL : Outcome.NIL) : is ? Outcome.TRUE : Outcome.FALSE;
    if (isJoin(v)) return { value: this.node(v), outcome, joined: true };
    const site = v.site && this.sites.get(v.site);
    return site === undefined || v.index !== 0 ? undefined : { site, result: 0, outcome };
  }
}

/** A yes/no value that a block joins where ways meet. */
function isJoin(v: Value): boolean {
  return v.type.cls === TypeClass.BOOL && !!v.joined && v.joined.every((x) => x.from !== null);
}
