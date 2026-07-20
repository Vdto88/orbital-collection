/**
 * Minimal WebAssembly binary encoder — the low-level byte layer under the
 * instruction AST in `ast.ts`. Hand-rolled (no wabt/binaryen) so container
 * generation is deterministic, dependency-free, and runs identically in the
 * browser and Node — a hard requirement for launching orbitals from the
 * subfrost-app UI.
 *
 * Only the subset of the spec the container module needs is implemented:
 * types, imports, functions, memory, exports, code, active data segments.
 */
/** Growable byte sink. */
export declare class ByteWriter {
    private chunks;
    byte(b: number): this;
    bytes(bs: ArrayLike<number>): this;
    /** Unsigned LEB128. */
    uleb(n: number): this;
    /** Signed LEB128 (33-bit range is enough for i32.const immediates). */
    sleb(n: number): this;
    /** Signed LEB128 for bigint (i64.const immediates). */
    slebBig(n: bigint): this;
    u32le(n: number): this;
    /** Length-prefixed (uleb) blob — the wasm "vector of bytes" shape. */
    blob(bs: Uint8Array | number[]): this;
    get length(): number;
    toUint8Array(): Uint8Array;
}
/** Value types. */
export declare const ValType: {
    readonly i32: 127;
    readonly i64: 126;
};
export type ValTypeName = keyof typeof ValType;
export interface FuncType {
    params: ValTypeName[];
    results: ValTypeName[];
}
export interface ImportedFunc {
    module: string;
    name: string;
    type: FuncType;
}
export interface DataSegment {
    /** Absolute linear-memory offset (encoded as an i32.const expr). */
    offset: number;
    bytes: Uint8Array;
}
export interface ModuleSpec {
    types: FuncType[];
    /** Imported functions, in index order (they occupy indices 0..n-1). */
    imports: ImportedFunc[];
    /** Defined functions: index into `types` + already-encoded body bytes. */
    funcs: {
        typeIndex: number;
        body: Uint8Array;
    }[];
    /** Initial memory size in 64KiB pages (no max — the module may grow). */
    memoryPages: number;
    /** name -> export. Functions use index space [imports..., funcs...]. */
    exports: {
        name: string;
        kind: 'func' | 'memory';
        index: number;
    }[];
    data: DataSegment[];
}
/** Assemble a complete module binary from the spec. */
export declare function encodeModule(spec: ModuleSpec): Uint8Array;
