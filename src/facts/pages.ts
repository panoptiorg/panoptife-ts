// What a page shows: elements and components, in JSX and in Svelte templates.
// The browser, or the library that made a component, calls the functions that
// they get: `<input onChange={f} />`.
import type { Model } from './models.js';
import ts from 'typescript';
import { Dispatch } from '../flowir/pb.js';
import { Code } from './code.js';
import { field, FUNCTION, item, LIST, OBJECT, TEXT, YES_NO, type Fn, type Value } from './ir.js';
import { bare, isFunctionNode, type ClassInfo } from './project.js';

/** A function that something outside of the program calls. */
interface Event {
  readonly value: Value;
  readonly at: ts.Node;
  /** the library gives the value itself, not an object with it: `onSelect={(id) => …}` */
  readonly getsText: boolean;
}

/** The names of the events that a program uses the most; for `{...props}`. */
const EVENTS = ['Click', 'Change', 'Input', 'Submit', 'Blur', 'KeyDown'];

/** These functions of a library give a component back that shows their argument. */
const FAR = 6;

export abstract class Pages extends Code {
  abstract expr(e: ts.Expression): Value;
  abstract callValue(f: Value, args: Value[], at: ts.Node, name?: string): Value;
  protected abstract callOwn(fn: Fn, receiver: Value | undefined, args: Value[], at: ts.Node): Value;
  protected abstract objectOf(c: ClassInfo, args: Value[], at: ts.Node): Value;
  protected abstract partsOf(from: Value): Value;
  protected abstract fill(to: Value, parts: readonly Value[]): void;
  protected abstract fixed(s: ts.Symbol): Fn | undefined;
  protected abstract readStore(e: ts.Expression, at: ts.Node): Value;
  protected abstract callModel(m: Model, receiver: Value | undefined, args: Value[], at: ts.Node): Value;

  // ---- JSX ----

  protected element(e: ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment): Value {
    const props = this.value(OBJECT, e);
    if (ts.isJsxFragment(e)) {
      this.children(e.children, props, e);
      return props;
    }
    const head = ts.isJsxElement(e) ? e.openingElement : e;
    const all = head.attributes.properties;
    const spreads = all.filter(ts.isJsxSpreadAttribute).map((a) => ({ a, value: this.expr(a.expression) }));
    const values = all.filter(ts.isJsxAttribute).map((a) => ({ a, name: a.name.getText(), value: this.attribute(a) }));
    this.fill(props, spreads.map((s) => this.partsOf(s.value)));
    for (const { a, name, value } of values) this.store(value, props, field(name), a);
    if (ts.isJsxElement(e)) this.children(e.children, props, e);

    const tag = head.tagName;
    const isTag = (ts.isIdentifier(tag) && /^[a-z]/.test(tag.text)) || ts.isJsxNamespacedName(tag);
    const events = values.filter((v) => isEvent(v.name) || (!isTag && this.isFunction(expressionOf(v.a)))).map((v) => this.eventOf(v.value, expressionOf(v.a) ?? v.a));
    if (!isTag) return this.component(tag as ts.Expression, props, events, head);

    for (const s of spreads) events.push(this.spreadEvents(s.value, s.a, (n) => `on${n}`));
    const made = this.tag(tag.getText(), props, events, head);
    for (const { a, name, value } of values) {
      if (name === 'dangerouslySetInnerHTML') this.html(this.load(value, field('__html'), TEXT, a), a);
      if (name === 'ref') this.ref(value, expressionOf(a), made, a);
    }
    return made;
  }

  private attribute(a: ts.JsxAttribute): Value {
    const i = a.initializer;
    if (!i) return this.constant('true', YES_NO);
    if (ts.isJsxExpression(i)) return i.expression ? this.expr(i.expression) : this.nothing();
    return this.expr(i as ts.Expression);
  }

  private children(all: ts.NodeArray<ts.JsxChild>, props: Value, at: ts.Node): void {
    const values: Value[] = [];
    for (const c of all) {
      if (ts.isJsxText(c)) continue;
      if (!ts.isJsxExpression(c)) values.push(this.element(c));
      else if (c.expression) values.push(this.expr(c.expression));
    }
    if (values.length === 1) this.store(values[0]!, props, field('children'), at);
    else if (values.length > 1) {
      const list = this.value(LIST, at);
      values.forEach((v, i) => this.store(v, list, item(i)));
      this.store(list, props, field('children'), at);
    }
  }

