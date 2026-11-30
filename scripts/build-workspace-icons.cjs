#!/usr/bin/env node
/**
 * 產生新版工作台（vue-workspace）的圖示：瀏覽器分頁、加到主畫面、PWA manifest 用。
 * 輸出到 vue-workspace/public/icons/{prod,dev}/（正式區一套、測試區一套，測試區多一顆右下角橘點）。
 *
 * 字型：Gelasio Bold（SIL Open Font License 1.1，Georgia 外觀相容的開源字型；
 *       來源 https://github.com/SorkinType/Gelasio ，npm 套件 @fontsource/gelasio）。
 * 「FK」會轉成向量路徑寫進 SVG，成品不依賴系統字型；字型檔本身不放進專案。
 *
 * 用法（只在要重新產圖時才需要，成品已提交）：
 *   先在任一暫存資料夾 npm i @fontsource/gelasio opentype.js，然後
 *   NODE_PATH=<該資料夾>/node_modules node scripts/build-workspace-icons.cjs <gelasio-latin-700-normal.woff 路徑>
 * PNG 轉檔使用專案已有的 sharp。
 */
const fs = require('fs');
const path = require('path');
const opentype = require('opentype.js');
const sharp = require('sharp');

const fontPath = process.argv[2];
if (!fontPath) {
  console.error('用法：node scripts/build-workspace-icons.cjs <gelasio-latin-700-normal.woff>');
  process.exit(1);
}
const font = opentype.parse(fs.readFileSync(fontPath).buffer.slice(0));

const BG = '#292f29';
const FG = '#f5f4ef';
const ACCENT = '#9bb37f';
const DOT = '#e8892b';

// 64x64 設計格；FK 置中（含字距的實際寬度），基線 y=41，字級 30。
const SIZE = 30;
// 不走 opentype 的字形替換（此字型的 GSUB 表它不支援），逐字取字形並加上字距。
const gl = [...'FK'].map((c) => font.charToGlyph(c));
const k = SIZE / font.unitsPerEm;
const kern = (font.getKerningValue(gl[0], gl[1]) || 0) * k;
const w1 = gl[0].advanceWidth * k;
const adv = w1 + kern + gl[1].advanceWidth * k;
const x0 = 32 - adv / 2;
const fkPath = gl[0].getPath(x0, 41, SIZE).toPathData(2) + gl[1].getPath(x0 + w1 + kern, 41, SIZE).toPathData(2);

/** variant：any＝圓角（分頁、manifest any）；full＝滿版方形（apple-touch-icon，iOS 自己裁圓角）；maskable＝滿版＋內縮安全區。 */
function svg(env, variant) {
  const rx = variant === 'any' || variant === 'small' ? 14 : 0;
  const scale = variant === 'maskable' ? 0.7 : variant === 'full' ? 0.92 : 1;
  const t = scale === 1 ? '' : ` transform="translate(${(32 * (1 - scale)).toFixed(2)} ${(32 * (1 - scale)).toFixed(2)}) scale(${scale})"`;
  // small＝瀏覽器分頁（16/32px）用：橘點加大、底線縮短，縮小後橘點仍清楚。
  const small = env === 'dev' && variant === 'small';
  const dot =
    env !== 'dev'
      ? ''
      : small
        ? `<circle cx="52" cy="52" r="11.5" fill="${BG}"/><circle cx="52" cy="52" r="9.5" fill="${DOT}"/>`
        : `<circle cx="54" cy="54" r="6.5" fill="${BG}"/><circle cx="54" cy="54" r="4.8" fill="${DOT}"/>`;
  const barW = small ? 22 : 32;
  // 滿版／maskable 的底色畫在縮放群組外面，確保邊到邊都是底色。
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">` +
    `<rect width="64" height="64" rx="${rx}" fill="${BG}"/>` +
    `<g${t}>` +
    `<path d="${fkPath}" fill="${FG}"/>` +
    `<rect x="16" y="48" width="${barW}" height="3" rx="1.5" fill="${ACCENT}"/>` +
    dot +
    `</g></svg>\n`
  );
}

const root = path.resolve(__dirname, '..');
(async () => {
  for (const env of ['prod', 'dev']) {
    const dir = path.join(root, 'vue-workspace', 'public', 'icons', env);
    fs.mkdirSync(dir, { recursive: true });
    const write = (name, s) => fs.writeFileSync(path.join(dir, name), s);
    const png = async (name, s, px) =>
      sharp(Buffer.from(s), { density: Math.ceil((72 * px) / 64) * 2 })
        .resize(px, px)
        .png()
        .toFile(path.join(dir, name));
    write('icon.svg', svg(env, 'small'));
    await png('favicon-32.png', svg(env, 'small'), 32);
    await png('apple-touch-icon.png', svg(env, 'full'), 180);
    await png('icon-192.png', svg(env, 'any'), 192);
    await png('icon-512.png', svg(env, 'any'), 512);
    await png('icon-maskable-192.png', svg(env, 'maskable'), 192);
    await png('icon-maskable-512.png', svg(env, 'maskable'), 512);
  }
  console.log('[build-workspace-icons] ok');
})();
