// Fields that lead back to the type that has them: `node.parent`,
// `block.next`, `comment.replies[]`. Objects that hold each other have paths
// without an end, and the engine ends such a path early. The types of the
// libraries count too: the elements of a page, the nodes of a syntax tree.

import ts from 'typescript';
import type { Project } from './project.js';

/** One type, and the types of the objects that its fields hold. */
interface Shape {
  readonly fields: Map<string, Set<ts.Symbol>>;
  /** Types above and below it: a value of the type can be an object of these. */
  readonly same: Set<ts.Symbol>;
}

const OBJECT = ts.SymbolFlags.Class | ts.SymbolFlags.Interface | ts.SymbolFlags.TypeLiteral;

export function loopingFields(p: Project): Set<string> {
  const { checker } = p;
  const shapes = new Map<ts.Symbol, Shape>();
  const work: ts.Symbol[] = [];
  const shapeOf = (s: ts.Symbol): Shape => {
    let shape = shapes.get(s);
    if (!shape) {
      shapes.set(s, (shape = { fields: new Map(), same: new Set() }));
      work.push(s);
    }
    return shape;
  };

  /** The types of the objects that a value can hold: also in a list, a map, a promise. */
  const inside = (type: ts.Type, to: Set<ts.Symbol>, seen: Set<ts.Type>): void => {
    if (seen.has(type)) return;
    seen.add(type);
    if (type.isUnionOrIntersection()) {
      for (const t of type.types) inside(t, to, seen);
      return;
    }
    if (type.symbol && type.symbol.flags & OBJECT) to.add(type.symbol);
    const value = checker.getIndexTypeOfType(type, ts.IndexKind.String);
    if (value) inside(value, to, seen);
    if (type.flags & ts.TypeFlags.Object && (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) {
      for (const t of checker.getTypeArguments(type as ts.TypeReference)) inside(t, to, seen);
    }
  };

  const field = (fields: Shape['fields'], name: ts.Node, at: ts.Node): void => {
    if (!ts.isIdentifier(name) && !ts.isStringLiteral(name) && !ts.isPrivateIdentifier(name)) return;
    let to = fields.get(name.text);
    if (!to) fields.set(name.text, (to = new Set()));
    inside(checker.getTypeAtLocation(at), to, new Set());
    for (const t of to) shapeOf(t);
  };

  const read = (owner: ts.Symbol, d: ts.Declaration): void => {
    if (!ts.isClassLike(d) && !ts.isInterfaceDeclaration(d) && !ts.isTypeLiteralNode(d)) return;
    const { fields, same } = shapeOf(owner);
    for (const m of d.members) {
      if (ts.isPropertyDeclaration(m) || ts.isPropertySignature(m) || ts.isGetAccessor(m)) field(fields, m.name, m);
      if (!ts.isConstructorDeclaration(m)) continue;
      for (const x of m.parameters) if (ts.isParameterPropertyDeclaration(x, m)) field(fields, x.name, x);
    }
    if (ts.isTypeLiteralNode(d)) return;
    for (const t of (d.heritageClauses ?? []).flatMap((h) => [...h.types])) {
      const base = checker.getTypeAtLocation(t).symbol;
      if (!base || !(base.flags & OBJECT)) continue;
      same.add(base);
      shapeOf(base).same.add(owner);
    }
  };

  // the types of the project, and the types whose fields it uses
  const visit = (n: ts.Node): void => {
    if (ts.isClassLike(n) || ts.isInterfaceDeclaration(n) || ts.isTypeLiteralNode(n)) {
      const owner = checker.getTypeAtLocation(n).symbol;
      if (owner) shapeOf(owner);
    } else if (ts.isPropertyAccessExpression(n)) {
      const owner = checker.getTypeAtLocation(n.expression);
      for (const t of owner.isUnionOrIntersection() ? owner.types : [owner]) if (t.symbol && t.symbol.flags & OBJECT) shapeOf(t.symbol);
    }
    ts.forEachChild(n, visit);
  };
  for (const f of p.files) visit(f);
  for (let s = work.pop(); s; s = work.pop()) for (const d of s.declarations ?? []) read(s, d);

  const group = groups(shapes);
  const out = new Set<string>();
  for (const [s, { fields }] of shapes) {
    for (const [name, to] of fields) if ([...to].some((t) => group.get(t) === group.get(s))) out.add(name);
  }
  // `query` in `req.query.trace` is the start of each path into a request. It does
  // not lead back, also when another type has a field with this name that does.
  for (const all of p.entries.taken.values()) for (const t of all) for (const x of t.part) if (x.is === 'field') out.delete(x.name);
  return out;
}

/** The types that lead to each other have one number. (Tarjan, without recursion.) */
function groups(shapes: Map<ts.Symbol, Shape>): Map<ts.Symbol, number> {
  const next = (s: ts.Symbol): ts.Symbol[] => {
    const shape = shapes.get(s);
    return shape ? [...shape.same, ...[...shape.fields.values()].flatMap((t) => [...t])] : [];
  };
  const index = new Map<ts.Symbol, number>();
  const low = new Map<ts.Symbol, number>();
  const out = new Map<ts.Symbol, number>();
  const open: ts.Symbol[] = [];
  for (const start of shapes.keys()) {
    if (index.has(start)) continue;
    const work: Array<{ s: ts.Symbol; to: ts.Symbol[]; at: number }> = [];
    const enter = (s: ts.Symbol): void => {
      index.set(s, index.size);
      low.set(s, index.get(s)!);
      open.push(s);
      work.push({ s, to: next(s), at: 0 });
    };
    enter(start);
    while (work.length > 0) {
      const top = work.at(-1)!;
      const t = top.to[top.at++];
      if (t !== undefined) {
        if (!index.has(t)) enter(t);
        else if (!out.has(t)) low.set(top.s, Math.min(low.get(top.s)!, index.get(t)!));
        continue;
      }
      work.pop();
      const below = work.at(-1);
      if (below) low.set(below.s, Math.min(low.get(below.s)!, low.get(top.s)!));
      if (low.get(top.s) !== index.get(top.s)) continue;
      for (let s = open.pop()!; ; s = open.pop()!) {
        out.set(s, index.get(top.s)!);
        if (s === top.s) break;
      }
    }
  }
  return out;
}
