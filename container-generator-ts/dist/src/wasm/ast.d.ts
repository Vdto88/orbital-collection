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
export type Instr = {
    op: 'i32.const';
    value: number;
} | {
    op: 'i64.const';
    value: bigint;
} | {
    op: 'local.get';
    index: number;
} | {
    op: 'local.set';
    index: number;
} | {
    op: 'local.tee';
    index: number;
} | {
    op: 'call';
    funcIndex: number;
} | {
    op: 'drop';
} | {
    op: 'return';
} | {
    op: 'i32.add';
} | {
    op: 'i32.sub';
} | {
    op: 'i32.mul';
} | {
    op: 'i32.shr_u';
} | {
    op: 'i32.lt_u';
} | {
    op: 'i32.gt_u';
} | {
    op: 'i32.wrap_i64';
} | {
    op: 'i64.eq';
} | {
    op: 'i64.ne';
} | {
    op: 'i64.gt_u';
} | {
    op: 'i32.load';
    offset: number;
} | {
    op: 'i64.load';
    offset: number;
} | {
    op: 'memory.size';
} | {
    op: 'memory.grow';
}
/** Void if/then (no else, no result) — used as `if (cond) { return X }`. */
 | {
    op: 'if';
    then: Instr[];
};
export declare function encodeInstrs(w: ByteWriter, instrs: Instr[]): void;
/** Encode a function body: locals declaration + expression + end. */
export declare function encodeFuncBody(locals: {
    count: number;
    type: 'i32' | 'i64';
}[], instrs: Instr[]): Uint8Array;
export declare const i32: (value: number) => Instr;
export declare const i64: (value: bigint) => Instr;
export declare const getl: (index: number) => Instr;
export declare const setl: (index: number) => Instr;
export declare const call: (funcIndex: number) => Instr;
export declare const loadI32: (offset?: number) => Instr;
export declare const loadI64: (offset?: number) => Instr;
export declare const iff: (...then: Instr[]) => Instr;
export declare const op: (name: Instr["op"]) => Instr;