  /** `ref={input}` puts the element into `input.current`, `ref={f}` calls `f`. */
  private ref(value: Value, e: ts.Expression | undefined, made: Value, at: ts.Node): void {
    if (e && this.isFunction(e)) this.calledBy([{ value, at: e, getsText: false }], () => made);
    else this.store(made, value, field('current'), at);
  }

  // ---- Svelte ----

  /** The functions that the text of a Svelte component calls; undefined for
   *  another name. */
  protected svelte(name: string, e: ts.CallExpression): Value | undefined {
    const [first, second] = e.arguments;
    if (!first) return undefined;
    switch (name) {
      case '$$html':
        this.html(this.expr(first), first);
        return this.nothing();
      case '$$derived':
        return this.expr(first);
      case '$$store':
        return this.readStore(first, e);
      case '$$tag': {
        const props = this.expr(second!);
        const tag = ts.isStringLiteralLike(first) ? first.text : 'element';
        return this.tag(tag, props, this.eventsIn(second!, props, isEvent), e);
      }
      case '$$component': {
        const props = this.expr(second!);
        return this.component(first, props, this.eventsIn(second!, props, () => true), e);
      }
      default:
        return undefined;
    }
  }

  /** The functions in the object with the props. */
  private eventsIn(e: ts.Expression, props: Value, isNamed: (name: string) => boolean): Event[] {
    if (!ts.isObjectLiteralExpression(e)) return [];
    const out: Event[] = [];
    for (const p of e.properties) {
      if (ts.isSpreadAssignment(p)) out.push(this.spreadEvents(this.expr(p.expression), p, (n) => `on${n.toLowerCase()}`));
      if (!ts.isPropertyAssignment(p) || !ts.isStringLiteral(p.name)) continue;
      const name = p.name.text;
      if (isEvent(name) || (isNamed(name) && this.isFunction(p.initializer))) out.push(this.eventOf(this.load(props, field(name), FUNCTION, p.initializer), p.initializer));
    }
    return out;
  }

  // ---- elements and components ----

  /** The browser makes the element. */
  private tag(name: string, props: Value, events: readonly Event[], at: ts.Node): Value {
    const made = this.made(`jsx.${name}`, 'jsx.element', props, at);
    this.calledBy(events, (e) => this.eventObject(e, made));
    return made;
  }

  /** Text that the browser reads as HTML. */
  private html(text: Value, at: ts.Node): void {
    const site = this.newSite(at, true);
    site.callee = 'jsx.innerHTML';
    site.args = [text];
    this.b.add(site);
  }

  private component(tag: ts.Expression, props: Value, events: readonly Event[], at: ts.Node): Value {
    const c = this.p.classAt(tag);
    if (c) {
      const object = this.objectOf(c, [props], at);
      this.store(props, object, field('props'), at);
      const render = this.p.methodOf(c, 'render');
      if (render) this.callOwn(render, object, [], at);
      return object;
    }
    const fn = this.shownBy(tag);
    if (fn) return this.callOwn(fn, undefined, [props], at);
    const name = this.p.library.component(tag);
    if (name === undefined) return this.callValue(this.expr(tag), [props], at);
    const model = this.p.models.get(`${name}.$render`);
    if (model) return this.callOwn(model.fn, this.expr(tag), [props], at);
    const made = this.made(name, 'jsx.component', props, at);
    this.calledBy(events, (e) => (e.getsText ? this.load(made, field('value'), TEXT, e.at) : this.eventObject(e, made)));
    return made;
  }

  /** The function that shows a component: `Card`, `memo(Card)`,
   *  `connect(state)(Card)`, `lazy(() => import('./Card'))`. */
  private shownBy(e0: ts.Expression, depth = 0): Fn | undefined {
    const e = bare(e0);
    if (depth > FAR) return undefined;
    if (isFunctionNode(e)) {
      const body = ts.isArrowFunction(e) ? bare(e.body as ts.Expression) : undefined;
      if (body && ts.isCallExpression(body) && body.expression.kind === ts.SyntaxKind.ImportKeyword) return this.defaultFrom(body);
      const fn = this.p.code.get(e);
      return depth > 0 && fn?.captures.length === 0 ? fn : undefined;
    }
    if (ts.isCallExpression(e)) {
      if (this.p.library.callee(e) === undefined && !ts.isCallExpression(bare(e.expression))) return undefined;
      for (const a of e.arguments) {
        const fn = this.shownBy(a, depth + 1);
        if (fn) return fn;
      }
      return undefined;
    }
    if (!ts.isIdentifier(e) && !ts.isPropertyAccessExpression(e)) return undefined;
    const s = this.p.symbolAt(ts.isIdentifier(e) ? e : e.name);
    const fn = s && this.fixed(s);
    if (fn || !s) return fn;
    const from = this.p.fixed.startOf(e);
    return from && this.shownBy(from, depth + 1);
  }

