// What a call of a client library sends, and where: the rules (rows `client`)
// say which argument has the address, the method and the data.
import ts from 'typescript';
import { httpContractName } from '../http.js';
import type { Sdl } from '../sdl.js';
import { Addresses, readAddress, withBase, type InAddress, type Piece } from './address.js';
import { bare, type Project } from './project.js';
import { listOf, type ClientRow, type Rows } from './rows.js';
import { awaited, Shapes, spotOf, type AnyCall, type Found, type Spot } from './shapes.js';
import { Operations, type Asked } from './operations.js';
import { HOLE } from './texts.js';
import { Topics } from './topics.js';

/** A part of a request in the arguments of the call. */
export interface Sent {
  readonly place: string;
  readonly spot: Spot;
  /** the expression at the spot; undefined when the code there is not known */
  readonly expr?: ts.Expression;
  /** the name of the value in this place */
  readonly name?: string;
  /** the contract, when a call can have several ones */
  readonly contract?: string;
}

export interface Request {
  readonly contract: string;
  readonly host: string;
  /** the values in the address */
  readonly inAddress: readonly InAddress[];
  /** a GraphQL operation: the fields that it asks for */
  readonly operation?: Asked & { readonly variables: Found; readonly at?: Spot };
  /** the place of the address, when an argument has it */
  readonly address?: Spot;
  readonly sent: readonly Sent[];
  readonly answer?: Spot;
}

/** The start of a request: the method and the address. */
interface Start {
  readonly method: string;
  readonly pieces: readonly Piece[];
  readonly address: Spot;
  readonly host: readonly Piece[] | undefined;
}

/** How many calls stand between a request and its start: `get(url).set(…).query(…)`. */
const CHAIN = 12;

export class Clients {
  readonly shapes: Shapes;
  readonly addresses: Addresses;
  readonly operations: Operations;
  readonly topics: Topics;
  private readonly rows = new Map<string, ClientRow[]>();
  /** the packages with functions that make a client with a base address */
  private readonly withMakers = new Set<string>();
  /** a row says at the call that makes a client where the document of its requests is */
  private readonly hasSends: boolean;

  constructor(
    private readonly p: Project,
    rows: Rows,
    sdl: Sdl,
  ) {
    this.shapes = new Shapes(p);
    this.addresses = new Addresses(p, this.shapes);
    this.operations = new Operations(p, this.shapes, sdl);
    this.topics = new Topics(p, this.shapes);
    this.hasSends = rows.client.some((r) => r.sends !== undefined && r.document !== undefined);
    for (const r of rows.client) {
      const all = this.rows.get(r.callee);
      if (all) all.push(r);
      else this.rows.set(r.callee, [r]);
      if (isMaker(r)) this.withMakers.add(packageOf(r.callee));
    }
  }

  /** What the call of the library function `name` sends. `before`: 1 when
   *  argument 0 is the object of the method. */
  requestOf(name: string, call: AnyCall, before: number): Request | undefined {
    let message: Request | undefined;
    for (const row of this.rowsOf(name)) {
      if (row.sends !== undefined) continue;
      if (row.topic !== undefined) {
        const r = this.topics.requestOf(row, call, before);
        // `emit(topic, x)`: x is the message, or an object with a value and a key
        if (r?.sent.some((s) => s.place === 'value' && s.expr)) return r;
        message ??= r;
        continue;
      }
      if (row.document !== undefined) {
        const sent = this.found(row.document, call, before);
        const at = row.variables === undefined ? undefined : spotOf(row.variables);
        const variables = at ? this.shapes.at(call, at, before) : 'nothing';
        const r = typeof sent === 'string' ? undefined : this.operation(sent, variables, row.answer === undefined ? undefined : spotOf(row.answer), at);
        if (r) return r;
        continue;
      }
      const start = row.request === undefined ? this.start(row, call, before) : this.startAt(call, spotOf(row.request), before);
      const address = start && readAddress(start.pieces);
      if (!address) continue;
      const inBody = this.operationIn(row, call, before);
      if (inBody) return inBody;
      const own = row.request === undefined;
      const host = start.host && readAddress(['//', ...start.host])?.host;
      return {
        contract: httpContractName(start.method, address.path),
        host: (host ?? address.host) || this.nameOfHost(start.host ?? start.pieces),
        inAddress: own ? address.values : [],
        address: own ? start.address : undefined,
        sent: this.sent(row, call, before),
        answer: row.answer === undefined ? undefined : spotOf(row.answer),
      };
    }
    return message ?? this.fromHandler(call, before);
  }

