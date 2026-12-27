// The names with `$` that have a meaning in Svelte: `$state(0)`, `$derived(a + b)`,
// `$props()`, and `$user` for the value of the store `user`. Each becomes
// TypeScript that says the same:
//
//   let n = $state(0)            let n = (0)
//   let double = $derived(n * 2) let double = $$derived(() => (n * 2))
//   $effect(() => log(n))        (() => log(n))()
//   $user.name                   $$store(user).name
//   $user = other                user.set(other)
import ts from 'typescript';
import { Rewrite } from './rewrite.js';

const K = ts.SyntaxKind;

/** What the text of a component can call; the frontend knows these names. */
export const HELPERS = `
import { get as $$store } from 'svelte/store';
declare function $$tag(name: any, props: any): any;
declare function $$html(value: any): void;
declare function $$component<P>(c: (props: P) => any, props: P): any;
declare function $$component<P>(c: (internals: any, props: P) => any, props: P): any;
declare function $$component<P>(c: new (options: { target: any; props?: P }) => any, props: P): any;
declare function $$component(c: any, props: any): any;
declare function $$derived<T>(f: () => T): T;
type $$Props<C> = C extends (props: infer P) => any ? P : any;
`;

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** The runes in a text, written as TypeScript. In a component, `$name` is the
 *  value of a store, and a prop that gets a new value gives it to the parent. */
