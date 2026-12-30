// The documents of GraphQL: which fields a program asks for, and which variable
// is which argument: `query($id: ID!) { user(id: $id) { name } }`.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Kind, parse, type DocumentNode, type FragmentDefinitionNode, type OperationDefinitionNode, type SelectionSetNode, type ValueNode } from 'graphql';
import ts from 'typescript';
import type { Sdl } from '../sdl.js';
import { bare, propertyName, type Project } from './project.js';
import type { Shapes } from './shapes.js';

/** A field of the operation itself: another service has a function for it. */
export interface OperationField {
  /** `graphql:Query.user`, or `graphql:StaffMutations.invite` for a field of a nested type */
  readonly contract: string;
  /** the place of the field in the answer: `user`, or `staff.invite`, with the alias of each step */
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

/** What the document of an operation says. */
export interface Asked {
  readonly fields: readonly OperationField[];
  /** the functions of other services that the operation runs: each root field, and each nested
   *  field that has arguments or gives an object. A plain value of an object is no function. */
  readonly contracts: readonly string[];
}

const NOTHING: Asked = { fields: [], contracts: [] };

export class Operations {
  private readonly known = new Map<string, Asked>();

  constructor(
    private readonly p: Project,
    private readonly shapes: Shapes,
    private readonly sdl: Sdl,
  ) {}

  /** What the document asks for. Empty: the expression gives no known document. */
  of(e: ts.Expression): Asked {
    const text = this.text(e, 0);
    if (text === undefined || (!text.startsWith('{"') && !OPERATION.test(text))) return NOTHING;
    let asked = this.known.get(text);
    if (!asked) this.known.set(text, (asked = askedOf(text, this.sdl)));
    return asked;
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
    // `!browser && gql`…``, `browser ? gql`…` : undefined`: the document is there or there is none
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return this.text(e.right, depth + 1);
    if (ts.isConditionalExpression(e)) {
      const yes = this.text(e.whenTrue, depth + 1);
      return yes === undefined ? this.text(e.whenFalse, depth + 1) : yes;
    }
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

function askedOf(text: string, sdl: Sdl): Asked {
  let doc: DocumentNode;
  try {
    doc = text.startsWith('{"') ? (JSON.parse(text) as DocumentNode) : parse(text, { noLocation: true });
  } catch {
    return NOTHING;
  }
  const fragments = new Map(doc.definitions.filter((d): d is FragmentDefinitionNode => d.kind === Kind.FRAGMENT_DEFINITION).map((d) => [d.name.value, d]));
  const operation = doc.definitions.find((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION);
  const out: OperationField[] = [];
  const contracts = new Set<string>();
  // `known`: the schema says the type of the parent, so a nested field can name
  // the function of the other service. Without it only the root fields count:
  // never guess the name of a type.
  const read = (all: SelectionSetNode, parent: string, known: boolean, depth: number, atRoot: boolean, path: readonly string[]): void => {
    for (const s of depth > DEPTH ? [] : all.selections) {
      if (s.kind === Kind.INLINE_FRAGMENT) {
        read(s.selectionSet, s.typeCondition?.name.value ?? parent, known, depth + 1, atRoot, path);
      } else if (s.kind === Kind.FRAGMENT_SPREAD) {
        const f = fragments.get(s.name.value);
        if (f) read(f.selectionSet, f.typeCondition.name.value, known && sdl.types.has(f.typeCondition.name.value), depth + 1, atRoot, path);
      } else if (!s.name.value.startsWith('__')) {
        const key = (s.alias ?? s.name).value;
        const args = (s.arguments ?? []).flatMap((a) => argsOf(a.value, [a.name.value]));
        const contract = `graphql:${atRoot ? ROOT[operation!.operation] : parent}.${s.name.value}`;
        if (atRoot) out.push({ contract, name: key, args });
        else if (known && args.length) out.push({ contract, name: [...path, key].join('.'), args });
        if (atRoot || (known && (s.selectionSet || s.arguments?.length))) contracts.add(contract);
        const child = s.selectionSet && sdl.field(parent, s.name.value)?.type;
        if (s.selectionSet && child) read(s.selectionSet, child, known, depth + 1, false, [...path, key]);
      }
    }
  };
  if (operation) read(operation.selectionSet, sdl.rootType(operation.operation), !sdl.empty, 0, true, []);
  return { fields: out, contracts: [...contracts] };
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