  /** The request that a call of a handler sends, when a row with `sends` has said
   *  at the call that made the handler where its document is:
   *
   *  `const endpoint = maker.create({ document }); const client = endpoint.getHandler();`
   *  and then `client.call(variables)` or `client(variables)`. The row is at `create`, it says
   *  `sends = 'Return(0).<object#getHandler()>.<object#call>'` for the first and
   *  `sends = 'Return(0).<object#getHandler()>'` for the second, `document` at this call, and
   *  `variables` and `answer` at the call of the handler. */
  private fromHandler(call: AnyCall, before: number): Request | undefined {
    if (!this.hasSends) return undefined;
    const f = bare(call.expression);
    // the steps from the result of a call to the method that this call runs:
    // the row is at the one that made the handler. `client(variables)` has no
    // method: the handler itself is the function that this call runs
    const steps = ts.isPropertyAccessExpression(f) ? [f.name.text] : [];
    const calls: AnyCall[] = [];
    let at: ts.Expression = ts.isPropertyAccessExpression(f) ? f.expression : f;
    for (let i = 0; i < CHAIN; i++) {
      const made = this.shapes.origin(at);
      if (!isCall(made)) break;
      const g = bare(made.expression);
      if (!ts.isPropertyAccessExpression(g)) break;
      calls.push(made);
      steps.unshift(`${g.name.text}()`);
      at = g.expression;
    }
    for (const [i, made] of calls.entries()) {
      const callee = this.p.library.callee(made);
      // `sends` says the steps from the result of the call that it is at
      const said = steps.slice(calls.length - i).join('.');
      for (const row of (callee && this.rows.get(callee.name)) ?? []) {
        if (row.sends === undefined || row.document === undefined) continue;
        if (spotOf(row.sends)?.names.join('.') !== said) continue;
        // the object of the method is argument 0, as at the call itself
        const document = this.found(row.document, made, 1);
        const at = row.variables === undefined ? undefined : spotOf(row.variables);
        const variables = at ? this.shapes.at(call, at, before) : 'nothing';
        const r = typeof document === 'string' ? undefined : this.operation(document, variables, row.answer === undefined ? undefined : spotOf(row.answer), at);
        if (r) return r;
      }
    }
    return undefined;
  }

  /** The request of `save(…)`, when `const [save] = useMutation(DOCUMENT)` made the function. */
  requestOfMade(call: ts.CallExpression): Request | undefined {
    const from = this.shapes.partOfCall(call.expression);
    const callee = from && this.p.library.callee(from.call);
    const rows = callee ? this.rowsOf(callee.name) : [];
    const row = rows.find((r) => r.sends !== undefined && spotOf(r.sends)?.names.join('.') === from!.name);
    if (!row?.document) return undefined;
    const document = this.found(row.document, from!.call, callee!.object ? 1 : 0);
    const at = row.variables === undefined ? undefined : spotOf(row.variables);
    const variables = at ? this.shapes.at(call, at, 0) : 'nothing';
    return typeof document === 'string' ? undefined : this.operation(document, variables, row.answer === undefined ? undefined : spotOf(row.answer));
  }

  /** `{process.env.ORDERS_URL}`: the code does not say the host, but a name for it. */
  private nameOfHost(pieces: readonly Piece[]): string {
    const first = pieces.find((x) => x !== '');
    if (first === undefined || typeof first === 'string') return '';
    const names = [first.expr, this.shapes.origin(first.expr)].map(settingOf).filter((x) => x);
    return names.length ? `{${[...new Set(names)].join('.')}}` : '';
  }

