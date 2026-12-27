// Messages of a queue: the topic of a call that sends, and the topics that a
// handler gets.
import ts from 'typescript';
import type { Request, Sent } from './clients.js';
import { bare, type Project } from './project.js';
import { listOf, type ClientRow, type EntryRow } from './rows.js';
import { spotOf, type AnyCall, type Found, type Shapes } from './shapes.js';
import { HOLE } from './texts.js';

const PLACES = ['value', 'key', 'headers'] as const;
/** In the place of a row: each element of a list. */
const EACH = '{}';

export const topicContract = (topic: string): string => `kafka:${topic}`;

export class Topics {
  /** the calls that name the topics of a consumer: `consumer.subscribe({ topic })` */
  private readonly subscribed: ts.CallExpression[] = [];

  constructor(
    private readonly p: Project,
    private readonly shapes: Shapes,
  ) {}

  /** The messages of a call that sends. One call can have a list of topics. */
  requestOf(row: ClientRow, call: AnyCall, before: number): Request | undefined {
    const spot = spotOf(row.topic!);
    if (!spot) return undefined;
    const upTo = spot.names.indexOf(EACH) + 1;
    const all: readonly Found[] = upTo ? this.shapes.each(call, { ...spot, names: spot.names.slice(0, upTo) }, before) : [call];
    const sent: Sent[] = [];
    let first: string | undefined;
    for (const of of all) {
      if (typeof of === 'string') continue;
      const inside = (names: readonly string[], index: number): readonly Found[] =>
        upTo ? this.shapes.eachIn(of, names.slice(upTo)) : this.shapes.each(call, { ...spot, index, names }, before);
      const [topic] = inside(spot.names, spot.index).flatMap((x) => this.text(x) ?? []);
      if (topic === undefined) continue;
      const contract = topicContract(topic);
      first ??= contract;
      for (const place of PLACES) {
        for (const at of listOf(row[place]).flatMap((text) => spotOf(text) ?? [])) {
          const found = inside(at.names, at.index);
          for (const x of found) if (x !== 'nothing') sent.push({ place, spot: at, expr: x === 'unknown' ? undefined : x, contract });
        }
      }
    }
    return first === undefined ? undefined : { contract: first, host: '', inAddress: [], sent };
  }

  private text(x: Found): string | undefined {
    const text = typeof x === 'string' ? undefined : this.p.texts.of(x);
    return text === undefined || text === '' || text.includes(HOLE) ? undefined : text;
  }

  note(call: ts.CallExpression): void {
    this.subscribed.push(call);
  }

  /** The topics of the handler that this call gets. */
  ofHandler(row: EntryRow, call: AnyCall, before: number): string[] {
    const places = listOf(row.topic).flatMap((text) => spotOf(text) ?? []);
    const at = (c: AnyCall, first: number): string[] => places.flatMap((spot) => this.shapes.each(c, spot, first)).flatMap((x) => this.text(x) ?? []);
    if (row.subscribe === undefined) return [...new Set(at(call, before))];
    const own = this.consumer(call);
    const same = this.subscribed.filter((c) => own && this.consumer(c) === own && this.p.library.callee(c)?.name === row.subscribe);
    return [...new Set(same.flatMap((c) => at(c, 1)))];
  }

  /** The code that made the object of the method, or its declaration. */
  private consumer(call: AnyCall): ts.Node | undefined {
    const f = bare(call.expression);
    if (!ts.isPropertyAccessExpression(f)) return undefined;
    const object = this.shapes.origin(f.expression);
    if (ts.isCallExpression(object) || ts.isNewExpression(object)) return object;
    const name = ts.isPropertyAccessExpression(object) ? object.name : object;
    return this.p.symbolAt(name)?.valueDeclaration;
  }
}
