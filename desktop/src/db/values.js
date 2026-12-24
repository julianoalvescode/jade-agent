'use strict';
// A database value as something the page can show and the IPC can carry: null stays null (the grid draws it as NULL), numbers and text
// stay as they are, everything else becomes text.
const MAX_CELL = 20000;

function toCell(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v.length > MAX_CELL ? v.slice(0, MAX_CELL) + '\u2026' : v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
  if (typeof v === 'boolean') return v;
  if (typeof v === 'bigint') return v >= -9007199254740991n && v <= 9007199254740991n ? Number(v) : v.toString();
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) {
    const b = Buffer.from(v);
    return '0x' + b.subarray(0, 64).toString('hex') + (b.length > 64 ? `\u2026 (${b.length} bytes)` : '');
  }
  try { return toCell(JSON.stringify(v)); } catch { return String(v); }
}

module.exports = { toCell, MAX_CELL };
