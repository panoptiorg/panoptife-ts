// A Svelte component as TypeScript: one function that gets the props, runs the
// script, and shows its template again and again.
//
//   <script> let { name } = $props(); let text = $state(''); </script>
//   {#if name}<input bind:value={text} onkeydown={save} />{/if}
//
// becomes
//
//   export default function Card($$props) {
//     let { name } = $props(); let text = $state('');
//     do {
//       if (name) { const $$1 = $$tag("input", { value: text, onkeydown: save }); text = $$1.value; }
//     } while ($$props.$$again);
//   }
//
// The names with `$` in it have a meaning of their own in Svelte: see runes.ts.
import { parse, type AST } from 'svelte/compiler';
import { Rewrite } from './rewrite.js';

/** A piece of JavaScript in the file. */
interface Code {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

type Element = AST.ElementLike;
type Attribute = Element['attributes'][number];
type Child = AST.Fragment['nodes'][number];

const code = (n: unknown): Code => n as Code;

/** Functions of `svelte` that run their argument when the component is on the page. */
const LATER = new Set(['onMount', 'beforeUpdate', 'afterUpdate', 'onDestroy']);

export function componentText(source: string, name: string, end = ''): Rewrite {
  const ast = parse(withoutStyles(source), { modern: true });
  return new Component(source, ast, name).text(end);
}

/** The parser reads plain CSS, and a style can be SCSS or Less. */
function withoutStyles(source: string): string {
  return source.replace(/(<style\b[^>]*>)([^]*?)(<\/style\s*>)/gi, (_, open: string, css: string, close: string) => open + css.replace(/[^\n]/g, ' ') + close);
}

/** `user-card.svelte` has the component `UserCard`, `+page.svelte` has `Page`. */
export function componentName(file: string): string {
  const words = file.replace(/\.svelte$/, '').split(/[^A-Za-z0-9_$]+/).filter(Boolean);
  const name = words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join('');
  return /^[A-Za-z_$]/.test(name) ? name : `C${name}`;
}

class Component {
  private readonly out: Rewrite;
  private readonly name: string;
  /** the names of the script, not those inside of its functions */
  private readonly names = new Set<string>();
  /** functions that run while the component is on the page */
  private readonly before: string[] = [];
  private readonly after: string[] = [];
  private count = 0;

  constructor(
    private readonly source: string,
    private readonly ast: AST.Root,
    name: string,
  ) {
    this.out = new Rewrite(source);
    for (const st of [...this.statements(ast.module), ...this.statements(ast.instance)]) this.collect(st);
    this.name = this.names.has(name) ? `${name}$` : name;
  }

  text(end: string): Rewrite {
    const { out, ast } = this;
    const script = this.statements(ast.instance);
    const isOutside = (s: Code): boolean => /^(ImportDeclaration|TSInterfaceDeclaration|TSTypeAliasDeclaration)$/.test((code(s['declaration'] ?? s)).type);
    for (const s of script.filter(isOutside)) this.copy(s).add('\n', s.end);
    if (ast.module) out.copy(code(ast.module.content).start, code(ast.module.content).end).add('\n', 0);

    const isAsync = /\bawait\b/.test(this.source) ? 'async ' : '';
    const generics = this.constant(ast.instance?.attributes ?? [], 'generics');
    out.add(`export default ${isAsync}function ${this.name}${generics ? `<${generics}>` : ''}($$props: ${this.propsType(script)}) {\n`, 0);
    const given: string[] = [];
    for (const s of script) if (!isOutside(s)) this.statement(s, given);
    out.add('do {\n', this.source.length);
    for (const f of this.before) out.add(`${f}();\n`, 0);
    this.fragment(ast.fragment.nodes);
    for (const f of this.after) out.add(`${f}();\n`, 0);
    out.add(`} while ($$props.$$again);\nreturn { ${given.join(', ')} };\n}\n${end}`, 0);
    return out;
  }

  // ---- the script ----

  private statements(s: AST.Script | null): Code[] {
    return s ? ((s.content as unknown as { body: Code[] }).body ?? []) : [];
  }

  private collect(s: Code): void {
    const d = code(s['declaration'] ?? s);
    if (d.type === 'ImportDeclaration') for (const x of d['specifiers'] as Code[]) this.names.add(this.cut(x['local']));
    if (d.type === 'VariableDeclaration') for (const x of d['declarations'] as Code[]) for (const n of namesOf(code(x['id']))) this.names.add(n);
    if (/^(Function|Class|TSEnum)Declaration$/.test(d.type) && d['id']) this.names.add(String(code(d['id'])['name']));
  }