  /** The default export of the module in `import('./Card')`. */
  private defaultFrom(e: ts.CallExpression): Fn | undefined {
    const module = e.arguments[0] && this.p.checker.getSymbolAtLocation(e.arguments[0]);
    const s = module?.exports?.get(ts.InternalSymbolName.Default);
    return s && this.fixed(this.p.resolved(s));
  }

  /** The call of something outside that makes an element or a component. */
  private made(name: string, like: string, props: Value, at: ts.Node): Value {
    const site = this.newSite(at, true);
    site.callee = name;
    site.like = like;
    site.args = [props];
    this.b.add(site);
    site.result = this.value(OBJECT, at);
    return site.result;
  }

  // ---- events ----

  private isFunction(e: ts.Expression | undefined): boolean {
    return !!e && this.p.checker.getTypeAtLocation(e).getCallSignatures().length > 0;
  }

  private eventOf(value: Value, at: ts.Node): Event {
    const type = ts.isExpression(at) ? (this.p.checker.getContextualType(at) ?? this.p.checker.getTypeAtLocation(at)) : undefined;
    const first = type && this.p.checker.getNonNullableType(type).getCallSignatures()[0]?.parameters[0];
    const given = first && this.p.checker.getTypeOfSymbolAtLocation(first, at);
    return { value, at, getsText: !!given && !!(given.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike)) };
  }

  /** One function for all events in `{...props}`. */
  private spreadEvents(from: Value, at: ts.Node, nameOf: (event: string) => string): Event {
    const all = EVENTS.map((n) => ({ from: this.b.block, value: this.load(from, field(nameOf(n)), FUNCTION, at) }));
    const next = this.b.newBlock();
    this.b.jump(next);
    this.b.enter(next);
    return { value: this.b.meet(FUNCTION, all, next), at, getsText: false };
  }

  /** What the function gets: `event.target` is the element. */
  private eventObject(e: Event, made: Value): Value {
    const event = this.value(OBJECT, e.at);
    for (const part of ['target', 'currentTarget', 'detail']) this.store(made, event, field(part));
    return event;
  }

  /** Each event can happen or not. What the functions throw goes nowhere. */
  private calledBy(events: readonly Event[], given: (e: Event) => Value): void {
    for (const e of events) this.maybeCalled(e.value, e.at, () => [given(e)]);
  }

  private maybeCalled(f: Value, at: ts.Node, given: () => Value[]): void {
    const now = this.b.newBlock();
    const after = this.b.newBlock();
    this.b.fork(now, after);
    this.b.enter(now);
    const site = this.newSite(at, true);
    site.dispatch = Dispatch.FUNC_VALUE;
    site.value = f;
    site.args = given();
    site.isAlone = true;
    this.b.add(site);
    this.b.jump(after);
    this.b.enter(after);
  }

  /** `app.get('/', show)`, `addEventListener('click', save)`: the library calls
   *  the function later. Only a function that needs variables of this function
   *  needs the call; each other one is a start of its own. */
  protected calledLater(call: ts.Node, args: readonly Value[]): void {
    for (const h of this.p.entries.handlersOf(call)) {
      let f = args[h.argument];
      if (!f || !this.p.code.get(h.fn)?.captures.length) continue;
      for (const name of h.names) f = this.load(f, field(name), OBJECT, h.fn);
      this.maybeCalled(f, h.fn, () => h.fn.parameters.map((p) => this.value(this.p.types.at(p), p)));
    }
  }
}

const isEvent = (name: string): boolean => /^on[A-Za-z:]/.test(name);

function expressionOf(a: ts.JsxAttribute): ts.Expression | undefined {
  const i = a.initializer;
  return i && ts.isJsxExpression(i) ? i.expression : (i as ts.Expression | undefined);
}
