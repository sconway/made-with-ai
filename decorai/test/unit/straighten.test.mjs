import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findTilt, offLevel } from '../../src/straighten.js';

/** Numbers that look random and are the same every time. */
const dice = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const HOME = [[-300, -200, 300, -200], [300, -200, 300, 200], [300, 200, -300, 200], [-300, 200, -300, -200], [50, -200, 50, 200], [50, 20, 300, 20]];

/** A picture of walls (from the middle), turned clockwise; `grain` and `shade` are what a phone's camera adds. */
function photo(walls, degrees, { width = 900, height = 700, thick = 6, grain = 0, shade = 0, ink = 30 } = {}) {
  const cos = Math.cos(degrees * Math.PI / 180), sin = Math.sin(degrees * Math.PI / 180), roll = dice(7);
  const lines = walls.map(([a, b, c, d]) => [a * cos - b * sin, a * sin + b * cos, c * cos - d * sin, c * sin + d * cos]);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const px = x - width / 2, py = y - height / 2;
    let near = Infinity;
    for (const [a, b, c, d] of lines) {
      const l = (c - a) ** 2 + (d - b) ** 2, t = Math.max(0, Math.min(1, ((px - a) * (c - a) + (py - b) * (d - b)) / l));
      near = Math.min(near, Math.hypot(px - a - t * (c - a), py - b - t * (d - b)));
    }
    const dark = Math.max(0, Math.min(1, thick / 2 + 0.5 - near)), paper = 245 - shade * (x / width + y / height) / 2;
    data.fill(paper + (ink - paper) * dark + (roll() - 0.5) * grain, (y * width + x) * 4, (y * width + x) * 4 + 3);
    data[(y * width + x) * 4 + 3] = 255;
  }
  return { data, width, height };
}
const close = (got, want, by = 0.08) => assert.ok(got !== null && Math.abs(got - want) < by, `${got}, not ${want}`);

test('the tilt of a plan is found to a tenth of a degree, either way', () => {
  for (const degrees of [0, 0.4, 2.37, -7.8, 21, -38]) close(findTilt(photo(HOME, degrees)), degrees);
});

test('it holds up to a phone photo: grain, a shadow and faint lines', () => {
  close(findTilt(photo(HOME, 3.3, { grain: 40, shade: 120 })), 3.3);
  close(findTilt(photo(HOME, -5.1, { ink: 140, thick: 2, grain: 15 })), -5.1);
});

test('one angled wall doesn’t sway a plan that’s otherwise square', () => {
  close(findTilt(photo([...HOME, [-300, -200, -100, 0], [-100, 0, 50, 200]], 4)), 4);
});

test('a sideways plan is straight as it stands: only the odd degrees count', () => {
  close(findTilt(photo(HOME, 92)), 2);
  assert.equal(offLevel(92), 2);
  assert.equal(offLevel(-178), 2);
  assert.equal(offLevel(88), -2);
});

test('a picture with no straight lines gives no answer', () => {
  assert.equal(findTilt(photo([], 0)), null);
  assert.equal(findTilt(photo([], 0, { grain: 120 })), null);
  const roll = dice(3), dots = Array.from({ length: 60 }, () => { const x = roll() * 800 - 400, y = roll() * 600 - 300; return [x, y, x + 0.1, y]; });
  assert.equal(findTilt(photo(dots, 0, { thick: 24 })), null);
});
