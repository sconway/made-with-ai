import test from 'node:test';
import assert from 'node:assert/strict';
import { feetPerPixel, fitsModel, longestSide } from '../../src/planDetails.js';

// Two rooms side by side, walls 10 px thick: 1000 × 500 px between the middles of the outer ones
const size = { width: 1200, height: 800 };
const wall = (x1, y1, x2, y2) => ({ x1, y1, x2, y2, thickness: 10, openings: [] });
const WALLS = [wall(100, 100, 1100, 100), wall(100, 600, 1100, 600), wall(100, 100, 100, 600), wall(1100, 100, 1100, 600), wall(500, 100, 500, 600)];
const across = (feet, x1, x2, y = 700) => ({ feet, x1: x1 / 1200, y1: y / 800, x2: x2 / 1200, y2: y / 800 });
const room = (x, y, w, h) => ({ name: 'Room', x: x / 1200, y: y / 800, across: w, down: h });
const read = (dimensions, rooms = []) => feetPerPixel({ dimensions, rooms }, WALLS, size);
const near = (value, wanted, by = 0.001) => assert.ok(value !== null && Math.abs(value / wanted - 1) < by, `${value} is about ${wanted}`);

test('a length is measured from wall to wall, though its ends are only about right', () => {
  near(read([across(50, 109, 1091)]), 50 / 990); // inside faces at 105 and 1095
  near(read([across(50, 97, 1107)]), 50 / 1000, 0.012);
});

test('one length that doesn’t fit the others is left out, and lengths that don’t agree say nothing', () => {
  near(read([across(50, 105, 1095), across(19.5, 105, 495), across(12, 505, 1095)]), 0.0505, 0.02);
  assert.equal(read([across(50, 105, 1095), across(90, 105, 1095), across(20, 105, 1095)]), null);
  assert.equal(read([]), null);
  assert.equal(read([across(5, 505, 600)]), null, 'one short length isn’t enough');
  assert.equal(read([{ feet: 50, x1: 0.1, y1: 0.1, x2: 0.8, y2: 0.8 }]), null, 'slanted');
});

test('the size written in a room gives the scale, whichever way round it’s written', () => {
  near(read([], [room(300, 300, 19.5, 24.5)]), 0.05);
  near(read([], [room(300, 300, 24.5, 19.5)]), 0.05);
  assert.equal(read([], [room(300, 300, 10, 40)]), null, 'not the shape of the room');
  assert.equal(read([], [room(50, 300, 20, 25)]), null, 'not in a room');
});

test('a picture is sent as large as the model sees it without shrinking it', () => {
  for (const [w, h] of [[800, 600], [600, 800], [1000, 1000], [3000, 500], [4032, 3024]]) {
    const longest = longestSide(w, h), by = longest / Math.max(w, h);
    assert.ok(fitsModel(Math.round(w * by), Math.round(h * by)), `${w} × ${h}`);
    assert.ok(longest > 1800);
  }
  assert.equal(fitsModel(2400, 2400), false);
});
