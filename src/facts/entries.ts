// The functions of the project that the code outside calls: handlers that the
// code gives to a web framework or a queue, methods with a decorator, and the
// exported functions of a route file. The rules say which library functions,
// decorators and types mean this (rows `entry`).
import { topicContract } from './topics.js';
import ts from 'typescript';
import { TypeClass } from '../flowir/pb.js';
import { canonPath, httpContractName } from '../http.js';
import { assignedBy, moduleName } from './commonjs.js';
import { addConventions } from './conventions.js';
import { bare, fieldMethod, functionIn, isFunctionNode, propertyName, type FunctionNode, type Project } from './project.js';
import { field, item, ITEMS, type Part } from './ir.js';
import { Answers } from './answers.js';
import type { MessagePart } from './requests.js';
import { Middleware } from './middleware.js';
import { Nest } from './nest.js';
import { placeOf } from './places.js';
import { joined, Routers } from './routers.js';
import { listOf, type EntryRow, type MessageRow, type MountRow, type ParameterRow, type Rows } from './rows.js';

export interface Entry {
  /** `http`, `graphql`, … */
  readonly kind: string;
  /** what a caller uses to reach the function: `http:GET /users/{}`; '' when it is not known */
  readonly contract: string;
  /** the parameters that are data from outside, as a whole */
  readonly params: readonly number[];
  /** the place of the answer; undefined: the result is the answer */
  answer?: MessagePart;
}

/** A parameter that holds data from outside in this part. */
export interface Taken {
  readonly param: number;
  readonly part: readonly Part[];
  /** where the part is on the wire: `body`, `query`, `path`, `headers`, … */
  readonly place?: string;
  /** the names from the place to the part: `@Param('id')` */
  readonly names?: readonly string[];
  readonly isText?: boolean;
  /** the fields that the type of the part declares */
  readonly fields?: readonly string[];
}

/** A function that a library gets in an argument, or in a part of it. */
interface Handler {
  readonly fn: FunctionNode;
  readonly argument: number;
  readonly names: readonly string[];
}

/** A function in an object that the code writes, and the names on the way to it. */
interface Held {
  readonly fn: FunctionNode;
  readonly names: readonly string[];
}

export type LibraryCall = ts.CallExpression | ts.NewExpression;

/** The place of a parameter that is the whole request of an entry. */
const WHOLE: Record<string, string | undefined> = { graphql: 'args', kafka: 'value' };

/** How many names, lists and calls the search follows from an argument to the function. */
const DEPTH = 6;

export class Entries {
  readonly of = new Map<FunctionNode, Entry[]>();
  /** what the objects from a library hold, for each function with an entry */
  readonly taken = new Map<FunctionNode, Taken[]>();
  private readonly messages: Map<string, MessageRow>;
  /** the functions that the code of the project calls by their name */
  private readonly called = new Set<FunctionNode>();
  private readonly byCallee: Map<string, EntryRow[]>;
  private readonly byDecorator: Map<string, EntryRow[]>;
  private readonly byType: Map<string, EntryRow[]>;
  private readonly ofParameter: Map<string, ParameterRow>;
  private readonly byMount: Map<string, MountRow[]>;
  private readonly routers: Routers;
  private readonly nest: Nest;
  readonly middleware: Middleware;
  /** packages with a row for a function of them */
  private readonly packages: ReadonlySet<string>;
  private readonly calls: LibraryCall[] = [];
  /** entries whose address is complete when all routers are known */
  private readonly later: Array<() => void> = [];

  /** the types that the rows give to parameters */
  private readonly types: ReadonlySet<string>;

  /** the methods that name the topics of a consumer */
  private readonly subscribes: ReadonlySet<string>;

  private readonly handlers = new Map<ts.Node, Handler[]>();
  readonly answers: Answers;

