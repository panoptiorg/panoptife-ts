// The documents of GraphQL: which fields a program asks for, and which variable
// is which argument: `query($id: ID!) { user(id: $id) { name } }`.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Kind, parse, type DocumentNode, type FragmentDefinitionNode, type OperationDefinitionNode, type SelectionSetNode, type ValueNode } from 'graphql';
import ts from 'typescript';
import { bare, propertyName, type Project } from './project.js';
import type { Shapes } from './shapes.js';

/** A field of the operation itself: another service has a function for it. */
export interface OperationField {
  /** `graphql:Query.user` */
  readonly contract: string;
  /** the name of the field in the answer */
  readonly name: string;
  readonly args: readonly OperationArg[];
}

/** The variable is this argument, or the part of it with these names. */
export interface OperationArg {
  readonly names: readonly string[];
  readonly variable: string;
}

const ROOT = { query: 'Query', mutation: 'Mutation', subscription: 'Subscription' } as const;
const DEPTH = 8;
/** The start of an operation, behind comments and fragments. */
const OPERATION = /(^|[\s}])(query|mutation|subscription)\b|^\s*(#[^\n]*\n\s*)*\{/;

export class Operations {
  private readonly known = new Map<string, readonly OperationField[]>();

  constructor(
    private readonly p: Project,
    private readonly shapes: Shapes,
  ) {}

  /** The fields that the document asks for. Empty: the expression gives no known document. */
  of(e: ts.Expression): readonly OperationField[] {
    const text = this.text(e, 0);
    if (text === undefined || (!text.startsWith('{"') && !OPERATION.test(text))) return [];
    let fields = this.known.get(text);
    if (!fields) this.known.set(text, (fields = fieldsOf(text)));
    return fields;
  }

  private text(e0: ts.Expression, depth: number): string | undefined {
    if (depth > DEPTH) return undefined;
    const file = this.file(e0);
    if (file !== undefined) return file;
    const e = this.shapes.origin(e0);
    if (e !== bare(e0)) return this.text(e, depth + 1);
    if (ts.isStringLiteralLike(e)) return e.text;
    if (ts.isTaggedTemplateExpression(e)) return this.template(e.template, depth);
    if (ts.isTemplateExpression(e)) return this.template(e, depth);
    // graphql(`query …`), gql('query …'), new TypedDocumentString(`query …`)
    if ((ts.isCallExpression(e) || ts.isNewExpression(e)) && e.arguments?.[0]) return this.text(e.arguments[0], depth + 1);
    // a generator writes the document as an object
    const object = ts.isObjectLiteralExpression(e) ? plain(e) : undefined;
    return object && (object as { kind?: unknown }).kind === 'Document' ? JSON.stringify(object) : undefined;
  }

  /** The parts of a template are fragments, or names. */
  private template(e: ts.TemplateLiteral, depth: number): string {
    if (ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
    return e.head.text + e.templateSpans.map((s) => (this.text(s.expression, depth + 1) ?? '') + s.literal.text).join('');
  }

  /** `import GET_USER from './user.graphql'` */
  private file(e0: ts.Expression): string | undefined {
    const e = bare(e0);
    const d = ts.isIdentifier(e) ? this.p.checker.getSymbolAtLocation(e)?.declarations?.[0] : undefined;
    const from = d && (ts.findAncestor(d, ts.isImportDeclaration) as ts.ImportDeclaration | undefined)?.moduleSpecifier;
    if (!from || !ts.isStringLiteral(from) || !/^\..*\.(graphql|gql)$/.test(from.text)) return undefined;
    try {
      return fs.readFileSync(path.join(this.p.folder, path.dirname(this.p.pathOf(from.getSourceFile()) ?? ''), from.text), 'utf8');
    } catch {
      return undefined;
    }
  }
}

function fieldsOf(text: string): OperationField[] {
  let doc: DocumentNode;
  try {
    doc = text.startsWith('{"') ? (JSON.parse(text) as DocumentNode) : parse(text, { noLocation: true });
  } catch {
    return [];
  }
  const fragments = new Map(doc.definitions.filter((d): d is FragmentDefinitionNode => d.kind === Kind.FRAGMENT_DEFINITION).map((d) => [d.name.value, d]));
  const operation = doc.definitions.find((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION);
  const out: OperationField[] = [];
  const read = (all: SelectionSetNode, depth: number): void => {
    for (const s of depth > DEPTH ? [] : all.selections) {
      if (s.kind === Kind.INLINE_FRAGMENT) read(s.selectionSet, depth + 1);
      else if (s.kind === Kind.FRAGMENT_SPREAD) {
        const f = fragments.get(s.name.value);
        if (f) read(f.selectionSet, depth + 1);
      } else if (!s.name.value.startsWith('__')) {
        out.push({
          contract: `graphql:${ROOT[operation!.operation]}.${s.name.value}`,
          name: (s.alias ?? s.name).value,
          args: (s.arguments ?? []).flatMap((a) => argsOf(a.value, [a.name.value])),
        });
      }
    }
  };
  if (operation) read(operation.selectionSet, 0);
  return out;
}

/** `{ title: $title, shelf: 1 }` has the variable `title` under the name `title`. */
function argsOf(v: ValueNode, names: readonly string[]): OperationArg[] {
  if (v.kind === Kind.VARIABLE) return [{ names, variable: v.name.value }];
  if (v.kind === Kind.OBJECT) return v.fields.flatMap((f) => argsOf(f.value, [...names, f.name.value]));
  return v.kind === Kind.LIST ? v.values.flatMap((x) => argsOf(x, names)) : [];
}

/** The value of an expression that has only constants. */
function plain(e0: ts.Expression): unknown {
  const e = bare(e0);
  if (ts.isStringLiteralLike(e)) return e.text;
  if (ts.isNumericLiteral(e)) return Number(e.text);
  if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) return e.kind === ts.SyntaxKind.TrueKeyword;
  if (ts.isArrayLiteralExpression(e)) return e.elements.map(plain);
  if (!ts.isObjectLiteralExpression(e)) return undefined;
  return Object.fromEntries(e.properties.flatMap((m) => (ts.isPropertyAssignment(m) ? [[propertyName(m.name) ?? '', plain(m.initializer)]] : [])));
}
