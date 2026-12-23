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

test('face avatars are used by the thinking row and answers, re-render on density change, and respect reduced motion', () => {
  assert.ok(/data-art|dataset\.art = 'avatar-face'/.test(SRC) && /resolution:/.test(SRC) && /jadeHalftone/.test(SRC));
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'features', 'thinking.js'), 'utf8').includes('jadeHalftone.face'));
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8').includes('jadeHalftone.face'));
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'features', 'thinking.css'), 'utf8');
  assert.ok(/prefers-reduced-motion[\s\S]*\.art\.face canvas \{ animation: none/.test(css));
  assert.ok(/data-motion="reduce"\] \.thinking \.art\.face canvas \{ animation: none/.test(css));
});
