// Writes and reads the files of facts. protobufjs loads their schema
// `proto/flowir.proto` at run time, so no code is made from it.
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const require_ = createRequire(import.meta.url);
// protobufjs is CJS; a default import through ESM interop is unreliable here.
const protobuf = require_('protobufjs') as typeof import('protobufjs');

export const FLOWIR_SCHEMA_VERSION = 1;

/** The numbers of the schema. */
export const FactKind = {
  TYPES: 1,
  RESULT_COMPONENTS: 2,
  STORE_LOAD: 3,
  SAME: 4,
  CLEARS: 5,
  GUARDS: 6,
  CONSTS: 7,
  FUNC_REFS: 8,
  MAP_KEYS: 9,
  GLOBALS: 10,
  FUNCTIONS: 11,
  CALL_TARGETS: 12,
  ENDPOINTS: 13,
  STRUCT_POINTERS: 14,
  IMPLEMENTS: 15,
  DECL_TYPES: 16,
  ACCESS_POSITIONS: 17,
  CONCAT_POSITIONS: 18,
  TEXT_FREE_TYPES: 21,
  ORDER: 30,
  CHECKS: 31,
  REQUESTS: 32,
} as const;

export const NodeKind = {
  LOCAL: 0,
  PARAM: 1,
  RECEIVER: 2,
  RETURN: 3,
  ARG: 4,
  RESULT: 5,
  CONST: 6,
  FUNC_REF: 7,
  GLOBAL: 8,
} as const;

export const TypeClass = {
  OPAQUE: 0,
  STRING: 1,
  BYTES: 2,
  NUMBER: 3,
  BOOL: 4,
  ERROR: 5,
  CONTEXT: 6,
  STRUCT: 7,
  COLLECTION: 8,
  MAP: 9,
  FUNCTION: 10,
  INTERFACE: 11,
  POINTER: 12,
  STRUCT_POINTER: 13,
} as const;

export const Op = { COPY: 0, LOAD: 1, STORE: 2, DERIVE: 3 } as const;

export const DeriveHow = {
  OTHER: 0,
  CONCAT: 1,
  CONVERT: 2,
  ARITH: 3,
  COMPARE: 4,
  LEN: 5,
  SLICE: 6,
} as const;

export const BodyState = { ANALYSED: 1, NONE: 2 } as const;

export const Outcome = { TRUE: 1, FALSE: 2, NIL: 3, NOT_NIL: 4 } as const;

export const Dispatch = { STATIC: 0, INTERFACE: 1, FUNC_VALUE: 2 } as const;

const PROTO = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../proto/flowir.proto');

export interface FlowIrCodec {
  encodePackage(pkg: unknown): Uint8Array;
  /** the plain object of a file, without the fields that have no value */
  decodePackage(blob: Uint8Array): unknown;
}

export function loadFlowIrCodec(): FlowIrCodec {
  const root = protobuf.loadSync(PROTO);
  root.resolveAll();
  const Pkg = root.lookupType('panopti.flowir.v1.FlowPackage');
  return {
    encodePackage(pkg: unknown): Uint8Array {
      const err = Pkg.verify(pkg as Record<string, unknown>);
      if (err) throw new Error(`flowir verify: ${err}`);
      // the order of the schema and of the lists: the same facts give the same bytes
      return Pkg.encode(pkg as never).finish();
    },
    decodePackage(blob: Uint8Array): unknown {
      return Pkg.toObject(Pkg.decode(blob));
    },
  };
}