  private cut(n: unknown): string {
    return this.source.slice(code(n).start, code(n).end);
  }

  private copy(n: unknown): Rewrite {
    return this.out.copy(code(n).start, code(n).end);
  }

  /** The type of the props, where the script says it. */
  private propsType(script: Code[]): string {
    const old: string[] = [];
    for (const s of script) {
      const d = code(s['declaration'] ?? s);
      if (d.type !== 'VariableDeclaration') continue;
      for (const x of d['declarations'] as Code[]) {
        const id = code(x['id']);
        const type = id['typeAnnotation'] ? this.cut(id['typeAnnotation']).replace(/^\s*:/, '').trim() : undefined;
        const init = x['init'] ? code(x['init']) : undefined;
        if (init?.type === 'CallExpression' && this.cut(init['callee']) === '$props') {
          const given = init['typeArguments'] ?? init['typeParameters'];
          return type ?? (given ? this.cut(given).slice(1, -1) : 'any');
        }
        if (s.type === 'ExportNamedDeclaration' && d['kind'] !== 'const' && id.type === 'Identifier') old.push(`${String(id['name'])}?: ${type ?? 'any'}`);
      }
    }
    return old.length ? `{ ${old.join('; ')}; [name: string]: any }` : 'any';
  }

  private statement(s: Code, given: string[]): void {
    const { out } = this;
    if (s.type === 'ExportNamedDeclaration') this.exported(s, given);
    else if (s.type === 'LabeledStatement' && this.cut(s['label']) === '$') this.reactive(code(s['body']));
    else {
      const later = this.laterFunction(s);
      if (later) out.add(`const ${this.runs(this.after)} = `, s.start).copy(later.start, later.end).add(';', s.end);
      else this.copy(s);
    }
    out.add('\n', s.end);
  }

  private exported(s: Code, given: string[]): void {
    const { out } = this;
    const d = s['declaration'] ? code(s['declaration']) : undefined;
    if (!d) {
      for (const x of s['specifiers'] as Code[]) {
        const [name, as] = [this.cut(x['local']), this.cut(x['exported'])];
        if (this.isVariable(name)) out.add(`${name} = $$props.${as} ?? ${name};`, x.start);
        else given.push(as === name ? name : `${as}: ${name}`);
      }
      return;
    }
    if (d.type !== 'VariableDeclaration' || d['kind'] === 'const') {
      this.copy(d);
      if (d['id']) given.push(this.cut(d['id']));
      else for (const x of d['declarations'] as Code[]) given.push(...namesOf(code(x['id'])));
      return;
    }
    for (const x of d['declarations'] as Code[]) {
      const id = code(x['id']);
      if (id.type !== 'Identifier') continue;
      out.add('let { ', x.start).copy(id.start, id.start + String(id['name']).length);
      if (x['init']) out.add(' = ', x.start).copy(code(x['init']).start, code(x['init']).end);
      out.add(' } = $$props;', x.start);
    }
  }

  private isVariable(name: string): boolean {
    return this.statements(this.ast.instance).some((s) => s.type === 'VariableDeclaration' && s['kind'] !== 'const' && (s['declarations'] as Code[]).some((x) => namesOf(code(x['id'])).includes(name)));
  }

  /** `$: double = n * 2` has the value of the expression at each moment;
   *  `$: { … }` runs again after each change. */
  private reactive(body: Code): void {
    const { out } = this;
    const e = body.type === 'ExpressionStatement' ? code(body['expression']) : undefined;
    if (e?.type === 'AssignmentExpression' && e['operator'] === '=') {
      const to = code(e['left']);
      const names = namesOf(to);
      if (names.length > 0 && names.every((n) => !this.names.has(n))) {
        out.add('let ', body.start).copy(to.start, to.end).add(' = $derived(', body.start);
        this.copy(e['right']).add(');', body.end);
        return;
      }
    }
    out.add(`const ${this.runs(this.before)} = () => { `, body.start).copy(body.start, body.end).add(' };', body.end);
  }

  /** `$effect(() => …)`, `onMount(load)` */
  private laterFunction(s: Code): Code | undefined {
    const e = s.type === 'ExpressionStatement' ? code(s['expression']) : undefined;
    if (e?.type !== 'CallExpression') return undefined;
    const callee = this.cut(e['callee']);
    if (!/^\$effect(\.pre)?$/.test(callee) && !(LATER.has(callee) && this.names.has(callee))) return undefined;
    return (e['arguments'] as Code[])[0];
  }

  private runs(list: string[]): string {
    const name = this.newName();
    list.push(name);
    return name;
  }

  private newName(): string {
    return `$$${++this.count}`;
  }

