'use strict';
// Run with Electron: draws Jade's halftone avatar icon (silver dots, red eyes, electric blue tile) in an offscreen page and
// writes build/icon.png (512) and build/icon.ico (16-256, PNG-compressed entries). Everything is drawn by code from the
// project's own SVG.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const BUILD = path.join(ROOT, 'build');
const SVG = fs.readFileSync(path.join(ROOT, '..', 'site', 'jade-avatar.svg'), 'utf8');
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512];

const PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:transparent"><script>
window.draw = async (svgText, sizes) => {
  const img = new Image();
  img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgText)));
  await img.decode();
  const out = {};
  for (const size of sizes) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const g = c.getContext('2d');
    const r = size * 0.22;
    g.fillStyle = '#1f1fff';
    g.beginPath(); g.roundRect(0, 0, size, size, r); g.fill();
    // sample the avatar (face and hood) into a grid, then draw it as halftone dots
    const cells = size >= 128 ? 40 : size >= 48 ? 22 : 12;
    const s = document.createElement('canvas'); s.width = s.height = cells;
    const sg = s.getContext('2d');
    sg.fillStyle = '#000'; sg.fillRect(0, 0, cells, cells);
    sg.drawImage(img, 60, 40, 480, 480, 0, 0, cells, cells);
    const d = sg.getImageData(0, 0, cells, cells).data;
    const cell = size / cells;
    for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++) {
      const i = (y * cells + x) * 4, R = d[i], G = d[i + 1], B = d[i + 2];
      const red = R > 170 && G < 120 && B < 120;
      const lum = (0.2126 * R + 0.7152 * G + 0.0722 * B) / 255;
      const k = red ? 1 : Math.min(1, Math.max(0, (lum - 0.08) * 1.25));
      if (k < 0.05) continue;
      g.fillStyle = red ? '#ff3a1e' : '#dcdcf0';
      g.beginPath(); g.arc((x + 0.5) * cell, (y + 0.5) * cell, (cell / 2) * 1.08 * Math.sqrt(k), 0, 7); g.fill();
    }
    out[size] = c.toDataURL('image/png').split(',')[1];
  }
  return out;
};
</script>`;

function ico(pngs) {
  // ICONDIR + ICONDIRENTRY[] + PNG data. Windows Vista+ reads PNG entries.
  const list = pngs.filter(([s]) => s <= 256);
  const head = Buffer.alloc(6 + 16 * list.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(list.length, 4);
  let offset = head.length;
  list.forEach(([size, buf], n) => {
    const o = 6 + 16 * n;
    head.writeUInt8(size >= 256 ? 0 : size, o); head.writeUInt8(size >= 256 ? 0 : size, o + 1);
    head.writeUInt8(0, o + 2); head.writeUInt8(0, o + 3); head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(buf.length, o + 8); head.writeUInt32LE(offset, o + 12);
    offset += buf.length;
  });
  return Buffer.concat([head, ...list.map(([, b]) => b)]);
}

app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true } });
  await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE));
  const out = await w.webContents.executeJavaScript(`window.draw(${JSON.stringify(SVG)}, ${JSON.stringify(SIZES)})`);
  fs.mkdirSync(BUILD, { recursive: true });
  const pngs = SIZES.map((s) => [s, Buffer.from(out[s], 'base64')]);
  fs.writeFileSync(path.join(BUILD, 'icon.png'), pngs.find(([s]) => s === 512)[1]);
  fs.writeFileSync(path.join(BUILD, 'icon.ico'), ico(pngs));
  console.log('icons written:', SIZES.join(', '));
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
