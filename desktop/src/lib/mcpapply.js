'use strict';
// Plans and writes the MCP config of each AI tool: Claude Code (through its own CLI), Codex (config.toml) and Kiro (mcp.json).
// buildPlan() never writes and its public part never contains a secret (values are masked); run() performs the writes.
const fs = require('node:fs');
const path = require('node:path');
const mcp = require('./mcp');

const LABEL = { claude: 'Claude Code', codex: 'Codex', kiro: 'Kiro', api: 'Jade API' };

const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; } };

function writeWithBackup(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backup = '';
  if (fs.existsSync(file)) { backup = file + '.jade-bak'; fs.copyFileSync(file, backup); }
  const tmp = `${file}.jade-tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return backup;
}

function secretWarning(items, target, refs) {
  const names = [...new Set(items.flatMap((i) => (i.secretNames || [])))];
  if (!names.length) return [];
  if (refs) return [`${LABEL[target]} will read ${names.join(', ')} from your environment. Set ${names.length > 1 ? 'them' : 'it'} in your shell before starting ${LABEL[target]}; Jade does not set ${names.length > 1 ? 'them' : 'it'} for you.`];
  return [`This file will hold ${names.join(', ')} as plain text. It stays in your home folder; do not share or commit it.`];
}


function jsonChange(c, mask) {
  const old = mask(mcp.jsonLines(c.old));
  const next = mcp.jsonLines(c.next);
  return { op: c.op, name: c.name, lines: mcp.diffLines(old, next) };
}

/**
 * items: [{id, lit, ref, masked, maskedRef, secretNames}] for enabled servers (only the ones for `targets`)
 * ctx: { targets: {claude,codex,kiro,api: bool}, applied: {..same..}, refs, items, managed(target), secrets[], paths:{codex,kiro}, run(cmd,args) }
 */
async function buildPlan(ctx) {
  const out = [];
  const mask = (lines) => lines.map((l) => mcp.maskText(l, ctx.secrets));
  for (const target of mcp.TARGETS) {
    const on = !!ctx.targets[target];
    const wasOn = !!ctx.applied[target];
    if (!on && !wasOn) continue;
    const items = on ? ctx.items : [];
    const base = { target, label: LABEL[target], mode: on ? 'apply' : 'remove', warnings: on ? secretWarning(ctx.items, target, ctx.refs) : [], changes: [], skipped: [], available: true, file: '' };
    let job = async () => ({ ok: true, managed: null, wrote: [], removed: [], notes: [] });
    if (target === 'api') {
      base.note = on ? `${ctx.items.length} server${ctx.items.length === 1 ? '' : 's'} will be passed to the Jade API backend when a session starts. No file changes.` : 'The Jade API backend will stop receiving MCP servers. No file changes.';
      out.push({ pub: base, job: async () => ({ ok: true, wrote: [], removed: [], notes: [] }) });
      continue;
    }
    try {
      if (target === 'codex') {
        const file = ctx.paths.codex;
        base.file = file;
        const old = readText(file);
        const desiredReal = {}; const desiredMasked = {};
        for (const it of items) { desiredReal[it.id] = mcp.codexBlock(it.lit, ctx.refs ? it.ref : null); desiredMasked[it.id] = mcp.codexBlock(it.masked, ctx.refs ? it.maskedRef : null); }
        const real = mcp.mergeToml(old, desiredReal);
        const shown = mcp.mergeToml(old, desiredMasked);
        base.skipped = real.skipped;
        base.changes = shown.changes.map((c) => ({ op: c.op, name: c.name, lines: mcp.diffLines(mask(c.old), c.next) }));
        base.changed = real.changed;
        base.note = real.changed ? `Only tables marked "${mcp.MARK}" change. A copy of the file is saved as config.toml.jade-bak first.` : 'Already up to date.';
        job = async () => {
          if (!real.changed) return { ok: true, wrote: [], removed: [], notes: ['Already up to date.'] };
          const backup = writeWithBackup(file, real.text);
          return { ok: true, wrote: [...real.added, ...real.updated], removed: real.removed, skipped: real.skipped, backup, notes: [] };
        };
      } else if (target === 'kiro') {
        const file = ctx.paths.kiro;
        base.file = file;
        const old = readText(file);
        const desiredReal = {}; const desiredMasked = {};
        for (const it of items) { desiredReal[it.id] = mcp.kiroEntry(ctx.refs ? it.ref : it.lit); desiredMasked[it.id] = mcp.kiroEntry(ctx.refs ? it.maskedRef : it.masked); }
        const prev = ctx.managed('kiro');
        const real = mcp.mergeJsonServers(old, desiredReal, prev);
        const shown = mcp.mergeJsonServers(old, desiredMasked, prev);
        base.skipped = real.skipped;
        base.changes = shown.changes.map((c) => jsonChange(c, mask));
        base.changed = real.changed;
        base.note = real.changed ? 'Only entries Jade added before are changed or removed. A copy of the file is saved as mcp.json.jade-bak first.' : 'Already up to date.';
        job = async () => {
          const backup = real.changed ? writeWithBackup(file, real.text) : '';
          return { ok: true, wrote: [...real.added, ...real.updated], removed: real.removed, skipped: real.skipped, backup, managed: real.managed, notes: [] };
        };
      } else {
        const r = await claudePlan(ctx, items, base);
        job = r.job;
      }
    } catch (e) {
      base.error = mcp.maskText(String(e.message || e), ctx.secrets);
      job = async () => ({ ok: false, error: base.error, wrote: [], removed: [] });
    }
    out.push({ pub: base, job });
  }
  return out;
}

async function claudePlan(ctx, items, base) {
  const probe = await ctx.run('claude', ['--version']).catch(() => null);
  if (!probe || probe.code !== 0) {
    base.available = false;
    base.note = 'The Claude Code command line (claude) was not found or could not be started, so nothing was written for Claude Code. Install it from code.claude.com and make sure `claude` runs in a terminal, then try again.';
    return { job: async () => ({ ok: false, error: 'The Claude Code CLI (claude) is not installed or not on PATH.', wrote: [], removed: [] }) };
  }
  const prev = ctx.managed('claude');
  const want = new Set(items.map((i) => i.id));
  const exists = {};
  for (const it of items) exists[it.id] = ((await ctx.run('claude', ['mcp', 'get', it.id]).catch(() => ({ code: 1 }))).code === 0);
  const ops = [];
  for (const n of prev) if (!want.has(n)) ops.push({ op: 'remove', name: n });
  for (const it of items) {
    if (exists[it.id] && !prev.includes(it.id)) { base.skipped.push({ name: it.id, reason: 'a Claude Code server with this name already exists and was not added by Jade' }); continue; }
    ops.push({ op: exists[it.id] ? 'update' : 'add', name: it.id, item: it });
  }
  base.changes = ops.map((o) => {
    const shownJson = o.item ? mcp.jsonLines(mcp.claudeJson(ctx.refs ? o.item.maskedRef : o.item.masked)) : [];
    return { op: o.op, name: o.name, lines: [{ t: ' ', s: o.op === 'remove' ? `claude mcp remove ${o.name} --scope user` : `claude mcp add-json ${o.name} '<json below>' --scope user` }, ...shownJson.map((s) => ({ t: o.op === 'remove' ? '-' : '+', s }))] };
  });
  base.changed = ops.length > 0;
  base.note = 'Jade runs the official `claude mcp` commands with --scope user. The JSON is passed as a command argument, so it is briefly visible to other programs on this computer.';
  const job = async () => {
    const res = { ok: true, wrote: [], removed: [], skipped: base.skipped, managed: prev.filter((n) => want.has(n)), notes: [], errors: [] };
    const fail = (name, r) => { res.ok = false; res.errors.push(`${name}: ${mcp.maskText((r.stderr || r.stdout || r.error || 'failed').toString().trim().slice(0, 300), ctx.secrets)}`); };
    for (const o of ops) {
      if (o.op === 'remove') {
        const r = await ctx.run('claude', ['mcp', 'remove', o.name, '--scope', 'user']).catch((e) => ({ code: 1, error: e.message }));
        if (r.code === 0) { res.removed.push(o.name); res.managed = res.managed.filter((n) => n !== o.name); } else fail(o.name, r);
        continue;
      }
      if (o.op === 'update') await ctx.run('claude', ['mcp', 'remove', o.name, '--scope', 'user']).catch(() => null);
      const json = JSON.stringify(mcp.claudeJson(ctx.refs ? o.item.ref : o.item.lit));
      const r = await ctx.run('claude', ['mcp', 'add-json', o.name, json, '--scope', 'user']).catch((e) => ({ code: 1, error: e.message }));
      if (r.code === 0) { res.wrote.push(o.name); if (!res.managed.includes(o.name)) res.managed.push(o.name); } else fail(o.name, r);
    }
    return res;
  };
  return { job };
}

/** Runs every job of a plan. Returns one result per target. */
async function runPlan(plan) {
  const out = [];
  for (const p of plan) {
    let r;
    try { r = await p.job(); } catch (e) { r = { ok: false, error: String(e.message || e), wrote: [], removed: [] }; }
    out.push({ target: p.pub.target, label: p.pub.label, ...r });
  }
  return out;
}

module.exports = { buildPlan, runPlan, writeWithBackup, LABEL };
