// 根目錄 Vitest 沒有 Vue 外掛：用 compiler-sfc 把單一元件（含子元件）編成可執行模組供測試掛載。
import fs from 'node:fs';
import path from 'node:path';
import * as vue from 'vue';
import { compileScript, parse } from '@vue/compiler-sfc';
import ts from 'typescript';

export async function loadSfc(file: string, mocks: Record<string, unknown> = {}): Promise<any> {
  const cache = new Map<string, any>();
  async function load(full: string): Promise<any> {
    if (cache.has(full)) return cache.get(full);
    const id = String(cache.size);
    let source = fs.readFileSync(full, 'utf8');
    if (full.endsWith('.vue')) {
      const { descriptor } = parse(source, { filename: full });
      source = compileScript(descriptor, { id, inlineTemplate: true, fs: { fileExists: fs.existsSync, readFile: (f) => fs.readFileSync(f, 'utf8') } }).content;
    }
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const modules: Record<string, unknown> = {};
    for (const [, spec] of js.matchAll(/require\("([^"]+)"\)/g)) {
      if (spec === 'vue') modules[spec] = vue;
      else if (spec.endsWith('.css')) modules[spec] = {};
      else if (spec in mocks) modules[spec] = mocks[spec];
      else if (spec.endsWith('.vue')) modules[spec] = { default: await load(path.resolve(path.dirname(full), spec)) };
      // 元件目錄裡用到 vue 的 .ts 也要走這裡，否則會載到 vue-workspace 的另一份 Vue
      else if (path.dirname(full).endsWith('pharmacist-guarantee') && spec.startsWith('./')) modules[spec] = await load(path.resolve(path.dirname(full), `${spec}.ts`));
      else modules[spec] = await import(/* @vite-ignore */ path.resolve(path.dirname(full), spec));
    }
    const exports: any = {};
    new Function('require', 'exports', js)((s: string) => modules[s], exports);
    const result = full.endsWith('.vue') ? exports.default : exports;
    cache.set(full, result);
    return result;
  }
  return load(path.resolve(__dirname, '../../../vue-workspace/src', file));
}
