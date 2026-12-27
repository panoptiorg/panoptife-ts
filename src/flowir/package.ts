// One file of facts: the shared tables (types, fields, constants, strings,
// callees) and the functions. The wire form is a plain object with the names of
// protobufjs (camelCase). `pb.ts` encodes it.
import { BodyState, FLOWIR_SCHEMA_VERSION, FactKind, type FlowIrCodec } from './pb.js';

export interface ContentObj {
  field?: number;
  mapValue?: boolean;
  mapValueAt?: number;
  mapKey?: boolean;
  deref?: boolean;
  unknown?: boolean;
  capture?: number;
}

export interface NodeObj {
  kind: number;
  index?: number;
  site?: number;
  typeClass?: number;
  type?: number;
  line?: number;
  col?: number;
  constText?: number;
  func?: string;
  symbol?: string;
}

export interface StepObj {
  from: number;
  to: number;
  op: number;
  content?: ContentObj;
  how?: number;
  clear?: ContentObj;
  /** LOAD/STORE with a field content: the types that declare the property at
   *  this access, one entry per declaration; empty = not known */
  declTypes?: number[];
  /** LOAD/STORE: 1-based line and column of the property name (or of the
   *  element access); 0 = not known */
  line?: number;
  col?: number;
  /** DERIVE CONCAT only: 1-based position among the non-constant parts of
   *  one string build; constant texts get no part number */
  part?: number;
  /** DERIVE CONCAT only: FlowPackage.consts index of all constant text
   *  before this part, joined in order; 0 = "" (none) */
  prefix?: number;
  /** DERIVE CONCAT only: no non-constant part stands before this one, so
   *  `prefix` is the exact start of the result */
  prefixExact?: boolean;
  /** COPY to a value that joins ways: the block it comes from, plus one */
  fromBlock?: number;
}

export interface SiteObj {
  cgfSite: number;
  dispatch?: number;
  funcValue?: number;
  hasReceiver?: boolean;
  args?: number[];
  results?: number[];
  line?: number;
  col?: number;
  callee?: number;
  targets?: number[];
  /** how many steps of its block run before the call */
  step?: number;
  /** one more name whose rules count for the call */
  like?: number;
  byFramework?: boolean;
  /** the contract of the other service that gets data at this call */
  rpc?: number;
  host?: number;
  request?: MessagePartObj[];
  response?: MessagePartObj[];
}

export interface MessagePartObj {
  /** the number of a parameter, of an argument or of a result */
  param: number;
  path: ContentObj[];
  type?: number;
  place?: number;
  names?: number[];
  contract?: number;
  result?: boolean;
}

export interface CheckObj {
  way?: number;
  site?: number;
  result?: number;
  outcome?: number;
  value?: number;
  joined?: boolean;
}

export interface BlockObj {
  steps: number;
  sites: number;
  succs: number[];
  checks?: CheckObj[];
  endings?: Array<{ result: number; outcome: number; onlyWhen: CheckObj[]; from?: number }>;
  panics?: boolean;
  joined?: Array<{ value: number; outcome: number; onlyWhen: CheckObj[]; from?: number }>;
}

export interface EndpointObj {
  kind: number;
  contract: number;
  params: number[];
  /** the parts of the parameters that hold the request */
  requests?: MessagePartObj[];
  answer?: MessagePartObj;
}

export interface FlowFunctionObj {
  iid: string;
  body?: number;
  nodes: NodeObj[];
  steps: StepObj[];
  sites: SiteObj[];
  symbol?: number;
  file?: number;
  line?: number;
  blocks?: BlockObj[];
  /** set when outside callers enter here */
  endpoints?: EndpointObj[];
}

export interface FlowPackageObj {
  manifest: {
    schemaVersion: number;
    frontend: string;
    frontendVersion: string;
    facts: number[];
    language: { freeArguments: boolean; typesByShape: boolean; namedInterfaceIsObject: boolean; libraryFolders: string[] };
  };
  package: string;
  types: string[];
  fields: Array<{ ownerType: number; name: string; wire?: string; loops?: boolean }>;
  consts: string[];
  functions: FlowFunctionObj[];
  strings: string[];
  callees: Array<{ iid: string; symbol: number; receiverType?: number }>;
  /** Indices into `types` whose values can hold no text; sorted. */
  textFreeTypes?: number[];
}

/** The kinds of facts that each file has. The engine must know when a kind is
 *  not looked at at all, so all of them stand in each file. */