export function withoutRunes(text: string, isComponent: boolean): Rewrite {
  const sf = ts.createSourceFile('component.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits = new Runes(sf, isComponent).edits();
  const out = new Rewrite(text);
  let at = 0;
  for (const e of edits) {
    out.copy(at, e.start).add(e.text, e.start);
    at = Math.max(at, e.end);
  }
  return out.copy(at, text.length);
}

const isAssignment = (e: ts.BinaryExpression): boolean => e.operatorToken.kind >= K.FirstAssignment && e.operatorToken.kind <= K.LastAssignment;

class Runes {
  private readonly all: Edit[] = [];
  private readonly declared = new Set<string>();
  /** a prop that the component can change -> its name for the parent */
  private readonly bindable = new Map<string, string>();
  /** the functions that `createEventDispatcher()` made */
  private readonly dispatchers = new Set<string>();

  constructor(
    private readonly sf: ts.SourceFile,
    private readonly isComponent: boolean,
  ) {
    if (isComponent) this.collect(sf);
  }

  edits(): Edit[] {
    this.visit(this.sf);
    return this.all.map((e, i) => ({ e, i })).sort((a, b) => a.e.start - b.e.start || a.i - b.i).map((x) => x.e);
  }

  // ---- what the component declares ----

  private collect(n: ts.Node): void {
    if ((ts.isVariableDeclaration(n) || ts.isBindingElement(n) || ts.isParameter(n) || ts.isImportSpecifier(n) || ts.isImportClause(n)) && n.name && ts.isIdentifier(n.name)) this.declared.add(n.name.text);
    if (ts.isVariableDeclaration(n) && n.initializer) {
      const from = this.textOf(n.initializer);
      if (ts.isObjectBindingPattern(n.name) && (from === '$props()' || from === '$$props')) for (const e of n.name.elements) this.prop(e, from === '$$props');
      if (ts.isIdentifier(n.name) && /^createEventDispatcher\b/.test(from)) this.dispatchers.add(n.name.text);
    }
    ts.forEachChild(n, (c) => this.collect(c));
  }

  private prop(e: ts.BindingElement, isOld: boolean): void {
    if (!ts.isIdentifier(e.name) || e.dotDotDotToken) return;
    if (isOld || (e.initializer && this.textOf(e.initializer).startsWith('$bindable'))) this.bindable.set(e.name.text, e.propertyName ? this.textOf(e.propertyName) : e.name.text);
  }

  private textOf(n: ts.Node): string {
    return this.sf.text.slice(n.getStart(this.sf), n.end);
  }

  // ---- changes ----

  private put(start: number, end: number, text: string): void {
    this.all.push({ start, end, text });
  }

  private start(n: ts.Node): number {
    return n.getStart(this.sf);
  }

  private visit(n: ts.Node): void {
    if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) return;
    if (ts.isCallExpression(n) && this.call(n)) return;
    if (ts.isPropertyDeclaration(n) && n.initializer && this.field(n, n.initializer)) return;
    if (this.isComponent) {
      if (ts.isBinaryExpression(n) && isAssignment(n) && this.assignment(n)) return;
      if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && this.step(n)) return;
      if (ts.isIdentifier(n)) this.name(n);
    }
    ts.forEachChild(n, (c) => this.visit(c));
  }

  /** The call becomes `before argument after`. */
  private around(n: ts.CallExpression, before: string, after: string): true {
    const arg = n.arguments[0];
    if (!arg) {
      this.put(this.start(n), n.end, 'undefined');
      return true;
    }
    this.put(this.start(n), this.start(arg), before);
    this.visit(arg);
    this.put(arg.end, n.end, after);
    return true;
  }

  private call(n: ts.CallExpression): boolean {
    const name = this.textOf(n.expression);
    const type = n.typeArguments?.[0] ? this.textOf(n.typeArguments[0]) : undefined;
    switch (name) {
      case '$state':
      case '$state.raw':
      case '$state.eager':
      case '$state.snapshot':
      case '$bindable':
        if (!n.arguments[0]) this.put(this.start(n), n.end, type ? `(undefined as ${type})` : 'undefined');
        else this.around(n, '(', type ? ` as ${type})` : ')');
        return true;
      case '$derived':
      case '$derived.by':
        return this.derived(n, name === '$derived.by', type);
      case '$effect':
      case '$effect.pre':
      case '$effect.root':
        return this.around(n, '(', ')()');
      case '$effect.tracking':
      case '$effect.pending':
      case '$inspect':
      case '$host':
        this.put(this.start(n), n.end, 'undefined');
        return true;
      case '$props':
        this.put(this.start(n), n.end, '$$props');
        return true;
      case '$props.id':
        this.put(this.start(n), n.end, '""');
        return true;
      default:
        return this.dispatch(n, name);
    }
  }

  private derived(n: ts.CallExpression, isFunction: boolean, type = ''): boolean {
    const arg = n.arguments[0];
    const isPattern = ts.isVariableDeclaration(n.parent) && !ts.isIdentifier(n.parent.name);
    if (!arg || !ts.isVariableDeclaration(n.parent) || isPattern) return this.around(n, '(', isFunction ? ')()' : ')');
    const typed = type && `<${type}>`;
    if (isFunction) return this.around(n, `$$derived${typed}(`, ')');
    const isAsync = /\bawait\b/.test(this.textOf(arg)) ? 'async ' : '';
    return this.around(n, `$$derived${typed}(${isAsync}() => (`, '))');
  }

  /** `double = $derived(this.n * 2)` in a class: `get double() { … }`. */
  private field(n: ts.PropertyDeclaration, init: ts.Expression): boolean {
    if (!ts.isCallExpression(init) || !init.arguments[0]) return false;
    const name = this.textOf(init.expression);
    if (name !== '$derived' && name !== '$derived.by') return false;
    const arg = init.arguments[0];
    this.put(this.start(n.name), this.start(n.name), 'get ');
    this.put(n.name.end, this.start(arg), `()${n.type ? `: ${this.textOf(n.type)}` : ''} { return (`);
    this.visit(arg);
    this.put(arg.end, n.end, name === '$derived' ? '); }' : ')(); }');
    return true;
  }

  /** `dispatch('save', order)` calls the function that the parent gave for `on:save`. */
  private dispatch(n: ts.CallExpression, name: string): boolean {
    const [event, detail] = n.arguments;
    if (!this.dispatchers.has(name) || !event || !ts.isStringLiteralLike(event)) return false;
    const type = JSON.stringify(event.text);
    const open = `$$props[${JSON.stringify(`on:${event.text}`)}]?.({ type: ${type}`;
    this.put(this.start(n), detail ? this.start(detail) : n.end, detail ? `${open}, detail: ` : `${open} })`);
    if (detail) {
      this.visit(detail);
      this.put(detail.end, n.end, ' })');
    }
    return true;
  }

  // ---- stores and props ----

  /** `user` for the name `$user`. */
  private store(n: ts.Node): string | undefined {
    if (!ts.isIdentifier(n) || !/^\$[A-Za-z_]/.test(n.text)) return undefined;
    const name = n.text.slice(1);
    return this.declared.has(name) && !this.declared.has(n.text) ? name : undefined;
  }

  private name(n: ts.Identifier): void {
    if (n.text === '$$restProps' || n.text === '$$slots') this.put(this.start(n), n.end, '$$props');
    const store = this.store(n);
    if (!store) return;
    const p = n.parent;
    if (ts.isPropertyAccessExpression(p) && p.name === n) return;
    if ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p)) && p.name === n) return;
    this.put(this.start(n), n.end, `${ts.isShorthandPropertyAssignment(p) ? `${n.text}: ` : ''}$$store(${store})`);
  }

  private assignment(n: ts.BinaryExpression): boolean {
    const store = this.store(n.left);
    const op = n.operatorToken.kind === K.EqualsToken ? '' : this.textOf(n.operatorToken).slice(0, -1);
    if (store) {
      this.put(this.start(n), this.start(n.right), op ? `${store}.set($$store(${store}) ${op} (` : `${store}.set(`);
      this.visit(n.right);
      this.put(n.right.end, n.right.end, op ? '))' : ')');
      return true;
    }
    const prop = this.propOf(n.left);
    if (!prop) return false;
    this.put(this.start(n), this.start(n), `($$props[${prop}] = `);
    this.visit(n.right);
    this.put(n.end, n.end, ')');
    return true;
  }

  private step(n: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): boolean {
    if (n.operator !== K.PlusPlusToken && n.operator !== K.MinusMinusToken) return false;
    const store = this.store(n.operand);
    const prop = this.propOf(n.operand);
    if (store) this.put(this.start(n), n.end, `${store}.set($$store(${store}) ${n.operator === K.PlusPlusToken ? '+' : '-'} 1)`);
    else if (prop) {
      this.put(this.start(n), this.start(n), `($$props[${prop}] = `);
      this.put(n.end, n.end, ')');
    }
    return !!(store || prop);
  }

  /** The name of the prop for the parent, as a text, when `n` names a prop. */
  private propOf(n: ts.Expression): string | undefined {
    const name = ts.isIdentifier(n) ? this.bindable.get(n.text) : undefined;
    if (name === undefined) return undefined;
    for (let p: ts.Node = n; p.parent; p = p.parent) {
      if (ts.isFunctionLike(p) && p.parameters.some((x) => ts.isIdentifier(x.name) && x.name.text === (n as ts.Identifier).text)) return undefined;
    }
    return /^["']/.test(name) ? name : JSON.stringify(name);
  }
}