  /** Is there a row for the function? */
  isClient(name: string): boolean {
    return this.rowsOf(name).length > 0;
  }

  private operation(document: ts.Expression, variables: Found, answer: Spot | undefined, at?: Spot): Request | undefined {
    const asked = this.operations.of(document);
    const [first] = asked.fields;
    return first && { contract: first.contract, host: '', inAddress: [], sent: [], operation: { ...asked, variables, at }, answer };
  }

  /** `fetch('/graphql', { method: 'POST', body: JSON.stringify({ query, variables }) })` */
  private operationIn(row: ClientRow, call: AnyCall, before: number): Request | undefined {
    for (const place of listOf(row.body)) {
      const body = this.found(place, call, before);
      const object = typeof body === 'string' ? undefined : this.shapes.origin(withoutJson(this.shapes.origin(body)));
      if (!object || !ts.isObjectLiteralExpression(object)) continue;
      const query = this.shapes.member(object, ['query']);
      const answer = row.answer === undefined ? undefined : spotOf(`${row.answer}.<object#data>`);
      const r = typeof query === 'string' ? undefined : this.operation(query, this.shapes.member(object, ['variables']), answer);
      if (r) return r;
    }
    return undefined;
  }

  /** The rows of a library function. In `post().set().set().send` each call
   *  gives the same request, so the rows of `post().send` count. */
  private rowsOf(name: string): readonly ClientRow[] {
    const chain = /^(.+?\(\))(?:\.\w+\(\))+(\.\w+)$/.exec(name);
    return this.rows.get(name) ?? (chain && this.rows.get(chain[1]! + chain[2]!)?.filter((r) => r.request !== undefined)) ?? [];
  }

  private sent(row: ClientRow, call: AnyCall, before: number): Sent[] {
    const out: Sent[] = [];
    const name = row.name === undefined ? undefined : this.text(row.name, call, before);
    for (const place of ['body', 'query', 'headers'] as const) {
      for (const text of listOf(row[place])) {
        const spot = spotOf(text);
        const found = spot && this.shapes.at(call, spot, before);
        if (!found || found === 'nothing') continue;
        out.push({ place, spot, expr: found === 'unknown' ? undefined : found, name });
      }
    }
    return out;
  }

  private text(where: string, call: AnyCall, before: number): string | undefined {
    const spot = spotOf(where);
    const found = spot && this.shapes.at(call, spot, before);
    return found && typeof found !== 'string' ? this.p.texts.of(found) : undefined;
  }

  // ---- the method and the address ----

  private start(row: ClientRow, call: AnyCall, before: number): Start | undefined {
    const address = row.address === undefined ? undefined : spotOf(row.address);
    const at = address && this.shapes.at(call, address, before);
    if (!at || at === 'nothing' || at === 'unknown') return undefined;
    // `got({ url })`: another row has the place of the address
    if (address.names.length === 0 && ts.isObjectLiteralExpression(this.shapes.origin(at))) return undefined;
    const host = listOf(row.host).map((h) => this.found(h, call, before)).find((x) => x !== 'nothing');
    return {
      method: this.method(row.method, call, before),
      address,
      pieces: withBase(host === undefined ? this.baseOfRequest(row, call, before) : [], this.addresses.pieces(at)),
      host: host === undefined ? undefined : host === 'unknown' ? [{ expr: at }] : this.addresses.pieces(host as ts.Expression),
    };
  }

  private found(where: string, call: AnyCall, before: number): Found {
    const spot = spotOf(where);
    return spot ? this.shapes.at(call, spot, before) : 'nothing';
  }

  private method(where: string | undefined, call: AnyCall, before: number): string {
    if (where === undefined) return 'GET';
    if (!spotOf(where)) return where;
    const found = this.found(where, call, before);
    if (found === 'nothing') return 'GET';
    const text = found === 'unknown' ? undefined : this.p.texts.of(found);
    return text === undefined || text.includes(HOLE) ? '' : text.toUpperCase();
  }