const FACTS = [
  FactKind.TYPES,
  FactKind.RESULT_COMPONENTS,
  FactKind.STORE_LOAD,
  FactKind.SAME,
  FactKind.CLEARS,
  FactKind.GUARDS,
  FactKind.CONSTS,
  FactKind.FUNC_REFS,
  FactKind.MAP_KEYS,
  FactKind.GLOBALS,
  FactKind.FUNCTIONS,
  FactKind.CALL_TARGETS,
  FactKind.ENDPOINTS,
  FactKind.STRUCT_POINTERS,
  FactKind.IMPLEMENTS,
  FactKind.DECL_TYPES,
  FactKind.ACCESS_POSITIONS,
  FactKind.CONCAT_POSITIONS,
  FactKind.TEXT_FREE_TYPES,
  FactKind.ORDER,
  FactKind.CHECKS,
  FactKind.REQUESTS,
];

/** The names of the types without text that the language has. */
const TEXT_FREE_NAMES = new Set(['number', 'boolean', 'bigint']);

export class FlowIrPackage {
  readonly pb: FlowPackageObj;
  private typeIdx = new Map<string, number>();
  private fieldIdx = new Map<string, number>();
  private constIdx = new Map<string, number>();
  private stringIdx = new Map<string, number>();
  private calleeIdx = new Map<string, number>();

  private readonly written = new Set<string>();

  constructor(key: string, frontendVersion: string) {
    this.pb = {
      manifest: {
        schemaVersion: FLOWIR_SCHEMA_VERSION,
        frontend: 'ts',
        frontendVersion,
        facts: [...FACTS],
        language: { freeArguments: true, typesByShape: true, namedInterfaceIsObject: true, libraryFolders: ['node_modules/'] },
      },
      package: key,
      types: [''],
      fields: [],
      consts: [''],
      functions: [],
      strings: [''],
      callees: [{ iid: '', symbol: 0 }],
    };
    this.typeIdx.set('', 0);
    this.constIdx.set('', 0);
    this.stringIdx.set('', 0);
    this.calleeIdx.set('|0', 0);
  }

  typ(s: string): number {
    let i = this.typeIdx.get(s);
    if (i === undefined) {
      i = this.pb.types.length;
      this.pb.types.push(s);
      this.typeIdx.set(s, i);
    }
    return i;
  }

  str(s: string): number {
    let i = this.stringIdx.get(s);
    if (i === undefined) {
      i = this.pb.strings.length;
      this.pb.strings.push(s);
      this.stringIdx.set(s, i);
    }
    return i;
  }

  konst(s: string): number {
    let i = this.constIdx.get(s);
    if (i === undefined) {
      i = this.pb.consts.length;
      this.pb.consts.push(s);
      this.constIdx.set(s, i);
    }
    return i;
  }

  /** A field has only its name: all fields belong to the type `object`. */
  fieldName(name: string): number {
    const owner = this.typ('object');
    const k = `${owner}\u0000${name}`;
    let i = this.fieldIdx.get(k);
    if (i === undefined) {
      i = this.pb.fields.length;
      this.pb.fields.push({ ownerType: owner, name });
      this.fieldIdx.set(k, i);
    }
    return i;
  }

  /** A function that a call can reach. `iid` is empty when its code is not here. */
  callee(iid: string, symbol: number, receiverType = 0): number {
    const k = receiverType ? `${iid}|${symbol}|${receiverType}` : `${iid}|${symbol}`;
    let i = this.calleeIdx.get(k);
    if (i === undefined) {
      i = this.pb.callees.length;
      this.pb.callees.push(receiverType ? { iid, symbol, receiverType } : { iid, symbol });
      this.calleeIdx.set(k, i);
    }
    return i;
  }

  /** `failed`: why the function has no body. */
  addFunction(f: FlowFunctionObj, failed?: string): void {
    if (this.written.has(f.iid)) return;
    this.written.add(f.iid);
    f.body = failed === undefined ? BodyState.ANALYSED : BodyState.NONE;
    if (failed !== undefined) Object.assign(f, { nodes: [], steps: [], sites: [], blocks: [] });
    this.pb.functions.push(f);
  }

  /** `textFree`: the types of the project whose values can hold no text. */
  marshal(codec: FlowIrCodec, textFree: ReadonlySet<string>): Uint8Array {
    this.pb.textFreeTypes = this.pb.types.flatMap((s, i) => (textFree.has(s) || TEXT_FREE_NAMES.has(s) ? [i] : []));
    return codec.encodePackage(this.pb);
  }
}
