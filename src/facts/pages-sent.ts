// What an answer of a server is: a page or something else. `res.end(text)` is a
// risk only when a browser reads the text as HTML, and the header
// `content-type` decides it. The code sets it in the same call, in the calls
// before it in the chain, or in the lines above.
import ts from 'typescript';
import { bare, codeAround, propertyName, type Project } from './project.js';

/** Functions of servers that send a text. */
const SENDS = /(^|\.)(send|end|write|body|newResponse|Response|NextResponse)$/;
const HEADER = /^content-type$/i;

/** The rules for `answer.html` count for an answer that is a page. Those for
 *  `<function>.untyped` count when nothing says what the answer is. */
export function answerName(name: string, call: ts.Node, p: Project): string {
  if (!SENDS.test(name) || (!ts.isCallExpression(call) && !ts.isNewExpression(call))) return '';
  const [text, ...others] = call.arguments ?? [];
  if (!text) return '';
  const full = nameOf(name, call, p);
  if (!isAnswer(full, p)) return full === name ? '' : full;
  const type = (ts.isNewExpression(call) ? typeInOptions(others, p) : (typeInOptions(others, p) ?? typeBefore(call, call.expression, p))) ?? (isJson(text, p) ? 'json' : undefined);
  if (type === undefined) return `${full}.untyped`;
  return /html/i.test(type) ? 'answer.html' : '';
}

/** `ctx.body = text` */
export function bodyName(target: ts.Expression, value: ts.Expression, owner: string, p: Project): string {
  const type = typeBefore(target, target, p) ?? (isJson(value, p) ? 'json' : undefined);
  if (type === undefined) return `${owner}.body.untyped`;
  return /html/i.test(type) ? 'answer.html' : '';
}

/** Is it a method of an object with which a handler answers, or an answer itself? */
function isAnswer(name: string, p: Project): boolean {
  return /(^|\.)(Next)?Response$/.test(name) || p.entries.isGiven(name.slice(0, name.lastIndexOf('.')));
}

/** Many objects are a stream. The type of the object says more, or the library
 *  function that made it: `file.createWriteStream().end`. */
function nameOf(name: string, call: ts.CallExpression | ts.NewExpression, p: Project): string {
  const f = bare(call.expression);
  if (!name.startsWith('stream.') || !ts.isPropertyAccessExpression(f)) return name;
  const type = p.types.at(f.expression).name;
  if (type && !type.startsWith('stream.')) return `${type}.${f.name.text}`;
  const made = madeBy(f.expression, p);
  const by = made && p.library.callee(made);
  return by ? `${by.name}().${f.name.text}` : name;
}

/** The call that gives the object, also through a constant. */
function madeBy(e0: ts.Expression, p: Project): ts.CallExpression | undefined {
  const e = bare(e0);
  if (ts.isCallExpression(e)) return e;
  const d = ts.isIdentifier(e) ? p.symbolAt(e)?.valueDeclaration : undefined;
  const from = d && ts.isVariableDeclaration(d) && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const ? d.initializer : undefined;
  return from && ts.isCallExpression(bare(from)) ? (bare(from) as ts.CallExpression) : undefined;
}

/** `{ headers: { 'content-type': 'text/html' } }` */
function typeInOptions(args: readonly ts.Expression[], p: Project): string | undefined {
  for (const a of args) {
    const o = p.entries.literal(a);
    if (!o || !ts.isObjectLiteralExpression(o)) continue;
    for (const m of o.properties) {
      const value = ts.isPropertyAssignment(m) ? m.initializer : ts.isShorthandPropertyAssignment(m) ? m.name : undefined;
      if (!value) continue;
      const name = propertyName(m.name!) ?? '';
      const found = HEADER.test(name) ? textOf(value, p) : name === 'headers' ? typeInOptions([value], p) : undefined;
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** What the code above says about the object of the call; the last one counts. */
function typeBefore(call: ts.Node, object: ts.Expression, p: Project): string | undefined {
  const root = rootOf(object);
  const s = root && p.symbolAt(root);
  if (!s) return undefined;
  let found: string | undefined;
  const visit = (n: ts.Node): void => {
    ts.forEachChild(n, visit);
    if (n.end > call.end || n === call) return;
    const set = ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken ? n : undefined;
    const from = set ? set.left : ts.isCallExpression(n) ? n.expression : undefined;
    const on = from && rootOf(from);
    if (!on || p.symbolAt(on) !== s) return;
    found = (set ? typeSetIn(set.left, set.right, p) : typeInCall(n as ts.CallExpression, p)) ?? found;
  };
  visit(codeAround(call));
  return found;
}

/** `res.type('html')`, `res.setHeader('Content-Type', …)`, `res.writeHead(200, { … })` */
function typeInCall(call: ts.CallExpression, p: Project): string | undefined {
  const f = bare(call.expression);
  const [a, b] = call.arguments;
  if (!a || !ts.isPropertyAccessExpression(f)) return undefined;
  if (/^(type|contentType)$/.test(f.name.text)) return textOf(a, p);
  if (b && HEADER.test(p.texts.of(a) ?? '')) return textOf(b, p);
  return /^(set|header|headers|writeHead)$/.test(f.name.text) ? typeInOptions(call.arguments, p) : undefined;
}

/** `ctx.type = 'html'` */
function typeSetIn(left: ts.Expression, right: ts.Expression, p: Project): string | undefined {
  return ts.isPropertyAccessExpression(left) && left.name.text === 'type' ? textOf(right, p) : undefined;
}

/** A type that the code calculates is not known: no page. */
const textOf = (e: ts.Expression, p: Project): string => p.texts.of(e) ?? '?';

function isJson(e0: ts.Expression, p: Project): boolean {
  const e = bare(e0);
  if (ts.isCallExpression(e)) return e.expression.getText() === 'JSON.stringify';
  const d = ts.isIdentifier(e) ? p.symbolAt(e)?.valueDeclaration : undefined;
  return !!d && ts.isVariableDeclaration(d) && !!d.initializer && !ts.isIdentifier(d.initializer) && isJson(d.initializer, p);
}

/** `res` of `res.status(200).type('html')` */
function rootOf(e0: ts.Expression): ts.Identifier | undefined {
  const e = bare(e0);
  if (ts.isIdentifier(e)) return e;
  return ts.isPropertyAccessExpression(e) || ts.isCallExpression(e) ? rootOf(e.expression) : undefined;
}
