// Keep the room (src/roomStructure.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KEEP_ROOM, withRoomKept, parseStructureCheck, structureNoteText, structureCheckRequest, STRUCTURE_CHECK_SCHEMA,
} from '../../src/roomStructure.js';

test('every whole-image instruction keeps the room, once', () => {
  assert.equal(withRoomKept('Style: Japandi.'), `Style: Japandi. ${KEEP_ROOM}`);
  assert.equal(withRoomKept('make the sofa green'), `make the sofa green. ${KEEP_ROOM}`);
  assert.equal(withRoomKept(''), '');
  assert.equal(withRoomKept('Style: Japandi.').split(KEEP_ROOM).length, 2);
});

test('Try again names what moved or went, and what was added', () => {
  const sent = withRoomKept('Style: Japandi.', [
    { part: 'the window on the left wall', change: 'is gone' },
    { part: 'the ceiling', change: 'is lower' },
    { part: 'a door on the back wall', change: 'was added' },
  ]);
  assert.match(sent, /In particular, keep the window on the left wall and the ceiling exactly as in the photo\./);
  assert.match(sent, /Do not add a door on the back wall\.$/);
});

test('the answer is cleaned: at most three, no markup, short', () => {
  const parsed = parseStructureCheck({
    changes: [
      { part: 'the <b>window</b>', change: 'is gone.' },
      { part: '', change: 'moved' },
      { part: 'the door', change: '' },
      { part: 'the ceiling', change: 'is lower' },
      { part: 'the wall', change: 'moved' },
      { part: 'the arch', change: 'is square' },
    ],
  });
  assert.equal(parsed.same, false);
  assert.deepEqual(parsed.changes, [
    { part: 'the b window /b', change: 'is gone' },
    { part: 'the ceiling', change: 'is lower' },
    { part: 'the wall', change: 'moved' },
  ]);
  assert.ok(parsed.changes.every((c) => c.part.length <= 80 && c.change.length <= 80));
});

test('only major changes reach the visitor; minor drift is dropped', () => {
  const parsed = parseStructureCheck({
    changes: [
      { part: 'the window on the left wall', change: 'is a little narrower', severity: 'minor' },
      { part: 'the door on the back wall', change: 'is gone', severity: 'major' },
    ],
  });
  assert.deepEqual(parsed.changes, [{ part: 'the door on the back wall', change: 'is gone' }]);
  assert.deepEqual(
    parseStructureCheck({ changes: [{ part: 'the soffit', change: 'is gone', severity: 'minor' }] }),
    { same: true, changes: [] },
  );
  assert.deepEqual(STRUCTURE_CHECK_SCHEMA.properties.changes.items.properties.severity.enum, ['major', 'minor']);
});

test('no changes, or nonsense, means the same room', () => {
  assert.deepEqual(parseStructureCheck({ changes: [] }), { same: true, changes: [] });
  assert.deepEqual(parseStructureCheck(null), { same: true, changes: [] });
  assert.deepEqual(parseStructureCheck({ changes: 'lots' }), { same: true, changes: [] });
});

test('the note reads as sentences', () => {
  assert.equal(
    structureNoteText([{ part: 'the window on the left wall', change: 'is gone' }, { part: 'the ceiling', change: 'is lower' }]),
    'The window on the left wall is gone. The ceiling is lower.',
  );
  assert.equal(structureNoteText([]), '');
});

test('the request carries what was asked, so it is not reported', () => {
  assert.match(structureCheckRequest('add a window  on the left'), /^The request that made the redesign: add a window on the left\n/);
  assert.equal(structureCheckRequest(''), 'List the changes to the room itself.');
  assert.deepEqual(STRUCTURE_CHECK_SCHEMA.required, ['changes']);
});