  // ---- the template ----

  private fragment(nodes: readonly Child[] | undefined): void {
    for (const n of nodes ?? []) this.node(n);
  }

  /** A block of statements for a part of the template. */
  private block(f: AST.Fragment | null | undefined, first = ''): void {
    this.out.add(`{ ${first}\n`, code(f?.nodes[0] ?? { start: 0 }).start);
    this.fragment(f?.nodes);
    this.out.add('}\n', 0);
  }

  private node(n: Child): void {
    const { out } = this;
    switch (n.type) {
      case 'Text':
      case 'Comment':
      case 'DebugTag':
        return;
      case 'ExpressionTag':
        if (hasCall(code(n.expression))) this.run(n.expression);
        return;
      case 'HtmlTag':
        out.add('$$html(', n.start);
        this.copy(n.expression).add(');\n', n.end);
        return;
      case 'RenderTag':
        this.run(n.expression);
        return;
      case 'AttachTag':
        return;
      case 'ConstTag':
      case 'DeclarationTag':
        this.copy(n.declaration).add(';\n', n.end);
        return;
      case 'IfBlock':
        out.add('if (', n.start);
        this.copy(n.test).add(') ', n.start);
        this.block(n.consequent);
        if (n.alternate) {
          out.add('else ', n.start);
          this.block(n.alternate);
        }
        return;
      case 'EachBlock':
        out.add('for (const ', n.start);
        if (n.context) this.copy(n.context);
        else out.add('$$item', n.start);
        out.add(' of ', n.start);
        this.copy(n.expression).add(') ', n.start);
        if (n.key && hasCall(code(n.key))) this.block({ ...n.body, nodes: [{ type: 'ExpressionTag', expression: n.key } as AST.ExpressionTag, ...n.body.nodes] }, index(n));
        else this.block(n.body, index(n));
        if (n.fallback) {
          out.add('if ($$props.$$again) ', n.start);
          this.block(n.fallback);
        }
        return;
      case 'AwaitBlock':
        return this.awaited(n);
      case 'KeyBlock':
        if (hasCall(code(n.expression))) this.run(n.expression);
        return this.block(n.fragment);
      case 'SnippetBlock':
        out.add('function ', n.start);
        this.copy(n.expression);
        this.function(n);
        return;
      default:
        return this.element(n);
    }
  }

  private run(e: unknown): void {
    this.out.add('(', code(e).start);
    this.copy(e).add(');\n', code(e).end);
  }

  private awaited(n: AST.AwaitBlock): void {
    const { out } = this;
    if (n.pending) this.block(n.pending);
    if (n.catch) out.add('try ', n.start);
    out.add('{ ', n.start);
    if (n.value) {
      out.add('const ', n.start);
      this.copy(n.value).add(' = ', n.start);
    }
    out.add('await (', n.start);
    this.copy(n.expression).add(');\n', n.start);
    this.fragment(n.then?.nodes);
    out.add('}\n', n.end);
    if (!n.catch) return;
    out.add('catch (', n.start);
    if (n.error) this.copy(n.error);
    else out.add('$$error', n.start);
    out.add(') ', n.start);
    this.block(n.catch);
  }

  /** The parameters and the body of a snippet. */
  private function(n: AST.SnippetBlock): void {
    this.out.add('(', n.start);
    n.parameters.forEach((p, i) => {
      if (i) this.out.add(', ', n.start);
      this.copy(p);
    });
    this.out.add(') ', n.start);
    this.block(n.body);
  }

  // ---- elements and components ----

  private element(n: Element): void {
    const { out } = this;
    switch (n.type) {
      case 'SvelteOptions':
        return;
      case 'SvelteHead':
      case 'SvelteFragment':
      case 'TitleElement':
      case 'SvelteBoundary':
        return this.block(n.fragment);
      case 'SlotElement':
        return this.slot(n);
      case 'Component':
        return this.component(n, () => out.copy(n.start + 1, n.start + 1 + n.name.length));
      case 'SvelteComponent':
        return this.component(n, () => this.copy(n.expression));
      case 'SvelteSelf':
        return this.component(n, () => out.add(this.name, n.start));
      default:
    }
    const attributes = n.attributes.filter((a) => a.type !== 'Attribute' || !isText(a));
    if (attributes.length > 0) {
      const name = this.newName();
      out.add(`const ${name} = $$tag(`, n.start);
      if (n.type === 'SvelteElement') this.copy(n.tag);
      else out.add(JSON.stringify(n.name.replace(/^svelte:/, '')), n.start);
      out.add(', ', n.start);
      this.props(n, n.attributes);
      out.add(');\n', n.start);
      this.back(n, name, name);
    }
    this.block(n.fragment);
  }

