'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { faceGrid, dprOf, FACE_CROP } = require('../renderer/halftone.js');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'halftone.js'), 'utf8');

test('faceGrid gives a square grid of fine cells that fills the box', () => {
  const g = faceGrid(40, 2);
  assert.deepEqual(g, { cols: 20, rows: 20, cell: 2 });
  assert.equal(faceGrid(40).cols, 20);
  assert.equal(faceGrid(1, 2).cols, 4);
  const odd = faceGrid(41, 2);
  assert.equal(Math.round(odd.cols * odd.cell), 41);
});

test('dprOf clamps the density to 1..2', () => {
  assert.equal(dprOf(undefined), 1);
  assert.equal(dprOf(0.5), 1);
  assert.equal(dprOf(1.5), 1.5);
  assert.equal(dprOf(3), 2);
});

test('the face crop is square and inside the 600x800 art', () => {
  assert.ok(FACE_CROP.x >= 0 && FACE_CROP.y >= 0 && FACE_CROP.x + FACE_CROP.size <= 600 && FACE_CROP.y + FACE_CROP.size <= 800);
});

const R = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('the avatar art is a friendly gem: no eyes, no red, crop centred on it', () => {
  const svg = fs.readFileSync(path.join(__dirname, '..', '..', 'site', 'jade-avatar.svg'), 'utf8');
  assert.ok(!/ff3a1e|ff2a14|ff6a3d|<ellipse|hood/i.test(svg));
  assert.ok(/viewBox="0 0 600 800"/.test(svg));
  assert.equal(FACE_CROP.x + FACE_CROP.size / 2, 300);
  assert.equal(FACE_CROP.y + FACE_CROP.size / 2, 400);
});

test('regression: a saved session never shows an unsized avatar image', () => {
  // The old-session view built <img class="avatar"> and only .thinking .avatar had a size, so the 600x800 SVG filled the chat.
  const app = R('renderer', 'app.js');
  const body = app.slice(app.indexOf('function transcriptNodes'), app.indexOf('function showLive'));
  assert.ok(body.includes('jadeHalftone.face'));
  const css = R('renderer', 'styles.css');
  assert.match(css, /^\.avatar \{[^}]*width: 40px; height: 40px/m);
  assert.match(css, /\.msg-jade > \.avatar \{ position: absolute/);
  assert.match(R('renderer', 'features', 'thinking.css'), /\.thinking \.avatar \{ width: 40px; height: 40px/);
});

test('face avatars are used by the thinking row and answers, re-render on density change, and respect reduced motion', () => {
  assert.ok(/data-art|dataset\.art = 'avatar-face'/.test(SRC) && /resolution:/.test(SRC) && /jadeHalftone/.test(SRC));
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'features', 'thinking.js'), 'utf8').includes('jadeHalftone.face'));
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8').includes('jadeHalftone.face'));
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'features', 'thinking.css'), 'utf8');
  assert.ok(/prefers-reduced-motion[\s\S]*\.art\.face canvas \{ animation: none/.test(css));
  assert.ok(/data-motion="reduce"\] \.thinking \.art\.face canvas \{ animation: none/.test(css));
});
