// What the rules of `panopticode scan` say to this program: how a library calls
// functions of the project, and what its objects are when its types are not
// installed.
import * as fs from 'node:fs';
import { UserError } from '../errors.js';

/** A library calls functions of the project. The row has `callee`, `decorator`
 *  or `type`. */
export interface EntryRow {
  /** The library function that gets the functions … */
  callee?: string;
  /** … in this argument and in those behind it (`Arg(2)`), or in this part of it
   *  (`Arg(1).<object#handler>`). The object of a method is argument 0. */
  handler?: string;
  /** Only when the first argument is this text: `server.on('request', …)`. */
  event?: string;
  /** The decorator on the method. */
  decorator?: string;
  /** The decorator on its class that has the first part of the address. */
  under?: string;
  /** The type that the code declares for the function. */
  type?: string;
  /** Only functions with this number of parameters. */
  parameters?: number;
  /** The type of each parameter: `express.Request`, or an empty text. */
  gives?: string[];
  /** The parameters that are data from outside. */
  request?: number[];
  /** `http`, `graphql`, … */
  kind?: string;
  /** `GET`, or the place that says it: `Arg(1).<object#method>`. */
  method?: string;
  /** The place of the path, or of another name that callers use. */
  address?: string;
  /** The places of the topics whose messages the function gets. */
  topic?: string | string[];
  /** Another method of the same object has these places: `consumer.subscribe({ topic })`. */
  subscribe?: string;
  /** It runs before the handlers of the same router, and of those below it. The
   *  address is the path below which it runs. */
  before?: boolean;
}

/** An object that the code reaches in the way `name` has this type:
 *  `pino()` is a `pino.BaseLogger`. */
interface IsRow {
  name: string;
  type: string;
}

/** A parameter with this decorator is data from outside, or has this type. */
export interface ParameterRow {
  decorator: string;
  request?: boolean;
  type?: string;
  /** Where the value is on the wire: `body`, `query`, `path`, `headers`, `args`, `value`.
   *  The text of the decorator is its name there: `@Param('id')`. */
  place?: string;
}

/** An object that a library hands to a function, with data from outside in these
 *  parts: `<object#body>`. An empty text is the whole object. */
export interface MessageRow {
  type: string;
  parts: string[];
  /** Where a part is on the wire: `{ body = "<object#body>" }`. */
  places?: Record<string, string | string[]>;
  /** The kind of the entry for a function that no other row describes. */
  kind?: string;
}

/** A library function that sends a request, that adds something to one, or that
 *  makes an object which sends requests. A place is `Arg(1).<object#body>`. */
export interface ClientRow {
  callee: string;
  /** The place of the address. The row says nothing about a call without it. */
  address?: string;
  /** The place of the address in front of it. In a row without `address` the
   *  call gives an object whose requests have this base. */
  base?: string;
  /** The place of the name of the host. */
  host?: string | string[];
  /** The method, or its place. A request without one is a GET. */
  method?: string;
  /** The call adds something to the request that another call started: the
   *  place of the object that this other call gave. */
  request?: string;
  body?: string | string[];
  query?: string | string[];
  headers?: string | string[];
  /** The place of the topic, for a call that sends messages. `{}` is each element of a list. */
  topic?: string;
  value?: string | string[];
  key?: string | string[];
  /** The place of the document of a GraphQL operation, for a call without an address. */
  document?: string;
  /** The place of the variables of the document. */
  variables?: string;
  /** The call only makes the function that sends: its place in the result. `variables` and
   *  `answer` are then places at the call of this function. */
  sends?: string;
  /** The place of the name of the data: `set('x-user', user)`. */
  name?: string;
  /** The place of the body in the answer: `Return(0).<object#data>`. */
  answer?: string;
}

/** How a handler answers. */
export interface AnswerRow {
  /** It has a parameter of this type, or its result has it … */
  type?: string;
  /** … or it gives what this library function gives. */
  callee?: string;
  /** The part with the data. */
  part: string;
  /** With `type` of a parameter: the result of the handler is an answer too. */
  result?: boolean;
}

/** A library call puts a path in front of the addresses of a router:
 *  `app.use('/orders', orders)`. */
export interface MountRow {
  callee: string;
  /** The router: `Arg(2)` is this argument and those behind it. `Arg(1).Parameter(0)`
   *  is the router that the function in the argument gets. `Return(0)` is what
   *  the call gives, `Arg(0)` is the object of the call itself. */
  router: string;
  /** The place of the path. */
  address?: string;
}

export interface Rows {
  entry: EntryRow[];
  is: IsRow[];
  parameter: ParameterRow[];
  message: MessageRow[];
  client: ClientRow[];
  answer: AnswerRow[];
  mount: MountRow[];
  /** the packages that have built-in rules */
  packages: ReadonlySet<string>;
  /** the functions that have rules of the user: `@acme/log.Logger.info`, `@acme/log.*` */
  functions: ReadonlySet<string>;
}

/** A key that has one text or several. */
export const listOf = (x: string | readonly string[] | undefined): readonly string[] => (x === undefined ? [] : typeof x === 'string' ? [x] : x);
export const NO_ROWS: Rows = { entry: [], is: [], parameter: [], message: [], client: [], answer: [], mount: [], packages: new Set(), functions: new Set() };

export function readRows(file: string): Rows {
  try {
    const rows = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Rows>;
    return { ...NO_ROWS, ...rows, packages: new Set(rows.packages ?? []), functions: new Set(rows.functions ?? []) };
  } catch (e) {
    throw new UserError(`${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
