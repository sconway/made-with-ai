import test from 'node:test';
import assert from 'node:assert/strict';
import { reconstructLayout } from '../../src/planImport/reconstruct.js';

const box = (x, y, w, h) => [[x, y, x + w, y], [x + w, y, x + w, y + h], [x + w, y + h, x, y + h], [x, y + h, x, y]]
  .map(([x1, y1, x2, y2]) => ({ x1, y1, x2, y2, layer: '0', role: 'wall' }));
const drawing = (segments) => ({ segments, arcs: [], curves: [], inserts: [], texts: [{ x: 1, y: 1, text: 'LIVING', height: 0.75, layer: '0', role: 'text' }], units: { kind: 'ft', feetPerUnit: 1, confidence: 'high' } });
const names = { roomLabels: [{ index: 0, name: 'Living' }], explicitRoles: true };

test('a drawing whose lines all turn out not to be walls says so, and leaves nothing without a place', () => {
  // Two short lines a wall's width apart: taken for a wall at first, then dropped as a scrap.
  const scrap = [0, 0.4].map((y) => ({ x1: 0, y1: y, x2: 0.45, y2: y, layer: '0', role: 'wall' }));
  const { state, report } = reconstructLayout(drawing(scrap), names);
  assert.deepEqual(state, { corners: [], walls: [], labels: [], furniture: [] });
  assert.ok(report.warnings.some((w) => w.startsWith('No walls found')), JSON.stringify(report.warnings));
});

test('a room still comes through with its name', () => {
  const { state, report } = reconstructLayout(drawing([...box(-0.5, -0.5, 21, 16), ...box(0, 0, 20, 15)]), names);
  assert.equal(state.walls.length, 4);
  assert.deepEqual(state.labels.map((l) => [l.text, Number.isFinite(l.x), Number.isFinite(l.y)]), [['Living', true, true]]);
  assert.ok(!report.warnings.some((w) => w.startsWith('No walls found')));
});
