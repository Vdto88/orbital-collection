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
import { encodeModule } from './wasm/encoder.js';
import { encodeFuncBody, i32, i64, getl, setl, call, loadI64, iff, op, } from './wasm/ast.js';
const PAGE = 65536;
const GET_DATA_OPCODE = 1000n;
/** Sanity bound on the incoming-alkanes count when locating inputs[0]. */
const MAX_PARCEL_ENTRIES = 1000n;
const align = (n, to) => Math.ceil(n / to) * to;
function u32le(n) {
    return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
}
/** [u32 len][parcel count = 0 (16B)][storage count = 0 (4B)][payload] */
function responseSegment(payload) {
    const len = 16 + 4 + payload.length;
    const out = new Uint8Array(4 + len);
    out.set(u32le(len), 0);
    // bytes 4..20 (parcel) and 20..24 (storage) stay zero
    out.set(payload, 24);
    return out;
}
export function computeLayout(fileLength, metaLength) {
    const respDataPtr = 0;
    const respEmptyPtr = align(4 + 20 + fileLength, 4);
    const metaPtr = align(respEmptyPtr + 24, 4);
    const ctxPtr = align(metaPtr + 4 + metaLength, 16);
    // one spare page beyond the segments for the typical (small) context;
    // __execute grows memory when the runtime reports a bigger one.
    const memoryPages = Math.ceil((ctxPtr + PAGE) / PAGE);
    return { respDataPtr, respEmptyPtr, metaPtr, ctxPtr, memoryPages };
}
/**
 * Generate the container wasm wrapping `file`.
 */
export function generateContainer(file) {
    const metaJson = new TextEncoder().encode(JSON.stringify({
        contract: 'OrbitalContainer',
        version: '0.1.0',
        methods: [{ name: 'get-data', opcode: 1000, returns: 'bytes' }],
    }));
    const L = computeLayout(file.length, metaJson.length);
    const respData = responseSegment(file);
    const respEmpty = responseSegment(new Uint8Array(0));
    const metaSeg = new Uint8Array(4 + metaJson.length);
    metaSeg.set(u32le(metaJson.length), 0);
    metaSeg.set(metaJson, 4);
    // locals of __execute
    const SZ = 0; // i32: context byte length
    const OFF = 1; // i32: offset of inputs[0] within the context
    const TMP = 2; // i32: scratch (page arithmetic)
    const CNT = 3; // i64: incoming-alkanes count
    const emptyReturn = [i32(L.respEmptyPtr + 4), op('return')];
    const execBody = [
        // sz = __request_context()
        call(0),
        setl(SZ),
        // ensure memory covers ctxPtr + sz:  tmp = (ctxPtr + sz + 0xffff) >> 16
        i32(L.ctxPtr),
        getl(SZ),
        op('i32.add'),
        i32(0xffff),
        op('i32.add'),
        i32(16),
        op('i32.shr_u'),
        setl(TMP),
        getl(TMP),
        op('memory.size'),
        op('i32.gt_u'),
        iff(getl(TMP), op('memory.size'), op('i32.sub'), op('memory.grow'), op('drop')),
        // __load_context(ctxPtr) — writes the raw context bytes at ctxPtr
        i32(L.ctxPtr),
        call(1),
        op('drop'),
        // shortest context that can hold an empty parcel + one input = 112 bytes
        getl(SZ),
        i32(112),
        op('i32.lt_u'),
        iff(...emptyReturn),
        // parcel count (u128 at +80; require high half 0 and a sane bound)
        i32(L.ctxPtr),
        loadI64(80),
        setl(CNT),
        i32(L.ctxPtr),
        loadI64(88),
        i64(0n),
        op('i64.ne'),
        iff(...emptyReturn),
        getl(CNT),
        i64(MAX_PARCEL_ENTRIES),
        op('i64.gt_u'),
        iff(...emptyReturn),
        // off = 96 + cnt * 48
        getl(CNT),
        op('i32.wrap_i64'),
        i32(48),
        op('i32.mul'),
        i32(96),
        op('i32.add'),
        setl(OFF),
        // need sz >= off + 16 to hold inputs[0]
        getl(SZ),
        getl(OFF),
        i32(16),
        op('i32.add'),
        op('i32.lt_u'),
        iff(...emptyReturn),
        // opcode = inputs[0] (u128) — low half must equal 1000, high half 0
        i32(L.ctxPtr),
        getl(OFF),
        op('i32.add'),
        loadI64(0),
        i64(GET_DATA_OPCODE),
        op('i64.ne'),
        iff(...emptyReturn),
        i32(L.ctxPtr),
        getl(OFF),
        op('i32.add'),
        loadI64(8),
        i64(0n),
        op('i64.ne'),
        iff(...emptyReturn),
        // opcode 1000 → the file response
        i32(L.respDataPtr + 4),
    ];
    const metaBody = [i32(L.metaPtr + 4)];
    const spec = {
        types: [
            { params: [], results: ['i32'] }, // () -> i32
            { params: ['i32'], results: ['i32'] }, // (i32) -> i32
        ],
        imports: [
            { module: 'env', name: '__request_context', type: { params: [], results: ['i32'] } },
            { module: 'env', name: '__load_context', type: { params: ['i32'], results: ['i32'] } },
        ],
        funcs: [
            {
                typeIndex: 0, // __execute
                body: encodeFuncBody([
                    { count: 3, type: 'i32' }, // SZ, OFF, TMP
                    { count: 1, type: 'i64' }, // CNT
                ], execBody),
            },
            {
                typeIndex: 0, // __meta
                body: encodeFuncBody([], metaBody),
            },
        ],
        memoryPages: L.memoryPages,
        exports: [
            { name: 'memory', kind: 'memory', index: 0 },
            { name: '__execute', kind: 'func', index: 2 },
            { name: '__meta', kind: 'func', index: 3 },
        ],
        data: [
            { offset: L.respDataPtr, bytes: respData },
            { offset: L.respEmptyPtr, bytes: respEmpty },
            { offset: L.metaPtr, bytes: metaSeg },
        ],
    };
    return encodeModule(spec);
}
