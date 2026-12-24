'use strict';
// Screen capture rules, pure: which source ids are accepted, what a saved screenshot may be, and the sizes involved.
// The main process (src/quickentry.js) asks desktopCapturer; nothing here touches Electron.

const MAX_SOURCES = 30;
const MAX_PNG_BYTES = 20 * 1024 * 1024;
const THUMB = Object.freeze({ width: 320, height: 200 });
const MAX_SIDE = 3840;

const isSourceId = (s) => typeof s === 'string' && /^(screen|window):\d{1,12}:\d{1,12}$/.test(s);

/** List sent to the page: only id, name, kind and a small preview. */
function publicSources(list) {
  const out = [];
  for (const s of Array.isArray(list) ? list : []) {
    if (!s || !isSourceId(s.id) || typeof s.thumb !== 'string' || !s.thumb.startsWith('data:image/png;base64,')) continue;
    out.push({ id: s.id, kind: s.id.startsWith('screen') ? 'screen' : 'window', name: String(s.name || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 120) || (s.id.startsWith('screen') ? 'Screen' : 'Window'), thumb: s.thumb });
    if (out.length >= MAX_SOURCES) break;
  }
  return out;
}

/** The size to ask for when taking the full picture: the display in real pixels, capped. */
function fullSize(display) {
  const f = display && Number.isFinite(display.scaleFactor) && display.scaleFactor > 0 ? display.scaleFactor : 1;
  const w = Math.round(((display && display.size && display.size.width) || 1920) * f);
  const h = Math.round(((display && display.size && display.size.height) || 1080) * f);
  const k = Math.min(1, MAX_SIDE / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/** A data URL of a PNG the page cropped; returns the bytes, or throws. Checks the PNG signature, so only a picture is ever written. */
function decodePng(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) throw new Error('invalid request: a PNG data URL is required');
  if (dataUrl.length > MAX_PNG_BYTES * 1.4) throw new Error('That screenshot is too large.');
  const buf = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
  if (buf.length < 67 || buf.length > MAX_PNG_BYTES || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) throw new Error('That is not a PNG picture.');
  return buf;
}

const captureName = (now) => 'capture-' + new Date(now).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-') + '.png';

module.exports = { MAX_SOURCES, MAX_PNG_BYTES, THUMB, MAX_SIDE, isSourceId, publicSources, fullSize, decodePng, captureName };