  private component(n: Element, tag: () => void): void {
    const { out } = this;
    const isBound = n.attributes.some((a) => a.type === 'BindDirective' && a.name !== 'this');
    const instance = n.attributes.some((a) => a.type === 'BindDirective' && a.name === 'this') ? this.newName() : '';
    const props = isBound ? this.newName() : '';
    if (props) {
      out.add(`const ${props}: $$Props<typeof `, n.start);
      tag();
      out.add('> = ', n.start);
      this.props(n, n.attributes);
      out.add(';\n', n.start);
    }
    out.add(`${instance ? `const ${instance} = ` : ''}$$component(`, n.start);
    tag();
    out.add(', ', n.start);
    if (props) out.add(props, n.start);
    else this.props(n, n.attributes);
    out.add(');\n', n.start);
    this.back(n, props, instance);
  }

  /** The object with the props of an element. */
  private props(n: Element, attributes: readonly Attribute[]): void {
    const { out } = this;
    const used = new Map<string, number>();
    const key = (name: string, at: number): void => {
      const times = (used.get(name) ?? 0) + 1;
      used.set(name, times);
      out.add(`${JSON.stringify(times > 1 ? `${name} ${times}` : name)}: `, at);
    };
    out.add('{ ', n.start);
    for (const a of attributes) {
      switch (a.type) {
        case 'SpreadAttribute':
          out.add('...', a.start);
          this.copy(a.expression).add(', ', a.end);
          break;
        case 'Attribute':
          if (a.name === 'slot' && isText(a)) break;
          key(a.name, a.start);
          this.value(a.value, a);
          out.add(', ', a.end);
          break;
        case 'BindDirective':
          if (a.name === 'this') break;
          key(a.name, a.start);
          this.bound(a);
          out.add(', ', a.end);
          break;
        case 'OnDirective':
          key(`on:${a.name}`, a.start);
          if (a.expression) this.copy(a.expression);
          else out.add(`$$props[${JSON.stringify(`on:${a.name}`)}]`, a.start);
          out.add(', ', a.end);
          break;
        case 'StyleDirective':
          key(`style:${a.name}`, a.start);
          this.value(a.value, a);
          out.add(', ', a.end);
          break;
        default:
      }
    }
    if (n.type === 'Component' || n.type === 'SvelteComponent' || n.type === 'SvelteSelf') this.content(n);
    out.add('}', n.start);
  }