  constructor(
    private readonly p: Project,
    rows: Rows,
  ) {
    this.types = new Set(rows.entry.flatMap((r) => r.gives ?? []));
    this.byCallee = group(rows.entry, (r) => r.callee);
    this.byDecorator = group(rows.entry, (r) => r.decorator);
    this.byType = group(rows.entry, (r) => r.type);
    this.ofParameter = new Map([...group(rows.parameter, (r) => r.decorator)].map(([name, all]) => [name, Object.assign({}, ...all) as ParameterRow]));
    this.messages = new Map([...group(rows.message, (r) => r.type)].map(([type, all]) => [type, oneMessage(all)]));
    this.answers = new Answers(p, rows);
    this.byMount = group(rows.mount, (r) => r.callee);
    this.routers = new Routers(p, this);
    this.nest = new Nest(p, this);
    this.middleware = new Middleware(p, this.routers);
    this.subscribes = new Set(rows.entry.flatMap((r) => (r.subscribe === undefined ? [] : [lastName(r.subscribe)])));
    const names = [...this.byCallee.keys(), ...this.byMount.keys()];
    this.packages = new Set(names.flatMap((n) => [n, n.slice(0, Math.max(0, n.lastIndexOf('.')))]));
  }

  /** Does a library hand an object of this type to a function of the program? */
  isGiven(type: string): boolean {
    return this.types.has(type);
  }

  /** The functions in the arguments of the call that the library calls later. */
  handlersOf(call: ts.Node): readonly Handler[] {
    return this.handlers.get(call) ?? [];
  }

  find(): void {
    const last = new Set([...this.byCallee.keys(), ...this.byMount.keys()].map(lastName));
    for (const sf of this.p.files) this.read(sf, last);
    addConventions(this.p, this);
    // a handler can get an object with which it adds more handlers
    let left = this.calls;
    for (let again = true; again; ) {
      const before = left.length;
      left = left.filter((c) => !this.register(c));
      again = left.length !== before || this.routers.handOn();
    }
    for (const f of this.later) f();
    for (const n of this.p.code.keys()) if (isFunctionNode(n)) this.byParameters(n);
    this.placeAll();
  }

  /** A function that gets a request is an entry, also when the way in which a
   *  library gets the function is not known. */
  private byParameters(fn: FunctionNode): void {
    const taken: Taken[] = [];
    let kind: string | undefined;
    parametersOf(fn).forEach((x, param) => {
      const row = this.p.library.typesOf(x).map((t) => this.messages.get(t)).find((r) => r);
      if (!row) return;
      kind ??= row.kind;
      const places = new Map(Object.entries(row.places ?? {}).flatMap(([place, all]) => listOf(all).map((part) => [part, place] as const)));
      for (const text of row.parts) taken.push({ param, part: partsOf(text), place: places.get(text) });
    });
    if (!taken.length) return;
    if (!this.of.has(fn)) {
      if (!kind || this.called.has(fn)) return;
      this.of.set(fn, [{ kind, contract: '', params: [] }]);
    }
    this.taken.set(fn, [...(this.taken.get(fn) ?? []), ...taken]);
  }

  /** What the callers of an entry with a contract must know: where the whole
   *  parameters are on the wire, and where the answer is. */
  private placeAll(): void {
    for (const [fn, entries] of this.of) {
      for (const e of entries) {
        const kind = e.contract.slice(0, e.contract.indexOf(':'));
        if (kind === 'http' || kind === 'graphql') e.answer = this.answers.of(fn);
        const place = WHOLE[kind];
        const all = this.taken.get(fn) ?? [];
        const missing = place ? e.params.filter((param) => !all.some((t) => t.param === param)) : [];
        if (missing.length) this.taken.set(fn, [...all, ...missing.map((param) => ({ param, part: [], place }))]);
      }
    }
  }

