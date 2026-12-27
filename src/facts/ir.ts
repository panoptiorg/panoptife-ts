// A function in memory: blocks with steps and calls over values. Each write of
// a plain variable makes a new value, and a value of its own joins the ways that
// meet (static single assignment, built while the code is read: Braun et al.,
// "Simple and Efficient Construction of Static Single Assignment Form").
import type ts from 'typescript';
import { Dispatch, NodeKind, Op, TypeClass } from '../flowir/pb.js';
import type { Remote } from './requests.js';

/** A part of an object. */
export type Part =
  | { readonly is: 'field'; readonly name: string }
  /** a list element at a known place, or a map value under a constant key */
  | { readonly is: 'item'; readonly key: string }
  | { readonly is: 'items' | 'key' | 'deref' | 'any' }
  | { readonly is: 'capture'; readonly index: number };

export const field = (name: string): Part => ({ is: 'field', name });
export const item = (key: string | number): Part => ({ is: 'item', key: String(key) });
/** The captured variable number `index` of a function value. */
export const capture = (index: number): Part => ({ is: 'capture', index });
/** Each element of a list, each value of a map. */
export const ITEMS: Part = { is: 'items' };
export const KEYS: Part = { is: 'key' };
/** What a variable holds that more than one function uses. */
export const CONTENT: Part = { is: 'deref' };
/** A property with a computed name. */
export const ANY_PART: Part = { is: 'any' };

export interface TypeFact {
  readonly cls: number;
  /** '' when the type has no name that says something */
  readonly name: string;
}

export const NO_TYPE: TypeFact = { cls: TypeClass.INTERFACE, name: '' };
export const TEXT: TypeFact = { cls: TypeClass.STRING, name: 'string' };
export const NUMBER: TypeFact = { cls: TypeClass.NUMBER, name: 'number' };
export const YES_NO: TypeFact = { cls: TypeClass.BOOL, name: 'boolean' };
export const LIST: TypeFact = { cls: TypeClass.COLLECTION, name: 'Array' };
export const OBJECT: TypeFact = { cls: TypeClass.STRUCT_POINTER, name: 'object' };
/** The parts of an object without the object: a copy goes through such a value. */
export const PARTS: TypeFact = { cls: TypeClass.STRUCT, name: 'object' };
export const FUNCTION: TypeFact = { cls: TypeClass.FUNCTION, name: 'function' };
export const CELL: TypeFact = { cls: TypeClass.POINTER, name: '' };
export const ERROR: TypeFact = { cls: TypeClass.ERROR, name: 'Error' };

export interface Place {
  readonly line: number;
  readonly col: number;
}

/** What a yes/no value tells about another value. */
type Tells =
  /** it is `when` if the other yes/no value is true, else it is not */
  | { readonly same: Value; readonly when: boolean }
  /** when it is `when`, the other value is one of some constants */
  | { readonly constant: Value; readonly when: boolean };

export class Value {
  kind: number = NodeKind.LOCAL;
  /** the number of a parameter or a result */
  index = 0;
  site?: Site;
  /** a constant */
  text?: string;
  /** a function value */
  fn?: Fn;
  /** a variable that each function of the program can see */
  symbol?: string;
  tells?: Tells;
  /** joins ways: what comes from each block */
  joined?: Array<{ from: Block | null; value: Value }>;
  /** the value that takes the place of this one */
  private other?: Value;

  constructor(
    public type: TypeFact,
    readonly at?: Place,
  ) {}

  /** The value itself, or the one that took its place. */
  get now(): Value {
    let v: Value = this;
    while (v.other) v = v.other;
    if (this.other && this.other !== v) this.other = v;
    return v;
  }

  become(other: Value): void {
    if (other.now !== this) this.other = other.now;
  }

  get isConst(): boolean {
    return this.kind === NodeKind.CONST;
  }
}

export interface Step {
  readonly op: number;
  readonly from: Value;
  readonly to: Value;
  readonly part?: Part;
  readonly how?: number;
  readonly at?: Place;
  /** the types that declare the property of a read or a write */
  readonly declared?: readonly string[];
  /** a joined text: the number of the part, and the constant text before it */
  readonly text?: { readonly part: number; readonly before: string; readonly exact: boolean };
  /** the old data under this part does not pass */
  readonly without?: Part;
}

/** A function that a call can reach, and the type of the object. */
interface Target {
  readonly fn?: Fn;
  /** the full name of a function without a body here */
  readonly name: string;
  readonly receiver?: string;
}

/** A call of a method whose object is not known yet. */
export interface OpenMethod {
  readonly name: string;
  readonly on: ts.Type;
  /** the function value under this name in the object */
  readonly member: Value;
  /** nothing says what the object is: it can be of a library */
  readonly isUnknown?: boolean;
}

