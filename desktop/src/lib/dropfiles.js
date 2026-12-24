'use strict';
// Files dropped into the message box. Pure checks on paths and sizes (plus fs.stat/realpath), so they can be tested with temp files.
// A file inside the project root is attached by path. A file outside it is copied into <root>/.jade/attachments only after the
// user confirms, and the copy is refused for obvious secret files. Nothing here reads file contents except the copy itself.
const fs = require('node:fs');
const path = require('node:path');

const MAX_DROP = 20;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_COPY_BYTES = 25 * 1024 * 1024;
const MAX_COPY_TOTAL = 100 * 1024 * 1024;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
const SECRET_NAME = /^(\.env(\..*)?|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*\.(pem|key|p12|pfx|keystore|jks)|credentials(\.json)?|\.npmrc|\.netrc|\.pypirc|.*secret.*)$/i;
const ATTACH_DIR = path.join('.jade', 'attachments');

const isInside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };

/** Sort dropped paths into attachable items. Never throws on one bad path: it is listed in `rejected` with the reason. */
function classify(paths, root) {
  const out = { items: [], rejected: [], needsCopy: false, copyBytes: 0 };
  if (!Array.isArray(paths)) return { ...out, rejected: [{ path: '', reason: 'nothing was dropped' }] };
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('root must be an absolute folder');
  const rootReal = real(root);
  if (!rootReal) throw new Error('the project folder does not exist');
  const seen = new Set();
  for (const raw of paths.slice(0, MAX_DROP)) {
    if (typeof raw !== 'string' || !raw || raw.length > 1024 || /[\u0000-\u001f]/.test(raw) || !path.isAbsolute(raw)) { out.rejected.push({ path: String(raw).slice(0, 80), reason: 'not an absolute file path' }); continue; }
    const abs = path.resolve(raw);
    if (seen.has(abs)) continue;
    seen.add(abs);
    let st;
    try { st = fs.lstatSync(abs); } catch { out.rejected.push({ path: abs, reason: 'the file does not exist' }); continue; }
    const target = st.isSymbolicLink() ? real(abs) : abs;
    if (!target) { out.rejected.push({ path: abs, reason: 'a broken link' }); continue; }
    const tst = fs.statSync(target);
    const dir = tst.isDirectory();
    if (!dir && !tst.isFile()) { out.rejected.push({ path: abs, reason: 'not a regular file' }); continue; }
    const inside = isInside(real(target) || target, rootReal);
    const item = { path: inside ? abs : target, name: path.basename(abs), kind: dir ? 'dir' : (IMAGE_EXT.test(abs) && tst.size <= MAX_IMAGE_BYTES ? 'image' : 'file'), inside, size: dir ? 0 : tst.size };
    if (!inside) {
      if (dir) { out.rejected.push({ path: abs, reason: 'a folder outside the project cannot be copied; drop its files' }); continue; }
      if (SECRET_NAME.test(item.name)) { out.rejected.push({ path: abs, reason: 'looks like a secret file; it is not copied' }); continue; }
      if (tst.size > MAX_COPY_BYTES) { out.rejected.push({ path: abs, reason: 'larger than 25 MB; it is not copied' }); continue; }
      if (out.copyBytes + tst.size > MAX_COPY_TOTAL) { out.rejected.push({ path: abs, reason: 'the copies would pass 100 MB' }); continue; }
      out.copyBytes += tst.size;
      out.needsCopy = true;
    }
    out.items.push(item);
  }
  if (paths.length > MAX_DROP) out.rejected.push({ path: '', reason: `only the first ${MAX_DROP} files are used` });
  return out;
}

/** Copy outside files into <root>/.jade/attachments. Returns the new inside paths. `items` must come from classify() for the same root. */
function copyInto(items, root, now = Date.now()) {
  const rootReal = real(root);
  if (!rootReal) throw new Error('the project folder does not exist');
  const dest = path.join(rootReal, ATTACH_DIR);
  fs.mkdirSync(dest, { recursive: true });
  if (!isInside(real(dest) || dest, rootReal)) throw new Error('the attachments folder is outside the project');
  const out = [];
  items.forEach((it, i) => {
    const safe = path.basename(it.name).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'file';
    const target = path.join(dest, `${now.toString(36)}-${i}-${safe}`);
    fs.copyFileSync(it.path, target, fs.constants.COPYFILE_EXCL);
    out.push(target);
  });
  return out;
}

module.exports = { classify, copyInto, isInside, MAX_DROP, MAX_IMAGE_BYTES, MAX_COPY_BYTES, ATTACH_DIR, IMAGE_EXT };
