import typescript from 'rollup-plugin-typescript2';
import { nodeResolve } from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import replace from '@rollup/plugin-replace';

export default {
  input: 'src/main.ts',
  output: {
    dir: '.',
    sourcemap: true,
    format: 'cjs',
    exports: 'default',
    inlineDynamicImports: true,
    entryFileNames: 'main.js'
  },
  external: ['obsidian', 'electron', 'fs', 'path'],
  plugins: [
    replace({ preventAssignment: true, 'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'development') }),
    typescript(),
    nodeResolve({ browser: true }),
    commonjs(),
  ]
};