  /** The request that made the object at the spot, through the calls between them. */
  private startAt(call: AnyCall, spot: Spot | undefined, before: number): Start | undefined {
    let at = spot && this.shapes.at(call, spot, before);
    for (let i = 0; i < CHAIN && at && typeof at !== 'string'; i++) {
      const made = this.shapes.origin(at);
      if (!isCall(made)) return undefined;
      const callee = this.p.library.callee(made);
      const first = callee?.object ? 1 : 0;
      for (const row of callee ? this.rowsOf(callee.name) : []) {
        const start = row.request === undefined && this.start(row, made, first);
        if (start) return start;
      }
      const f = bare(made.expression);
      at = ts.isPropertyAccessExpression(f) ? f.expression : undefined;
    }
    return undefined;
  }

  // ---- the base address ----

  private baseOfRequest(row: ClientRow, call: AnyCall, before: number): readonly Piece[] {
    if (row.base !== undefined) {
      const found = this.found(row.base, call, before);
      if (found === 'unknown') return [{ expr: call }];
      if (found !== 'nothing') return this.addresses.pieces(found);
    }
    if (!this.withMakers.has(packageOf(row.callee))) return [];
    const f = bare(call.expression);
    return this.baseOf(ts.isPropertyAccessExpression(f) ? f.expression : f, 0);
  }

  /** The base address of the requests that an object sends. */
  private baseOf(object: ts.Expression, depth: number): readonly Piece[] {
    const made = this.shapes.origin(object);
    const unknown: readonly Piece[] = [{ expr: object }];
    if (depth > CHAIN) return unknown;
    if (!isCall(made)) return this.isOfModule(made) ? [] : unknown;
    const callee = this.p.library.callee(made);
    const row = callee && this.rows.get(callee.name)?.find(isMaker);
    if (!row) return unknown;
    const found = this.found(row.base!, made, callee.object ? 1 : 0);
    if (found === 'unknown') return unknown;
    const f = bare(made.expression);
    const above = ts.isPropertyAccessExpression(f) ? this.baseOf(f.expression, depth + 1) : [];
    return found === 'nothing' ? above : withBase(above, this.addresses.pieces(found));
  }

  /** `axios`, `got`: the object that the package exports, or one that each file has. */
  private isOfModule(e0: ts.Expression): boolean {
    let e = awaited(e0);
    while (ts.isPropertyAccessExpression(e)) e = bare(e.expression);
    if (!ts.isIdentifier(e)) return false;
    const d = this.p.checker.getSymbolAtLocation(e)?.declarations?.[0];
    if (!d || !this.p.isOwn(d)) return true;
    // the import of a file of the project is a name for something of it
    const own = this.p.symbolAt(e)?.declarations?.[0];
    return (ts.isImportSpecifier(d) || ts.isImportClause(d) || ts.isNamespaceImport(d)) && !(own && own !== d && this.p.isOwn(own));
  }
}

/** `ordersApi`, `config.orders.url`, `ORDERS_URL` of `env('ORDERS_URL')` */
function settingOf(e0: ts.Expression): string {
  const e = bare(e0);
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return [settingOf(e.expression), e.name.text].filter((x) => x).join('.');
  if (ts.isBinaryExpression(e)) return settingOf(e.left);
  const key = ts.isElementAccessExpression(e) ? e.argumentExpression : ts.isCallExpression(e) ? e.arguments[0] : undefined;
  return key && ts.isStringLiteralLike(key) && /^[\w.-]+$/.test(key.text) ? key.text : '';
}

/** `x` of `JSON.stringify(x)` */
const withoutJson = (e: ts.Expression): ts.Expression => (ts.isCallExpression(e) && e.expression.getText() === 'JSON.stringify' && e.arguments[0]) || e;

const isMaker = (r: ClientRow): boolean => r.address === undefined && r.request === undefined && r.document === undefined && r.topic === undefined && r.base !== undefined;
const isCall = (e: ts.Node): e is AnyCall => ts.isCallExpression(e) || ts.isNewExpression(e);

/** `axios` of `axios.AxiosInstance.get`, `@acme/http` of `@acme/http.client.get` */
const packageOf = (callee: string): string => /^(@[^/]+\/)?[^.(]*/.exec(callee)![0];
