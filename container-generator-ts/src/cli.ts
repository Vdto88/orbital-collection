#!/usr/bin/env node
/**
 * CLI: generate a container wasm wrapping a file.
 *
 *   orbitals-container-generate generate <file> -o <output.wasm>
 */

import { Command } from 'commander';
import * as fs from 'fs';
import * as path from 'path';
import { generateContainer } from './container.js';

const program = new Command();

program
  .name('orbitals-container-generate')
  .description('Generate a container wasm that serves a file on opcode 1000 (GetData)')
  .version('0.1.0');

program
  .command('generate')
  .description('Generate a container WASM from a data file')
  .argument('<input>', 'file to wrap (image or any bytes)')
  .option('-o, --output <output>', 'output .wasm path', 'container.wasm')
  .action((input: string, options: { output: string }) => {
    const resolvedInput = path.resolve(input);
    if (!fs.existsSync(resolvedInput)) {
      console.error(`Error: input file '${input}' does not exist`);
      process.exit(1);
    }
    const data = new Uint8Array(fs.readFileSync(resolvedInput));
    const wasm = generateContainer(data);
    const out = path.resolve(options.output);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, wasm);
    console.log(`container: ${out} (${wasm.length} bytes, wraps ${data.length} bytes)`);
  });

program.parse();
