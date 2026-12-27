// Functions that the code does not have, but that work like functions: a method
// that keeps its object, a function of a library used as a value, `resolve`.
import ts from 'typescript';
import { fnIID, hex } from '../hash.js';
import { Dispatch, NodeKind, Op, TypeClass } from '../flowir/pb.js';
import { REST, type Extra } from './code.js';
import { Builder, CELL, CONTENT, Fn, FUNCTION, item, LIST, NO_TYPE, Site, Value, type Place, type TypeFact } from './ir.js';
import type { Project } from './project.js';

const NOWHERE = { line: 0, col: 0 };

export class Made implements Extra {
  readonly all = new Map<string, Fn>();

  constructor(private readonly p: Project) {}

  bound(method: Fn, receiver: TypeFact): Fn {
    return this.make(`${method.name}$bound`, method, method.result.type, REST, [receiver], (b, params, [self], fn) => {
      const site = new Site(method.at);
      site.callee = method.name;
      site.targets = [{ fn: method, name: method.name }];
      site.receiver = self;
      site.args = params;
      this.pass(b, site, fn);
    });
  }

  library(name: string, s: ts.Signature | undefined, receiver: TypeFact | undefined, like: { file: string; at: Place }): Fn {
    const params = s?.getDeclaration()?.parameters.filter((p) => p.name.getText() !== 'this') ?? [];
    const rest = params[params.length - 1]?.dotDotDotToken ? params.length - 1 : undefined;
    const type = this.p.types.of(s && this.p.checker.getReturnTypeOfSignature(s));
    const key = `${name}$value${receiver ? '.' : ''}${rest ?? ''}`;
    return this.make(`${key}:${like.at.line}:${like.at.col}`, like, type, REST, receiver ? [receiver] : [], (b, values, [self], fn) => {
      const site = new Site(like.at, true);
      site.callee = name;
      site.receiver = self;
      site.args = values;
      if (rest !== undefined) {
        const list = new Value(LIST);
        values.slice(rest).forEach((v, i) => b.add({ op: Op.STORE, from: v, to: list, part: item(i) }));
        site.args = [...values.slice(0, rest), list];
      }
      this.pass(b, site, fn);
    });
  }

  partial(count: number): Fn {
    const kept = [FUNCTION, ...Array.from({ length: count }, () => NO_TYPE)];
    return this.make(`bind$${count}`, undefined, NO_TYPE, REST, kept, (b, params, [f, ...first], fn) => {
      const site = new Site(NOWHERE);
      site.dispatch = Dispatch.FUNC_VALUE;
      site.value = f;
      site.args = [...first, ...params];
      this.pass(b, site, fn);
    });
  }

  again(does: Fn, name: string, type: TypeFact, file: string, at: Place): Fn {
    return this.make(`${name}$again`, { file, at }, NO_TYPE, 0, [], (b) => {
      const cell = new Value({ cls: TypeClass.POINTER, name: type.name });
      cell.kind = NodeKind.GLOBAL;
      cell.symbol = name;
      const object = new Value(type, at);
      b.add({ op: Op.LOAD, from: cell, to: object, part: CONTENT });
      const site = new Site(at);
      site.callee = does.name;
      site.targets = [{ fn: does, name: does.name }];
      site.args = [object];
      b.add(site);
    });
  }

  setter(): Fn {
    return this.make('resolve$', undefined, NO_TYPE, 1, [CELL], (b, [value], [cell]) => {
      b.add({ op: Op.STORE, from: value!, to: cell!, part: CONTENT });
    });
  }

  private pass(b: Builder, site: Site, fn: Fn): void {
    b.add(site);
    site.result = new Value(fn.result.type);
    b.copy(site.result, fn.result);
  }

  private make(
    name: string,
    like: { readonly file: string; readonly at: Place } | undefined,
    result: TypeFact,
    count: number,
    kept: readonly TypeFact[],
    body: (b: Builder, params: Value[], kept: Value[], fn: Fn) => void,
  ): Fn {
    const file = like?.file ?? '';
    const key = `${file} ${name}`;
    const known = this.all.get(key);
    if (known) return known;
    const fn = new Fn(hex(fnIID(this.p.name, file, name)), name, file, like?.at ?? NOWHERE, result);
    this.all.set(key, fn);
    const param = (type: TypeFact, index: number): Value => {
      const v = new Value(type);
      v.kind = NodeKind.PARAM;
      v.index = index;
      return v;
    };
    for (let i = 0; i < count; i++) fn.params.push(param(NO_TYPE, i));
    fn.captured = kept.map((t, i) => param(t, count + i));
    const b = new Builder();
    body(b, fn.params, fn.captured, fn);
    b.stop('return');
    fn.blocks = b.finish();
    return fn;
  }
}

export { TypeClass };
