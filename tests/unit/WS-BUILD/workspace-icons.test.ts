import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const PUB = path.resolve(__dirname, '..', '..', '..', 'vue-workspace', 'public');
const INDEX = path.resolve(__dirname, '..', '..', '..', 'vue-workspace', 'index.html');
const FILES = ['icon.svg', 'favicon-32.png', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-192.png', 'icon-maskable-512.png'];

function pngSize(file: string) {
  const b = fs.readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe('新版工作台圖示', () => {
  for (const env of ['prod', 'dev']) {
    it(`${env} 套件齊全且尺寸正確`, () => {
      for (const f of FILES) expect(fs.existsSync(path.join(PUB, 'icons', env, f)), f).toBe(true);
      expect(pngSize(path.join(PUB, 'icons', env, 'favicon-32.png'))).toEqual([32, 32]);
      expect(pngSize(path.join(PUB, 'icons', env, 'apple-touch-icon.png'))).toEqual([180, 180]);
      expect(pngSize(path.join(PUB, 'icons', env, 'icon-512.png'))).toEqual([512, 512]);
      expect(pngSize(path.join(PUB, 'icons', env, 'icon-maskable-192.png'))).toEqual([192, 192]);
    });
    it(`${env} manifest 指到存在的圖示`, () => {
      const m = JSON.parse(fs.readFileSync(path.join(PUB, `manifest-${env}.webmanifest`), 'utf8'));
      expect(m.id).toBe('/workspace/');
      expect(m.theme_color).toBe('#292f29');
      expect(m.background_color).toBe('#292f29');
      expect(m.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
      for (const i of m.icons) expect(fs.existsSync(path.join(PUB, i.src)), i.src).toBe(true);
    });
  }
  it('SVG 不依賴系統字型；測試區多一顆橘點', () => {
    const prod = fs.readFileSync(path.join(PUB, 'icons/prod/icon.svg'), 'utf8');
    const dev = fs.readFileSync(path.join(PUB, 'icons/dev/icon.svg'), 'utf8');
    expect(prod).not.toContain('<text');
    expect(prod).not.toContain('#e8892b');
    expect(dev).toContain('#e8892b');
    // 分頁小圖的橘點要夠大（r>=9），大尺寸維持原設計（r4.8）
    expect(dev).toContain('r="9.5" fill="#e8892b"');
  });
  it('index.html 預設是正式區圖示，且用相對路徑（掛在 /workspace/ 下）', () => {
    const html = fs.readFileSync(INDEX, 'utf8');
    expect(html).toContain('href="./icons/prod/icon.svg"');
    expect(html).toContain('href="./manifest-prod.webmanifest"');
    expect(html).toContain('rel="apple-touch-icon"');
    expect(html).not.toContain('href="/icons');
  });
});