  add(fn: FunctionNode, entry: Entry | undefined, gives: readonly string[] = []): void {
    const params = parametersOf(fn);
    gives.forEach((type, i) => {
      if (type && params[i]) this.p.library.given.set(params[i]!, type);
    });
    if (!entry) return;
    // what says more about an entry of the same kind takes its place
    const all = (this.of.get(fn) ?? []).filter((x) => x.kind !== entry.kind || (x.contract !== '' && x.contract !== entry.contract));
    const known = this.of.get(fn)?.some((x) => x.kind === entry.kind && x.contract !== '');
    if (entry.contract || !known) all.push(entry);
    this.of.set(fn, all);
  }

  private read(sf: ts.SourceFile, last: ReadonlySet<string>): void {
    // a function that only the framework calls is still an entry
    const isFramework = this.p.code.get(sf)?.isFramework;
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && !isFramework) this.noteCall(bare(n.expression));
      if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && n.arguments?.length) {
        const f = bare(n.expression);
        const name = ts.isPropertyAccessExpression(f) ? f.name : f;
        if (ts.isCallExpression(n) && ts.isIdentifier(name) && this.subscribes.has(name.text)) this.p.clients.topics.note(n);
        if (ts.isIdentifier(name) && (last.has(name.text) || this.isRenamed(name, last))) this.calls.push(n);
      } else if (ts.isClassLike(n)) this.decorated(n);
      else if (ts.isVariableDeclaration(n) && n.type && n.initializer && ts.isTypeReferenceNode(n.type)) this.typed(n.type, n.initializer);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }

  private noteCall(f: ts.Expression): void {
    if (!ts.isIdentifier(f) && !ts.isPropertyAccessExpression(f)) return;
    const d = this.p.symbolAt(ts.isIdentifier(f) ? f : f.name)?.valueDeclaration;
    if (!d || !this.p.isOwn(d)) return;
    const fn = functionIn(d) ?? fieldMethod(d) ?? d;
    if (isFunctionNode(fn)) this.called.add(fn);
  }

  /** `import { serve as start } from …`, `import AnyName from 'koa-router'`,
   *  `const AnyName = require('koa-router')` */
  private isRenamed(name: ts.Identifier, last: ReadonlySet<string>): boolean {
    const d = this.p.checker.getSymbolAtLocation(name)?.declarations?.[0];
    if (!d) return false;
    if (ts.isImportSpecifier(d)) return !!d.propertyName && last.has(d.propertyName.text);
    let from: ts.Expression | undefined;
    if (ts.isImportClause(d)) from = d.parent.moduleSpecifier as ts.Expression;
    else if (ts.isVariableDeclaration(d) && d.initializer) from = moduleName(bare(d.initializer));
    return !!from && ts.isStringLiteralLike(from) && this.packages.has(from.text);
  }

  // ---- handlers that a library function gets ----

  /** Says if the function of the call is known. */
  private register(call: LibraryCall): boolean {
    const callee = this.p.library.callee(call);
    for (const row of (callee && this.byMount.get(callee.name)) ?? []) this.routers.add(row, call, callee!);
    const rows = callee && this.byCallee.get(callee.name);
    if (!rows) return !!callee && !callee.name.startsWith('?');
    const args = call.arguments ?? [];
    const before = callee.object ? 1 : 0;
    const taken = new Set<FunctionNode>();
    for (const row of rows) {
      const place = placeOf(row.handler ?? `Arg(${before})`);
      if (!place || (row.event !== undefined && row.event !== this.textAt(`Arg(${before})`, args, before))) continue;
      const at = place.argument - before;
      const found = place.parts.length ? this.held(args[at], place.parts) : args.slice(at).flatMap((a) => this.functions(a).map((fn) => ({ fn, names: [] })));
      for (const { fn, names } of found) {
        if (taken.has(fn) || (row.parameters !== undefined && fn.parameters.length !== row.parameters)) continue;
        taken.add(fn);
        this.handlers.set(call, [...(this.handlers.get(call) ?? []), { fn, argument: args.findIndex((a, i) => i >= at && (place.parts.length > 0 || this.functions(a).includes(fn))), names }]);
        const text = (where: string | undefined): string | undefined => (before && where === 'Arg(0)' ? this.pathOfObject(callee.object!) : this.textAt(where, args, before));
        this.add(fn, undefined, row.gives);
        const paths = row.address === undefined && names.length ? [names.join('.')] : this.addressesAt(row.address, args, before, () => text(row.address));
        if (row.kind === 'http' && callee.object) {
          const address = paths.length || !row.before ? paths : [];
          if (row.before || paths.length) this.middleware.add({ fn, gives: row.gives ?? [], call, on: callee.object, before: !!row.before, all: row.method === undefined, paths: address });
        }
        if (row.before) {
          this.add(fn, this.entry(row, undefined, undefined, row.request));
          continue;
        }
        if (row.topic !== undefined) {
          this.later.push(() => {
            const topics = this.p.clients.topics.ofHandler(row, call, before);
            for (const x of topics.length ? topics : [undefined]) this.add(fn, this.entry(row, undefined, x, row.request));
          });
          continue;
        }
        this.later.push(() => {
          const fronts = row.kind === 'http' && callee.object ? this.routers.prefixes(callee.object) : [''];
          const all = paths.length ? paths.flatMap((x) => fronts.map((f) => (f ? joined(f, x) : x))) : [undefined];
          for (const x of all) this.add(fn, this.entry(row, text(row.method), x, row.request));
        });
      }
    }
    return true;
  }

  private entry(row: EntryRow, method: string | undefined, address: string | undefined, request: readonly number[] = []): Entry | undefined {
    if (!row.kind) return undefined;
    let contract = '';
    if (address !== undefined && row.topic !== undefined) contract = topicContract(address);
    else if (address !== undefined) contract = row.kind === 'http' ? httpContractName((method ?? '').toUpperCase(), canonPath(address)) : `${row.kind}:${address}`;
    return { kind: row.kind, contract, params: request };
  }

  /** The paths at a place: `app.get(['/a', '/b'], show)` has two. */
  private addressesAt(where: string | undefined, args: readonly ts.Expression[], before: number, one: () => string | undefined): string[] {
    const text = one();
    if (text !== undefined) return [text];
    const place = placeOf(where);
    const e = place && !place.parts.length ? args[place.argument - before] : undefined;
    return e ? this.texts(e) : [];
  }

  /** The text that the code writes, or all texts of a list. */
  texts(e: ts.Expression): string[] {
    const one = this.p.texts.of(e);
    if (one !== undefined) return [one];
    const list = this.literal(e);
    return list && ts.isArrayLiteralExpression(list) ? list.elements.flatMap((x) => this.p.texts.of(x) ?? []) : [];
  }

  /** A constant of a row, or the text at a place in the call. */
  private textAt(where: string | undefined, args: readonly ts.Expression[], before: number): string | undefined {
    if (where === undefined) return undefined;
    const place = placeOf(where);
    if (!place) return where;
    let e = args[place.argument - before] as ts.Expression | undefined;
    for (const name of place.parts) e = e && name !== undefined ? this.member(e, name) : undefined;
    return e && this.p.texts.of(e);
  }

  /** `router.route('/users').get(show)`: the text that the calls in front have. */
  private pathOfObject(e0: ts.Expression): string | undefined {
    for (let e = bare(e0); ts.isCallExpression(e) && ts.isPropertyAccessExpression(bare(e.expression)); e = bare((bare(e.expression) as ts.PropertyAccessExpression).expression)) {
      const [first] = e.arguments;
      const text = first && !this.functions(first).length ? this.p.texts.of(first) : undefined;
      if (text !== undefined) return text;
    }
    return undefined;
  }

  // ---- decorators ----

  private decorated(c: ts.ClassLikeDeclaration): void {
    for (const m of c.members) {
      if (!ts.isMethodDeclaration(m) || !m.body) continue;
      const request: number[] = [];
      m.parameters.forEach((x, i) => {
        for (const d of ts.getDecorators(x) ?? []) {
          const row = this.ofParameter.get(this.decoratorName(d) ?? '');
          if (row?.request) request.push(i);
          if (row?.place) this.placed(m, x, i, row.place, d);
          if (row?.type) this.p.library.given.set(x, row.type);
        }
      });
      for (const d of ts.getDecorators(m) ?? []) {
        for (const row of this.byDecorator.get(this.decoratorName(d) ?? '') ?? []) {
          const over = (ts.getDecorators(c) ?? []).find((x) => row.under !== undefined && this.decoratorName(x) === row.under);
          const own = this.decoratorTexts(d, row.address ?? listOf(row.topic)[0]);
          const paths = over ? this.decoratorTexts(over, 'Arg(0)').flatMap((a) => own.map((b) => `${a ?? ''}/${b ?? ''}`)) : own;
          this.add(m, undefined, row.gives);
          this.later.push(() => {
            const all = over && row.kind === 'http' ? paths.flatMap((x) => this.nest.addresses(c, m, x!)) : paths;
            for (const x of all) this.add(m, this.entry(row, row.method, x, [...request, ...(row.request ?? [])]));
          });
        }
      }
    }
  }

  /** `@Body() user`, `@Param('id') id` */
  private placed(m: FunctionNode, x: ts.ParameterDeclaration, param: number, place: string, d: ts.Decorator): void {
    const e = bare(d.expression);
    const first = ts.isCallExpression(e) ? e.arguments[0] : undefined;
    const text = first && (this.p.texts.of(first) ?? this.textAt('Arg(0).<object#name>', [first], 0));
    const isText = this.p.types.at(x).cls === TypeClass.STRING;
    const taken = { param, part: [], place, names: text === undefined ? [] : [text], isText, fields: this.p.clients.shapes.fieldsOf(x) };
    this.taken.set(m, [...(this.taken.get(m) ?? []), taken]);
  }

  private decoratorName(d: ts.Decorator): string | undefined {
    const e = bare(d.expression);
    return ts.isCallExpression(e) ? this.p.library.callee(e)?.name : this.p.library.reached(e)?.name;
  }

  /** The paths in a decorator: `@Get(['a', 'b'])` has two. */
  private decoratorTexts(d: ts.Decorator, where: string | undefined): Array<string | undefined> {
    const e = bare(d.expression);
    if (!ts.isCallExpression(e)) return [''];
    // @Controller({ path: 'users' })
    const [first] = e.arguments;
    const path = first && ts.isObjectLiteralExpression(bare(first)) ? this.member(first, 'path') : undefined;
    const found = path ? this.texts(path) : this.addressesAt(where, e.arguments, 0, () => this.textAt(where, e.arguments, 0));
    return found.length ? found : [undefined];
  }

  /** The code that makes an object, or the declaration that gets it. */
  made(e: ts.Expression): ts.Node | undefined {
    return this.routers.made(e);
  }

  // ---- functions with a declared type ----

  private typed(type: ts.TypeReferenceNode, value: ts.Expression): void {
    const rows = this.byType.get(this.p.library.ofType(type.typeName) ?? '');
    for (const row of rows ?? []) {
      for (const fn of this.functions(value)) this.add(fn, this.entry(row, row.method, undefined, row.request), row.gives);
    }
  }

  // ---- the way from an expression to a function ----

  /** The functions that a file exports under the name. */
  exported(sf: ts.SourceFile, name: string): FunctionNode[] {
    const s = this.p.checker.getSymbolAtLocation(sf)?.exports?.get(name as ts.__String);
    return s ? this.ofSymbol(s, 0) : [];
  }

  exportsOf(sf: ts.SourceFile): string[] {
    return [...(this.p.checker.getSymbolAtLocation(sf)?.exports?.keys() ?? [])].map(String);
  }

  /** `export const actions = { save: async (event) => … }` */
  exportedMembers(sf: ts.SourceFile, name: string): Held[] {
    const s = this.p.checker.getSymbolAtLocation(sf)?.exports?.get(name as ts.__String);
    const d = s && (this.p.resolved(s).valueDeclaration ?? s.declarations?.[0]);
    const from = d && ts.isVariableDeclaration(d) ? d.initializer : d && ts.isExportAssignment(d) ? d.expression : undefined;
    return this.held(from, [undefined]);
  }

  private ofSymbol(s0: ts.Symbol, depth: number): FunctionNode[] {
    const s = this.p.resolved(s0);
    for (const d of [s.valueDeclaration, ...(s.declarations ?? [])]) {
      const found = d && this.p.isOwn(d) ? this.ofDeclaration(d, depth) : [];
      if (found.length) return found;
    }
    return [];
  }

  private ofDeclaration(d: ts.Declaration, depth: number): FunctionNode[] {
    const fn = functionIn(d);
    if (fn) return fn.body ? [fn] : [];
    if (isFunctionNode(d)) return d.body ? [d] : [];
    let from: ts.Expression | undefined;
    if (ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d)) from = d.initializer;
    else if (ts.isExportAssignment(d)) from = d.expression;
    else from = assignedBy(d);
    return from ? this.functions(from, depth + 1) : [];
  }

  /** The functions of the project that a library gets with this expression. */
  functions(e0: ts.Expression, depth = 0): FunctionNode[] {
    if (depth > DEPTH) return [];
    const e = bare(e0);
    const next = (x: ts.Expression): FunctionNode[] => this.functions(x, depth + 1);
    if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return [e];
    if (ts.isArrayLiteralExpression(e)) return e.elements.flatMap((x) => next(ts.isSpreadElement(x) ? x.expression : x));
    if (ts.isConditionalExpression(e)) return [...next(e.whenTrue), ...next(e.whenFalse)];
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
      const s = this.p.symbolAt(ts.isIdentifier(e) ? e : e.name);
      return s ? this.ofSymbol(s, depth) : [];
    }
    if (!ts.isCallExpression(e)) return [];
    const module = this.moduleValue(e);
    if (module) return this.ofSymbol(module, depth);
    const f = bare(e.expression);
    if (ts.isPropertyAccessExpression(f) && f.name.text === 'bind') return next(f.expression);
    // catchErrors(async (req, res) => …)
    const inside = e.arguments.flatMap(next);
    return inside.length ? inside : this.functions(f, depth + 1).flatMap((maker) => this.givenBy(maker, depth));
  }

  /** `const show = (db) => async (req, res) => …`: the function that `show(db)` gives. */
  private givenBy(maker: FunctionNode, depth: number): FunctionNode[] {
    return this.returned(maker).flatMap((x) => this.functions(x, depth + 1));
  }

  /** What a function gives back. */
  returned(fn: FunctionNode): ts.Expression[] {
    const { body } = fn;
    if (!body) return [];
    if (!ts.isBlock(body)) return [body as ts.Expression];
    const out: ts.Expression[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isReturnStatement(n) && n.expression) out.push(n.expression);
      else if (!isFunctionNode(n) && !ts.isClassLike(n)) ts.forEachChild(n, visit);
    };
    visit(body);
    return out;
  }

  /** `require('./users')`, `import('./users')`: what the file of the project exports. */
  moduleValue(e: ts.CallExpression): ts.Symbol | undefined {
    const name = moduleName(e);
    if (!name || !/^[./]/.test(name.text)) return undefined;
    const all = this.p.checker.getSymbolAtLocation(name)?.exports;
    const s = all?.get(ts.InternalSymbolName.ExportEquals) ?? all?.get(ts.InternalSymbolName.Default);
    return s && this.p.resolved(s);
  }

  /** The functions at a part of an object: `handler` of `{ url, handler }`. In a
   *  list they are at this part of each element. */
  held(e0: ts.Expression | undefined, parts: ReadonlyArray<string | undefined>, names: readonly string[] = [], depth = 0): Held[] {
    if (!e0 || depth > DEPTH) return [];
    if (parts.length === 0) return this.functions(e0).map((fn) => ({ fn, names }));
    const e = this.literal(e0);
    if (!e) return [];
    const [part, ...others] = parts;
    if (ts.isArrayLiteralExpression(e)) {
      return e.elements.flatMap((x) => this.held(ts.isSpreadElement(x) ? x.expression : x, parts, names, depth + 1));
    }
    const out: Held[] = [];
    for (const m of e.properties) {
      if (ts.isSpreadAssignment(m)) {
        out.push(...this.held(m.expression, parts, names, depth + 1));
        continue;
      }
      const name = propertyName(m.name);
      if (name === undefined || (part !== undefined && part !== name)) continue;
      const now = part === undefined ? [...names, name] : names;
      if (ts.isMethodDeclaration(m)) {
        if (others.length === 0) out.push({ fn: m, names: now });
      } else if (ts.isPropertyAssignment(m)) out.push(...this.held(m.initializer, others, now, depth + 1));
      else if (ts.isShorthandPropertyAssignment(m)) out.push(...this.held(m.name, others, now, depth + 1));
    }
    return out;
  }

  /** The object or the list that the code writes for an expression. */
  literal(e0: ts.Expression, depth = 0): ts.ObjectLiteralExpression | ts.ArrayLiteralExpression | undefined {
    const e = bare(e0);
    if (ts.isObjectLiteralExpression(e) || ts.isArrayLiteralExpression(e)) return e;
    if (depth > DEPTH || (!ts.isIdentifier(e) && !ts.isPropertyAccessExpression(e))) return undefined;
    const d = this.p.symbolAt(ts.isIdentifier(e) ? e : e.name)?.valueDeclaration;
    const from = d && this.p.isOwn(d) && (ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d)) ? d.initializer : undefined;
    return from && this.literal(from, depth + 1);
  }

  member(e: ts.Expression, name: string): ts.Expression | undefined {
    const o = this.literal(e);
    if (!o || !ts.isObjectLiteralExpression(o)) return undefined;
    for (const m of o.properties) {
      if (ts.isPropertyAssignment(m) && propertyName(m.name) === name) return m.initializer;
      if (ts.isShorthandPropertyAssignment(m) && m.name.text === name) return m.name;
    }
    return undefined;
  }
}

