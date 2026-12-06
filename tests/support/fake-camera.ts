import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import QRCode from 'qrcode';

/**
 * 假相機影像：把一段文字做成 QR Code，寫成 Chromium 假相機可讀的 .y4m（YUV4MPEG2，C420，純灰階）。
 * 用法：在 spec 裡 test.use({ launchOptions: { args: fakeCameraArgs(file) } })。
 * 影像為白底、QR 置中、四周留白，約 640x480，連續 N 張（Chromium 會循環播放）。
 */
export const CAM_W = 640;
export const CAM_H = 480;

export function writeQrY4m(text: string, name = 'qr'): string {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const quiet = 4;
  const cell = Math.max(2, Math.floor((Math.min(CAM_W, CAM_H) - 40) / (n + quiet * 2)));
  const total = (n + quiet * 2) * cell;
  const x0 = Math.floor((CAM_W - total) / 2);
  const y0 = Math.floor((CAM_H - total) / 2);
  const Y = Buffer.alloc(CAM_W * CAM_H, 235); // 白
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!qr.modules.get(r, c)) continue;
      for (let dy = 0; dy < cell; dy++) {
        const row = y0 + (r + quiet) * cell + dy;
        Y.fill(16, row * CAM_W + x0 + (c + quiet) * cell, row * CAM_W + x0 + (c + quiet + 1) * cell); // 黑
      }
    }
  }
  const U = Buffer.alloc((CAM_W / 2) * (CAM_H / 2), 128);
  const header = Buffer.from(`YUV4MPEG2 W${CAM_W} H${CAM_H} F10:1 Ip A1:1 C420jpeg\n`);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), Y, U, U]);
  const file = path.join(os.tmpdir(), `fk-fake-cam-${process.pid}-${name}.y4m`);
  fs.writeFileSync(file, Buffer.concat([header, ...Array.from({ length: 10 }, () => frame)]));
  return file;
}

export const fakeCameraArgs = (file: string) => [
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  `--use-file-for-fake-video-capture=${file}`,
];
