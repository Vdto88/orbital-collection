/**
 * Container module builder.
 *
 * A container is the file-backend alkane of an orbital collection: supply 0,
 * no state, no functionality except answering opcode 1000 (GetData) with the
 * wrapped file, for whoever staticcalls it (the collection proxies to it and
 * orbitals proxy through the collection applying their transform).
 *
 * ## ABI (verified against alkanes-rs @ ad27105f source, 2026-07-19)
 *
 * Context blob written by `__load_context` (crates/alkanes-support/src/context.rs):
 *
 *   myself:  AlkaneId  = 32 bytes (block u128 LE, tx u128 LE)
 *   caller:  AlkaneId  = 32 bytes
 *   vout:    u128      = 16 bytes
 *   incoming_alkanes:  = count u128 (16 bytes) + count * 48 bytes
 *   inputs:  u128 each = opcode is inputs[0]
 *
 * => with an empty parcel the opcode's 16 bytes start at offset 96, and shift
 *    by 48 per incoming alkane. (The old template.wat hardcoded "offset 100 as
 *    an approximation" — never correct.)
 *
 * `__execute` must return ptr+4 into an "arraybuffer layout" ([u32 LE length]
 * [bytes]) whose bytes are a serialized **ExtendedCallResponse**
 * (crates/alkanes-support/src/response.rs):
 *
 *   alkanes parcel: count u128 = 16 zero bytes (empty)
 *   storage map:    count u32  =  4 zero bytes (empty)   <- the old template
 *                                                            omitted this
 *   data:           the file bytes
 *
 * ## Design: precomputed responses, zero runtime copying
 *
 * Both possible responses are baked into linear memory as active data
 * segments at generation time. `__execute` only parses the opcode and returns
 * one of two constant pointers. No memory.copy, no response assembly, no
 * possibility of the file overlapping scratch space (the context scratch
 * region starts after all segments, and the module grows memory if the
 * runtime hands it a bigger context than the spare page).
 */
export interface ContainerLayout {
    respDataPtr: number;
    respEmptyPtr: number;
    metaPtr: number;
    ctxPtr: number;
    memoryPages: number;
}
export declare function computeLayout(fileLength: number, metaLength: number): ContainerLayout;
/**
 * Generate the container wasm wrapping `file`.
 */
export declare function generateContainer(file: Uint8Array): Uint8Array;