const parametersOf = (fn: FunctionNode): ts.ParameterDeclaration[] => fn.parameters.filter((x) => x.name.getText() !== 'this');

/** `<object#events>["data"]` */
function partsOf(text: string): Part[] {
  return [...text.matchAll(/<object#([^>]+)>|\["([^"]+)"\]|\{\}/g)].map((m) => (m[1] !== undefined ? field(m[1]) : m[2] !== undefined ? item(m[2]) : ITEMS));
}

/** Another file can add parts to an object, and the places of its parts. */
const oneMessage = (all: readonly MessageRow[]): MessageRow => ({
  type: all[0]!.type,
  parts: [...new Set(all.flatMap((r) => r.parts))],
  places: Object.assign({}, ...all.map((r) => r.places)) as MessageRow['places'],
  kind: all.find((r) => r.kind)?.kind,
});

const lastName = (full: string): string => full.slice(full.lastIndexOf('.') + 1).replace(/\(\)$/, '');

function group<R>(rows: readonly R[], key: (r: R) => string | undefined): Map<string, R[]> {
  const out = new Map<string, R[]>();
  for (const r of rows) {
    const k = key(r);
    if (k === undefined) continue;
    const all = out.get(k);
    if (all) all.push(r);
    else out.set(k, [r]);
  }
  return out;
}
