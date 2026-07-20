/**
 * Behavioral tests for the AST-assembled container module.
 *
 * The generated wasm is executed for real (Node's WebAssembly) against a
 * mocked alkanes host: `__request_context`/`__load_context` hand it a Context
 * blob built exactly like alkanes-support/src/context.rs serializes it, and
 * the returned pointer is decoded as the runtime does (u32 LE length at
 * ptr-4, then ExtendedCallResponse = parcel count u128 + storage count u32 +
 * data). This pins the ABI the old template.wat got wrong.
 */

import { generateContainer } from '../src/container';

/** Serialize a Context like alkanes-support does (all-zero ids/vout). */
function buildContext(opcode: bigint, parcelEntries = 0, extraInputs: bigint[] = []): Uint8Array {
  const inputs = [opcode, ...extraInputs];
  const size = 32 + 32 + 16 + 16 + parcelEntries * 48 + inputs.length * 16;
  const ctx = new Uint8Array(size);
  const view = new DataView(ctx.buffer);
  // parcel count (u128 LE — low u64 is enough for tests)
  view.setBigUint64(80, BigInt(parcelEntries), true);
  // entries stay zero (id/value irrelevant to the container)
  let off = 96 + parcelEntries * 48;
  for (const input of inputs) {
    view.setBigUint64(off, input & 0xffffffffffffffffn, true);
    view.setBigUint64(off + 8, input >> 64n, true);
    off += 16;
  }
  return ctx;
}

interface ExecResult {
  parcelCount: bigint;
  storageCount: number;
  data: Uint8Array;
}

/** Instantiate the container and run __execute against the given context. */
async function exec(wasm: Uint8Array, ctx: Uint8Array): Promise<ExecResult> {
  let memory: WebAssembly.Memory | undefined;
  const { instance } = await WebAssembly.instantiate(wasm, {
    env: {
      __request_context: () => ctx.length,
      __load_context: (ptr: number) => {
        new Uint8Array(memory!.buffer, ptr, ctx.length).set(ctx);
        return ctx.length;
      },
    },
  });
  memory = instance.exports.memory as WebAssembly.Memory;
  const ret = (instance.exports.__execute as () => number)();

  const mem = new Uint8Array(memory.buffer);
  const view = new DataView(memory.buffer);
  const len = view.getUint32(ret - 4, true);
  const body = mem.slice(ret, ret + len);
  expect(len).toBeGreaterThanOrEqual(20);
  const bodyView = new DataView(body.buffer, body.byteOffset, body.byteLength);
  return {
    parcelCount: bodyView.getBigUint64(0, true) | (bodyView.getBigUint64(8, true) << 64n),
    storageCount: bodyView.getUint32(16, true),
    data: body.slice(20),
  };
}

const FILE = new Uint8Array(1500).map((_, i) => (i * 7 + 13) & 0xff);

describe('container generator (AST-assembled wasm)', () => {
  it('produces a valid wasm module', () => {
    const wasm = generateContainer(FILE);
    expect(WebAssembly.validate(wasm)).toBe(true);
  });

  it('is deterministic (same input, identical bytes)', () => {
    const a = generateContainer(FILE);
    const b = generateContainer(FILE);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it('opcode 1000 returns the wrapped file, empty parcel + storage', async () => {
    const res = await exec(generateContainer(FILE), buildContext(1000n));
    expect(res.parcelCount).toBe(0n);
    expect(res.storageCount).toBe(0);
    expect(Buffer.from(res.data).equals(Buffer.from(FILE))).toBe(true);
  });

  it('other opcodes (e.g. deploy-time initialize 0) return an empty response', async () => {
    const res = await exec(generateContainer(FILE), buildContext(0n));
    expect(res.parcelCount).toBe(0n);
    expect(res.storageCount).toBe(0);
    expect(res.data.length).toBe(0);
  });

  it('opcode read shifts correctly past incoming alkanes (48B per entry)', async () => {
    const res = await exec(generateContainer(FILE), buildContext(1000n, 2));
    expect(Buffer.from(res.data).equals(Buffer.from(FILE))).toBe(true);
    // and a non-1000 opcode with entries still resolves to empty
    const res0 = await exec(generateContainer(FILE), buildContext(77n, 2));
    expect(res0.data.length).toBe(0);
  });

  it('rejects a u128 opcode whose high half is set (not really 1000)', async () => {
    const res = await exec(generateContainer(FILE), buildContext(1000n + (1n << 64n)));
    expect(res.data.length).toBe(0);
  });

  it('truncated/garbage context yields the empty response, not a trap', async () => {
    const res = await exec(generateContainer(FILE), new Uint8Array(40));
    expect(res.data.length).toBe(0);
  });

  it('handles files larger than one memory page', async () => {
    const big = new Uint8Array(300_000).map((_, i) => (i * 31 + 7) & 0xff);
    const res = await exec(generateContainer(big), buildContext(1000n));
    expect(res.data.length).toBe(big.length);
    expect(Buffer.from(res.data).equals(Buffer.from(big))).toBe(true);
  });

  it('grows memory for a context larger than the spare page', async () => {
    // 70k of trailing inputs pushes the context past the spare page
    const extraInputs = Array.from({ length: 4500 }, () => 1n);
    const res = await exec(generateContainer(FILE), buildContext(1000n, 0, extraInputs));
    expect(Buffer.from(res.data).equals(Buffer.from(FILE))).toBe(true);
  });

  it('__meta returns the ABI descriptor JSON', async () => {
    const wasm = generateContainer(FILE);
    let memory: WebAssembly.Memory | undefined;
    const { instance } = await WebAssembly.instantiate(wasm, {
      env: {
        __request_context: () => 0,
        __load_context: () => 0,
      },
    });
    memory = instance.exports.memory as WebAssembly.Memory;
    const ret = (instance.exports.__meta as () => number)();
    const view = new DataView(memory.buffer);
    const len = view.getUint32(ret - 4, true);
    const json = JSON.parse(
      Buffer.from(new Uint8Array(memory.buffer, ret, len)).toString('utf8'),
    );
    expect(json.contract).toBe('OrbitalContainer');
    expect(json.methods[0].opcode).toBe(1000);
  });
});
