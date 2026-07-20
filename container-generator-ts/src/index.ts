/**
 * Public API of the orbitals container generator.
 *
 * Browser + Node compatible: `generateContainer` is pure bytes-in/bytes-out
 * (no fs, no wabt), so the subfrost-app launch flow can call it directly on
 * an uploaded file. The CLI in `cli.ts` wraps it with fs for local use.
 *
 * The previous implementation string-substituted a plaintext `template.wat`
 * and compiled it with wabt at generation time; the template's memory layout
 * was structurally broken (data segment at offset 0 overlapping the scratch
 * buffers at 512/1024/2048, opcode read from a guessed offset, response
 * missing the ExtendedCallResponse storage-map field). The generator now
 * assembles the module from instruction AST nodes and precomputes both
 * possible responses as data segments — see `container.ts` for the ABI notes.
 */

export { generateContainer, computeLayout } from './container.js';
export type { ContainerLayout } from './container.js';
export { encodeModule } from './wasm/encoder.js';
