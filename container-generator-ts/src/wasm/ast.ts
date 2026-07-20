/**
 * Instruction AST for the container's functions.
 *
 * Instructions are explicit nodes (tagged unions), assembled into a tree and
 * then lowered to binary by `encodeInstrs` — replacing the old approach of
 * string-substituting a plaintext `template.wat` (which is what kept breaking:
 * memory-layout arithmetic was duplicated by hand at every use site, and the
 * data segment silently overlapped the scratch buffers for any file > 512B).
 * With AST nodes the layout constants are computed once, in one place
 * (`container.ts`), and flow into the tree as values.
 */

import { ByteWriter } from './encoder.js';

export type Instr =
  | { op: 'i32.const'; value: number }
  | { op: 'i64.const'; value: bigint }
  | { op: 'local.get'; index: number }
  | { op: 'local.set'; index: number }
  | { op: 'local.tee'; index: number }
  | { op: 'call'; funcIndex: number }
  | { op: 'drop' }
  | { op: 'return' }
  | { op: 'i32.add' }
  | { op: 'i32.sub' }
  | { op: 'i32.mul' }
  | { op: 'i32.shr_u' }
  | { op: 'i32.lt_u' }
  | { op: 'i32.gt_u' }
  | { op: 'i32.wrap_i64' }
  | { op: 'i64.eq' }
  | { op: 'i64.ne' }
  | { op: 'i64.gt_u' }
  | { op: 'i32.load'; offset: number }
  | { op: 'i64.load'; offset: number }
  | { op: 'memory.size' }
  | { op: 'memory.grow' }
  /** Void if/then (no else, no result) — used as `if (cond) { return X }`. */
  | { op: 'if'; then: Instr[] };

const OPCODES: Record<string, number> = {
  'i32.const': 0x41,
  'i64.const': 0x42,
  'local.get': 0x20,
  'local.set': 0x21,
  'local.tee': 0x22,
  call: 0x10,
  drop: 0x1a,
  return: 0x0f,
  'i32.add': 0x6a,
  'i32.sub': 0x6b,
  'i32.mul': 0x6c,
  'i32.shr_u': 0x76,
  'i32.lt_u': 0x49,
  'i32.gt_u': 0x4b,
  'i32.wrap_i64': 0xa7,
  'i64.eq': 0x51,
  'i64.ne': 0x52,
  'i64.gt_u': 0x56,
  'i32.load': 0x28,
  'i64.load': 0x29,
};

export function encodeInstrs(w: ByteWriter, instrs: Instr[]): void {
  for (const ins of instrs) {
    switch (ins.op) {
      case 'i32.const':
        w.byte(OPCODES[ins.op]).sleb(ins.value);
        break;
      case 'i64.const':
        w.byte(OPCODES[ins.op]).slebBig(ins.value);
        break;
      case 'local.get':
      case 'local.set':
      case 'local.tee':
        w.byte(OPCODES[ins.op]).uleb(ins.index);
        break;
      case 'call':
        w.byte(OPCODES[ins.op]).uleb(ins.funcIndex);
        break;
      case 'i32.load':
      case 'i64.load':
        // align hint 0 (byte-aligned) is always valid and sidesteps any
        // question of the context blob's alignment in linear memory.
        w.byte(OPCODES[ins.op]).uleb(0).uleb(ins.offset);
        break;
      case 'memory.size':
        w.byte(0x3f).byte(0x00);
        break;
      case 'memory.grow':
        w.byte(0x40).byte(0x00);
        break;
      case 'if':
        w.byte(0x04).byte(0x40); // if, blocktype: empty
        encodeInstrs(w, ins.then);
        w.byte(0x0b); // end
        break;
      default:
        w.byte(OPCODES[(ins as Instr).op]);
    }
  }
}

/** Encode a function body: locals declaration + expression + end. */
export function encodeFuncBody(
  locals: { count: number; type: 'i32' | 'i64' }[],
  instrs: Instr[],
): Uint8Array {
  const w = new ByteWriter();
  w.uleb(locals.length);
  for (const l of locals) {
    w.uleb(l.count).byte(l.type === 'i32' ? 0x7f : 0x7e);
  }
  encodeInstrs(w, instrs);
  w.byte(0x0b); // end
  return w.toUint8Array();
}

// Convenience constructors — keep call sites in container.ts readable.
export const i32 = (value: number): Instr => ({ op: 'i32.const', value });
export const i64 = (value: bigint): Instr => ({ op: 'i64.const', value });
export const getl = (index: number): Instr => ({ op: 'local.get', index });
export const setl = (index: number): Instr => ({ op: 'local.set', index });
export const call = (funcIndex: number): Instr => ({ op: 'call', funcIndex });
export const loadI32 = (offset = 0): Instr => ({ op: 'i32.load', offset });
export const loadI64 = (offset = 0): Instr => ({ op: 'i64.load', offset });
export const iff = (...then: Instr[]): Instr => ({ op: 'if', then });
export const op = (name: Instr['op']): Instr => ({ op: name } as Instr);