  private value(v: AST.Attribute['value'], a: { name: string; start: number }): void {
    const { out } = this;
    const parts = v === true ? [] : Array.isArray(v) ? v : [v];
    if (v === true) out.add('true', a.start);
    else if (parts.length === 1 && parts[0]!.type === 'ExpressionTag') {
      out.add('(', parts[0]!.start);
      this.copy(parts[0]!.expression).add(')', parts[0]!.end);
    } else {
      out.add('`', a.start);
      for (const p of parts) {
        if (p.type === 'Text') out.add(p.data.replace(/[\\`$]/g, '\\$&'), p.start);
        else {
          out.add('${', p.start);
          this.copy(p.expression).add('}', p.end);
        }
      }
      out.add('`', a.start);
    }
  }

  private bound(a: AST.BindDirective): void {
    const e = code(a.expression);
    if (e.type !== 'SequenceExpression') {
      this.copy(e);
      return;
    }
    this.out.add('(', a.start);
    this.copy((e['expressions'] as Code[])[0]).add(')()', a.start);
  }

  /** What an element gives back: `bind:value={name}`, `use:action`. */
  private back(n: Element, props: string, instance: string): void {
    const { out } = this;
    for (const a of n.attributes) {
      if (a.type === 'BindDirective') {
        const from = a.name === 'this' ? instance : `${isNumber(n, a.name) ? '+' : ''}${props}[${JSON.stringify(a.name)}]`;
        const e = code(a.expression);
        if (e.type === 'SequenceExpression') {
          out.add('(', a.start);
          this.copy((e['expressions'] as Code[])[1]).add(`)(${from});\n`, a.end);
        } else this.copy(e).add(` = ${from};\n`, a.end);
      } else if (a.type === 'UseDirective' || a.type === 'TransitionDirective' || a.type === 'AnimateDirective') {
        out.add(`${a.name}(${instance || 'undefined'}`, a.start);
        if (a.expression) {
          out.add(', ', a.start);
          this.copy(a.expression);
        }
        out.add(');\n', a.end);
      } else if (a.type === 'AttachTag') {
        out.add('(', a.start);
        this.copy(a.expression).add(`)(${instance});\n`, a.end);
      } else if (a.type === 'ClassDirective' && hasCall(code(a.expression))) this.run(a.expression);
    }
  }

  /** What stands between the tags of a component: a function for each part. */
  private content(n: Element): void {
    const { out } = this;
    const rest: Child[] = [];
    for (const c of n.fragment.nodes) {
      const slot = 'attributes' in c ? this.constant(c.attributes, 'slot') : undefined;
      if (c.type === 'SnippetBlock') {
        out.add(`${JSON.stringify(this.cut(c.expression))}: function `, c.start);
        this.copy(c.expression);
        this.function(c);
        out.add(', ', c.end);
      } else if (slot !== undefined && 'attributes' in c) {
        out.add(`${JSON.stringify(slot)}: `, c.start);
        this.slotFunction(c.attributes, [c]);
      } else if (c.type !== 'Comment' && (c.type !== 'Text' || c.data.trim())) rest.push(c);
    }
    if (rest.length === 0) return;
    out.add('children: ', n.start);
    this.slotFunction(n.attributes, rest);
  }

  private slotFunction(attributes: readonly Attribute[], nodes: readonly Child[]): void {
    const { out } = this;
    const lets = attributes.filter((a) => a.type === 'LetDirective');
    const at = code(nodes[0]).start;
    out.add(`${/\{#await\b/.test(this.source) ? 'async ' : ''}(`, at);
    if (lets.length) {
      out.add('{ ', at);
      for (const a of lets) {
        out.add(a.expression ? `${a.name}: ` : a.name, a.start);
        if (a.expression) this.copy(a.expression);
        out.add(', ', a.end);
      }
      out.add('}: any', at);
    }
    out.add(') => {\n', at);
    this.fragment(nodes);
    out.add('}, ', at);
  }

  private slot(n: AST.SlotElement): void {
    const { out } = this;
    const name = JSON.stringify(this.constant(n.attributes, 'name') ?? 'children');
    out.add(`if ($$props[${name}]) $$props[${name}](`, n.start);
    this.props(n, n.attributes.filter((a) => a.type !== 'Attribute' || a.name !== 'name'));
    out.add(');\nelse ', n.start);
    this.block(n.fragment);
  }

  /** The text of an attribute that is only a text. */
  private constant(attributes: readonly Attribute[], name: string): string | undefined {
    const a = attributes.find((x) => x.type === 'Attribute' && x.name === name);
    if (a?.type !== 'Attribute' || !isText(a)) return undefined;
    return a.value === true ? '' : (a.value as AST.Text[]).map((t) => t.data).join('');
  }
}

const isText = (a: AST.Attribute): boolean => a.value === true || (Array.isArray(a.value) && a.value.every((v) => v.type === 'Text'));

/** `<input type="number" bind:value={n}>` gives a number. */
function isNumber(n: Element, name: string): boolean {
  const type = n.attributes.find((a) => a.type === 'Attribute' && a.name === 'type');
  const v = type?.type === 'Attribute' && Array.isArray(type.value) ? type.value[0] : undefined;
  return n.type === 'RegularElement' && name === 'value' && v?.type === 'Text' && /^(number|range)$/.test(v.data);
}

const index = (n: AST.EachBlock): string => (n.index ? `const ${n.index} = 0 as number;` : '');

/** The names that a pattern makes. */
function namesOf(n: Code): string[] {
  switch (n.type) {
    case 'Identifier':
      return [String(n['name'])];
    case 'ObjectPattern':
      return (n['properties'] as Code[]).flatMap((p) => namesOf(code(p.type === 'RestElement' ? p['argument'] : p['value'])));
    case 'ArrayPattern':
      return (n['elements'] as Array<Code | null>).flatMap((e) => (e ? namesOf(e) : []));
    case 'AssignmentPattern':
      return namesOf(code(n['left']));
    case 'RestElement':
      return namesOf(code(n['argument']));
    default:
      return [];
  }
}

/** Does the expression do more than read names? */
function hasCall(n: Code): boolean {
  if (/^(CallExpression|NewExpression|AssignmentExpression|UpdateExpression|AwaitExpression|TaggedTemplateExpression|ImportExpression)$/.test(n.type)) return true;
  if (/Function/.test(n.type)) return false;
  for (const [k, v] of Object.entries(n)) {
    if (k === 'loc' || !v || typeof v !== 'object') continue;
    for (const x of Array.isArray(v) ? v : [v]) if (x && typeof (x as Code).type === 'string' && hasCall(x as Code)) return true;
  }
  return false;
}