export class Site {
  dispatch: number = Dispatch.STATIC;
  /** the name of the function as the code says it; for a function value the name
   *  under which rules know it, '' when no library made it */
  callee = '';
  targets: Target[] = [];
  /** the function value that is called */
  value?: Value;
  receiver?: Value;
  args: Value[] = [];
  result?: Value;
  /** what comes out when the call ends with an exception */
  thrown?: Value;
  open?: OpenMethod;
  handler?: Handler;
  /** one more name whose rules count for the call */
  like = '';
  /** the call sends a request to another service */
  remote?: Remote;
  /** the framework makes the call, and what an entry gives back comes here */
  byFramework = false;
  /** what the function throws goes nowhere: a click */
  isAlone = false;

  constructor(
    readonly at: Place,
    /** a function of the language itself, not of a package */
    public builtin = false,
  ) {}
}

/** A `catch` or a `finally`: where an exception of the code before it goes. */
export class Handler {
  /** every value that a variable gets inside the `try` */
  readonly writes = new Map<Variable, Value[]>();

  constructor(
    readonly block: Block,
    readonly error: Value,
    /** the last block before the `try` */
    readonly before: Block,
    readonly outer: Handler | undefined,
  ) {}
}

export class Block {
  readonly items: Array<Step | Site> = [];
  readonly preds: Block[] = [];
  readonly succs: Block[] = [];
  /** the values that join ways at the start of the block */
  readonly joins: Value[] = [];
  readonly values = new Map<Variable, Value>();
  /** the joins that wait until all blocks before this one are known */
  readonly waiting = new Map<Variable, Value>();
  sealed = false;
  /** the block starts a `catch` */
  catches?: Handler;
  /** how the block ends, when no block follows */
  end?: 'return' | 'throw';
  /** the condition: true goes to the first successor, false to the second */
  test?: Value;
  returns?: Value;
  id = -1;

  constructor(readonly handler: Handler | undefined) {}

  get open(): boolean {
    return this.end === undefined && this.succs.length === 0;
  }
}

/** A name that the code gives to values. */
export class Variable {
  /** a function inside the function of the variable uses it */
  shared = false;
  /** the name for the whole program: a variable of a module */
  global?: string;
  /** it gets a value at more places than its declaration */
  changes = false;
  /** the code puts more into its list or table */
  grows = false;
  /** one of these places is in a function inside the function of the variable */
  changedInside = false;

  constructor(
    readonly name: string,
    /** the function that has the variable */
    readonly owner: ts.Node,
    readonly declaration: ts.Node | undefined,
    readonly type: () => TypeFact,
  ) {}
}

export class Fn {
  blocks: Block[] = [];
  receiver?: Value;
  params: Value[] = [];
  /** the variables of outer functions that this one uses */
  captures: Variable[] = [];
  /** a value for each captured variable, after the parameters */
  captured: Value[] = [];
  readonly result: Value;
  readonly error: Value;
  /** it can end with an exception that carries data */
  throws = false;
  /** what a library does later because this function called it */
  readonly later: Fn[] = [];
  /** the code that a framework has around the entries of the project */
  isFramework = false;
  /** why there is no body */
  failed?: string;

  constructor(
    readonly iid: string,
    readonly name: string,
    readonly file: string,
    readonly at: Place,
    result: TypeFact,
  ) {
    this.result = new Value(result);
    this.result.kind = NodeKind.RETURN;
    this.error = new Value(ERROR);
    this.error.kind = NodeKind.RETURN;
    this.error.index = 1;
  }
}

/** Makes the blocks of one function. */
export class Builder {
  block: Block;
  private handler: Handler | undefined;
  private readonly made: Block[] = [];

  constructor() {
    this.block = this.newBlock();
    this.block.sealed = true;
  }

  // ---- blocks ----

  newBlock(): Block {
    const b = new Block(this.handler);
    this.made.push(b);
    return b;
  }

  /** The code goes on in `to`. */
  jump(to: Block): void {
    if (this.block.open) this.link(this.block, to);
  }

  link(from: Block, to: Block): void {
    from.succs.push(to);
    to.preds.push(from);
  }

  branch(test: Value, yes: Block, no: Block): void {
    if (!this.block.open) return;
    this.block.test = test;
    this.link(this.block, yes);
    this.link(this.block, no);
  }

  /** The code goes on in one of these, and it is not known in which one. */
  fork(...ways: readonly Block[]): void {
    if (!this.block.open) return;
    for (const b of ways) this.link(this.block, b);
  }

  /** All blocks before `b` are known, and the code goes on there. */
  enter(b: Block): void {
    this.seal(b);
    this.block = b;
  }

  /** The code goes on in `b`, and more blocks can lead to it later. */
  enterLoop(b: Block): void {
    this.block = b;
  }

  seal(b: Block): void {
    if (b.sealed) return;
    b.sealed = true;
    for (const [v, join] of b.waiting) this.fill(v, join, b);
    b.waiting.clear();
  }

  /** The code after a return, a throw or a break: nothing leads to it. */
  stop(end?: 'return' | 'throw'): void {
    if (this.block.open && end) this.block.end = end;
    this.block = this.newBlock();
    this.block.sealed = true;
  }

  // ---- exceptions ----

