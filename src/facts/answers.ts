// How a handler answers: with its result, with a part of its result, or by the
// object that it writes the answer to. The rules have rows `answer` for this.
import ts from 'typescript';
import { field } from './ir.js';
import type { FunctionNode, Project } from './project.js';
import type { MessagePart } from './requests.js';
import type { AnswerRow, Rows } from './rows.js';
import { awaited, namesOf, resultsOf } from './shapes.js';

/** A way to answer that the facts do not show. */
const NOT_SHOWN: MessagePart = { at: 0, path: [] };

export class Answers {
  private readonly byType = new Map<string, AnswerRow>();
  private readonly byCallee = new Map<string, AnswerRow>();

  constructor(
    private readonly p: Project,
    rows: Rows,
  ) {
    for (const r of rows.answer) {
      if (r.type !== undefined) this.byType.set(r.type, r);
      if (r.callee !== undefined) this.byCallee.set(r.callee, r);
    }
  }

  /** The place of the answer of a handler; undefined: its result is the answer. */
  of(fn: FunctionNode): MessagePart | undefined {
    const results = resultsOf(fn);
    const params = fn.parameters.filter((x) => x.name.getText() !== 'this');
    for (const [at, x] of params.entries()) {
      const row = this.p.library.typesOf(x).map((t) => this.byType.get(t)).find((r) => r);
      if (row) return { at, path: namesOf(row.part).map(field), place: 'body', isObject: true };
    }
    for (const e of results) {
      const row = this.ofResult(e);
      if (row) return { at: 0, path: namesOf(row.part).map(field), place: 'body', isObject: true, inResult: true };
    }
    return results.length ? undefined : NOT_SHOWN;
  }

  /** The handler has an object for its answer, and its result is an answer too:
   *  the number of the parameter, and the part with the data. */
  alsoResult(fn: FunctionNode): { readonly param: number; readonly part: string } | undefined {
    for (const [param, x] of fn.parameters.entries()) {
      const row = this.p.library.typesOf(x).map((t) => this.byType.get(t)).find((r) => r?.result);
      const [part] = row ? namesOf(row.part) : [];
      if (part !== undefined) return { param, part };
    }
    return undefined;
  }

  private ofResult(e0: ts.Expression): AnswerRow | undefined {
    const e = this.p.clients.shapes.origin(e0);
    if (ts.isConditionalExpression(e)) return this.ofResult(e.whenTrue) ?? this.ofResult(e.whenFalse);
    if (ts.isCallExpression(e) || ts.isNewExpression(e)) {
      const callee = this.p.library.callee(e);
      const row = callee && this.byCallee.get(callee.name);
      if (row) return row;
    }
    const type = this.p.checker.getAwaitedType(this.p.checker.getTypeAtLocation(awaited(e0)));
    for (const s of [type?.getSymbol(), type?.aliasSymbol]) {
      const row = s && !this.p.isOwn(s.declarations?.[0] ?? e) ? this.byType.get(this.p.types.nameOf(s)) : undefined;
      if (row) return row;
    }
    return undefined;
  }
}
