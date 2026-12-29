// 根目錄的 vitest 沒有掛 Vue 外掛：這裡用 compiler-sfc 把元件編成可執行的模組。
import fs from 'node:fs';
import path from 'node:path';
import * as vue from 'vue';
import { compileScript, parse, registerTS } from 'vue/compiler-sfc';
import ts from 'typescript';
import * as gantt from '../../../vue-workspace/src/lib/work-planner-gantt';
import * as rules from '../../../lib/workspace/work-planner/rules';

registerTS(() => ts);
export const PLANNER = Symbol('work-planner');
const DIR = path.resolve(__dirname, '../../../vue-workspace/src/components/work-planner');
const cache = new Map<string, any>();

export function loadSfc(file: string): any {
  if (cache.has(file)) return cache.get(file);
  const filename = path.join(DIR, file);
  const { descriptor } = parse(fs.readFileSync(filename, 'utf8'), { filename });
  const script = compileScript(descriptor, {
    id: file,
    inlineTemplate: true,
    fs: { fileExists: fs.existsSync, readFile: (f) => fs.readFileSync(f, 'utf8') },
  });
  const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const require = (id: string) => {
    if (id === 'vue') return vue;
    if (id.endsWith('/work-planner-store')) return { PLANNER };
    if (id.endsWith('/work-planner-gantt')) return gantt;
    if (id.endsWith('/work-planner/rules')) return rules;
    if (id.endsWith('.vue')) return { default: loadSfc(path.basename(id)) };
    throw new Error(`測試載入器不認得的匯入：${id}`);
  };
  const exports: any = {};
  new Function('require', 'exports', code)(require, exports);
  cache.set(file, exports.default);
  return exports.default;
}
