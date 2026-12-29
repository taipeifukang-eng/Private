// 根目錄的 vitest 沒有掛 Vue 外掛，且 vue-workspace 裡另有一份 vue：
// 這裡把 .vue 與它用到的 .ts 一起編譯，所有 'vue' 都指向同一份，反應性才接得起來。
import fs from 'node:fs';
import path from 'node:path';
import * as vue from 'vue';
import { compileScript, parse, registerTS } from 'vue/compiler-sfc';
import ts from 'typescript';

registerTS(() => ts);
const SRC = path.resolve(__dirname, '../../../vue-workspace/src');
const cache = new Map<string, any>();

export function load(file: string): any {
  const filename = path.resolve(SRC, file);
  if (cache.has(filename)) return cache.get(filename);
  let source = fs.readFileSync(filename, 'utf8');
  if (filename.endsWith('.vue')) {
    const { descriptor } = parse(source, { filename });
    source = compileScript(descriptor, {
      id: path.basename(filename),
      inlineTemplate: true,
      fs: { fileExists: fs.existsSync, readFile: (f) => fs.readFileSync(f, 'utf8') },
    }).content;
  }
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports: any = {};
  cache.set(filename, exports);
  const require = (id: string) => {
    if (id === 'vue') return vue;
    if (!id.startsWith('.')) throw new Error(`測試載入器不認得的匯入：${id}`);
    const target = path.resolve(path.dirname(filename), id);
    return load(fs.existsSync(target) && fs.statSync(target).isFile() ? target : `${target}.ts`);
  };
  new Function('require', 'exports', code)(require, exports);
  return exports;
}
