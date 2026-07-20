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
export class ByteWriter {
    constructor() {
        this.chunks = [];
    }
    byte(b) {
        this.chunks.push(b & 0xff);
        return this;
    }
    bytes(bs) {
        for (let i = 0; i < bs.length; i++)
            this.chunks.push(bs[i] & 0xff);
        return this;
    }
    /** Unsigned LEB128. */
    uleb(n) {
        if (n < 0 || !Number.isSafeInteger(n))
            throw new Error(`uleb: bad value ${n}`);
        do {
            let b = n & 0x7f;
            n = Math.floor(n / 128);
            if (n !== 0)
                b |= 0x80;
            this.byte(b);
        } while (n !== 0);
        return this;
    }
    /** Signed LEB128 (33-bit range is enough for i32.const immediates). */
    sleb(n) {
        if (!Number.isSafeInteger(n))
            throw new Error(`sleb: bad value ${n}`);
        let more = true;
        while (more) {
            let b = n & 0x7f;
            n = Math.floor(n / 128);
            // arithmetic shift semantics for negatives
            if (n === 0 && (b & 0x40) === 0)
                more = false;
            else if ((n === -1 || (n === 0 && b < 0)) && (b & 0x40) !== 0)
                more = false;
            else
                b |= 0x80;
            this.byte(b);
        }
        return this;
    }
    /** Signed LEB128 for bigint (i64.const immediates). */
    slebBig(n) {
        let more = true;
        while (more) {
            let b = Number(n & 0x7fn);
            n >>= 7n; // BigInt >> is arithmetic
            if ((n === 0n && (b & 0x40) === 0) || (n === -1n && (b & 0x40) !== 0))
                more = false;
            else
                b |= 0x80;
            this.byte(b);
        }
        return this;
    }
    u32le(n) {
        this.byte(n).byte(n >>> 8).byte(n >>> 16).byte(n >>> 24);
        return this;
    }
    /** Length-prefixed (uleb) blob — the wasm "vector of bytes" shape. */
    blob(bs) {
        this.uleb(bs.length);
        return this.bytes(bs);
    }
    get length() {
        return this.chunks.length;
    }
    toUint8Array() {
        return Uint8Array.from(this.chunks);
    }
}
/** Value types. */
export const ValType = { i32: 0x7f, i64: 0x7e };
function encodeFuncType(w, t) {
    w.byte(0x60);
    w.uleb(t.params.length);
    for (const p of t.params)
        w.byte(ValType[p]);
    w.uleb(t.results.length);
    for (const r of t.results)
        w.byte(ValType[r]);
}
function section(id, payload) {
    const w = new ByteWriter();
    w.byte(id);
    w.blob(payload.toUint8Array());
    return w;
}
function encodeName(w, s) {
    const utf8 = new TextEncoder().encode(s);
    w.blob(utf8);
}
/** Assemble a complete module binary from the spec. */
export function encodeModule(spec) {
    const out = new ByteWriter();
    out.bytes([0x00, 0x61, 0x73, 0x6d]); // \0asm
    out.bytes([0x01, 0x00, 0x00, 0x00]); // version 1
    // Type section (1)
    {
        const p = new ByteWriter();
        p.uleb(spec.types.length);
        for (const t of spec.types)
            encodeFuncType(p, t);
        out.bytes(section(0x01, p).toUint8Array());
    }
    // Import section (2)
    if (spec.imports.length > 0) {
        const p = new ByteWriter();
        p.uleb(spec.imports.length);
        for (const imp of spec.imports) {
            encodeName(p, imp.module);
            encodeName(p, imp.name);
            const typeIndex = spec.types.findIndex((t) => t.params.join() === imp.type.params.join() &&
                t.results.join() === imp.type.results.join());
            if (typeIndex < 0)
                throw new Error(`import type not in types: ${imp.name}`);
            p.byte(0x00).uleb(typeIndex); // kind func
        }
        out.bytes(section(0x02, p).toUint8Array());
    }
    // Function section (3)
    {
        const p = new ByteWriter();
        p.uleb(spec.funcs.length);
        for (const f of spec.funcs)
            p.uleb(f.typeIndex);
        out.bytes(section(0x03, p).toUint8Array());
    }
    // Memory section (5)
    {
        const p = new ByteWriter();
        p.uleb(1);
        p.byte(0x00).uleb(spec.memoryPages); // limits: min only
        out.bytes(section(0x05, p).toUint8Array());
    }
    // Export section (7)
    {
        const p = new ByteWriter();
        p.uleb(spec.exports.length);
        for (const e of spec.exports) {
            encodeName(p, e.name);
            p.byte(e.kind === 'func' ? 0x00 : 0x02).uleb(e.index);
        }
        out.bytes(section(0x07, p).toUint8Array());
    }
    // Code section (10)
    {
        const p = new ByteWriter();
        p.uleb(spec.funcs.length);
        for (const f of spec.funcs)
            p.blob(f.body);
        out.bytes(section(0x0a, p).toUint8Array());
    }
    // Data section (11) — active segments with i32.const offsets
    if (spec.data.length > 0) {
        const p = new ByteWriter();
        p.uleb(spec.data.length);
        for (const seg of spec.data) {
            p.byte(0x00); // active, memory 0
            p.byte(0x41).sleb(seg.offset).byte(0x0b); // i32.const offset; end
            p.blob(seg.bytes);
        }
        out.bytes(section(0x0b, p).toUint8Array());
    }
    return out.toUint8Array();
}
