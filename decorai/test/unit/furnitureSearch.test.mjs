// Finding furniture by what people call it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OTHER_NAMES, searchFurniture } from '../../src/furnitureSearch.js';
import { FURNITURE_SETS } from '../../src/furnitureSets.js';

const source = readFileSync(new URL('../../src/floorPlanEditor.js', import.meta.url), 'utf8');
const library = new Function(`return [${source.match(/const furnitureLibrary = \[([\s\S]*?)\n {4}\];/)[1]}]`)();
const find = (query) => searchFurniture(query, library, FURNITURE_SETS), ids = (query) => find(query).pieces.map((f) => f.id);

test('every piece has other names, and there are none for what isn’t in the list', () => {
  assert.deepEqual(Object.keys(OTHER_NAMES).sort(), library.map((f) => f.id).sort());
});

test('every piece is found by its name and by each of its other names', () => {
  for (const { id, name } of library) for (const word of [name, ...OTHER_NAMES[id].split(', ')]) assert.ok(ids(word).includes(id), `${id} by "${word}"`);
});

test('what people call things finds them first', () => {
  for (const [query, id] of Object.entries({
    couch: 'sofa', settee: 'sofa', fridge: 'fridge', cooker: 'stove', hob: 'stove', 'bedside table': 'nightstand', 'chest of drawers': 'dresser', sideboard: 'buffet', cot: 'crib', loo: 'toilet', wc: 'toilet',
    bookcase: 'bookshelf', 'single bed': 'twin-bed', worktop: 'counter', larder: 'pantry', 'washing machine': 'washer', 'tumble dryer': 'dryer', 'meeting table': 'conference-table', telly: 'tv-stand', footstool: 'ottoman', 'standard lamp': 'floor-lamp',
    'arm chair': 'armchair', 'night stand': 'nightstand', 'love seat': 'loveseat', tvstand: 'tv-stand', 'bath tub': 'bathtub', couches: 'sofa', shelves: 'bookshelf', benches: 'bench', COUCH: 'sofa', 'l-shaped sofa': 'sectional', 'table coffee': 'coffee-table',
  })) assert.equal(ids(query)[0], id, query);
});

test('its own name comes before another name, and that before the room it’s for', () => {
  const beds = ids('bed');
  assert.deepEqual(beds.slice(0, 5).sort(), ['bunk-bed', 'full-bed', 'king-bed', 'queen-bed', 'twin-bed']);
  assert.ok(beds.indexOf('nightstand') > 4 && beds.indexOf('wardrobe') > beds.indexOf('crib'));
  assert.equal(ids('table').indexOf('nightstand') > ids('table').indexOf('conference-table'), true);
  assert.deepEqual(ids('chairs').slice(0, 4), ['dining-chair', 'dining-set', 'office-chair', 'armchair']);
});

test('sets are found by what’s in them, called anything', () => {
  assert.deepEqual(find('couch').sets.map((s) => s.id), ['set-seating', 'set-tv']);
  assert.deepEqual(find('fridge').sets.map((s) => s.id), ['set-kitchen']);
});

test('nothing typed is everything as it’s listed, and nonsense is nothing', () => {
  for (const blank of ['', '  ']) { assert.deepEqual(find(blank).pieces, library); assert.deepEqual(find(blank).sets, FURNITURE_SETS); }
  assert.deepEqual(ids('loo'), ['toilet']); // not the floor plant
  assert.deepEqual(ids('dining chair'), ['dining-chair', 'dining-set']); // not a bar stool
  for (const none of ['zebra', 'sofa zebra', '???']) assert.deepEqual([find(none).pieces, find(none).sets], [[], []], none);
});