  openTry(error: Value): Handler {
    const before = this.block;
    const block = new Block(this.handler);
    this.made.push(block);
    const h = new Handler(block, error, before, this.handler);
    block.catches = h;
    this.handler = h;
    const inside = this.newBlock();
    this.jump(inside);
    this.enter(inside);
    return h;
  }

  /** The code after this one is no longer inside of the `try`. */
  closeTry(h: Handler): void {
    this.handler = h.outer;
    h.block.sealed = true;
  }

  get catching(): Handler | undefined {
    return this.handler;
  }

  /** Runs `f` as if it stood outside of the handler `h`. */
  outside(h: Handler | undefined, f: () => void): void {
    const old = this.handler;
    this.handler = h;
    f();
    this.handler = old;
  }

  // ---- steps ----

  add(x: Step | Site): void {
    if (x instanceof Site) x.handler = this.block.handler;
    this.block.items.push(x);
  }

  copy(from: Value, to: Value, without?: Part): void {
    this.add({ op: Op.COPY, from, to, without });
  }

  // ---- variables ----

  write(v: Variable, value: Value, b: Block = this.block): void {
    b.values.set(v, value);
    for (let h = b.handler; h; h = h.outer) {
      const all = h.writes.get(v);
      if (all) all.push(value);
      else h.writes.set(v, [value]);
    }
  }

  read(v: Variable, b: Block = this.block): Value | undefined {
    const chain: Block[] = [];
    while (!b.values.has(v) && b.sealed && !b.catches && b.preds.length === 1) {
      chain.push(b);
      b = b.preds[0]!;
    }
    const value = this.readAt(v, b)?.now;
    if (value) for (const c of chain) c.values.set(v, value);
    return value;
  }

  private readAt(v: Variable, b: Block): Value | undefined {
    const here = b.values.get(v);
    if (here) return here;
    let value: Value | undefined;
    if (b.catches) {
      value = this.afterThrow(v, b, b.catches);
    } else if (!b.sealed) {
      value = this.join(v, b);
      b.waiting.set(v, value);
    } else if (b.preds.length > 1) {
      const join = this.join(v, b);
      b.values.set(v, join); // a loop reads it again
      value = this.fill(v, join, b);
    }
    if (value) b.values.set(v, value);
    return value;
  }

  private join(v: Variable, b: Block): Value {
    const join = new Value(v.type());
    join.joined = [];
    b.joins.push(join);
    return join;
  }

  private fill(v: Variable, join: Value, b: Block): Value {
    for (const p of b.preds) {
      const value = this.read(v, p);
      if (value) join.joined!.push({ from: p, value });
    }
    return this.simple(join);
  }

  /** A variable at the start of a `catch`: each value that it can have there. */
  private afterThrow(v: Variable, b: Block, h: Handler): Value | undefined {
    const first = this.read(v, h.before);
    const all = [...(first ? [first] : []), ...(h.writes.get(v) ?? [])];
    if (all.length === 0) return undefined;
    const join = this.join(v, b);
    b.values.set(v, join);
    join.joined = all.map((value) => ({ from: null, value }));
    return this.simple(join);
  }

  /** A join of one value is this value. */
  private simple(join: Value): Value {
    let one: Value | undefined;
    for (const { value } of join.joined!) {
      const now = value.now;
      if (now === join || now === one) continue;
      if (one) return join;
      one = now;
    }
    if (!one) return join;
    join.become(one);
    return one;
  }

  /** Joins the values of the ways that come to the block `b`. */
  meet(type: TypeFact, ways: Array<{ from: Block; value: Value }>, b: Block): Value {
    if (ways.length === 1) return ways[0]!.value;
    const join = new Value(type);
    join.joined = ways;
    b.joins.push(join);
    return this.simple(join);
  }

  // ---- the end ----

  /** The blocks that can run, each one after those that lead to it. */
  finish(): Block[] {
    const seen = new Set<Block>();
    const order: Block[] = [];
    const visit = (start: Block): void => {
      const stack: Array<{ b: Block; next: Block[]; i: number }> = [];
      const open = (b: Block): void => {
        if (seen.has(b)) return;
        seen.add(b);
        // the catch block comes last, so that it stands behind the others
        stack.push({ b, next: b.handler ? [b.handler.block, ...b.succs] : b.succs, i: 0 });
      };
      open(start);
      while (stack.length) {
        const top = stack[stack.length - 1]!;
        if (top.i < top.next.length) open(top.next[top.i++]!);
        else {
          order.push(top.b);
          stack.pop();
        }
      }
    };
    visit(this.made[0]!);
    order.reverse();
    order.forEach((b, i) => (b.id = i));
    this.drop(order);
    return order;
  }

  /** Joins that have only one value once all blocks are known. */
  private drop(order: Block[]): void {
    for (let again = true; again; ) {
      again = false;
      for (const b of order) {
        for (const j of b.joins) {
          if (j.now !== j) continue;
          j.joined = j.joined!.filter((x) => x.from === null || x.from.id >= 0);
          if (this.simple(j) !== j) again = true;
        }
      }
    }
  }
}
