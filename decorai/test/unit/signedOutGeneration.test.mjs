// Signed out, nobody generates unless pre-signup generations are switched on
// on purpose (server.js, the "Anonymous (pre-signup) generations" block).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('pre-signup generations default to none', () => {
  assert.match(read('server.js'), /const ANON_FREE_GENERATIONS = parseEnvInt\('ANON_FREE_GENERATIONS', 0\);/);
});

test('the example env and the Render blueprint keep them off', () => {
  assert.match(read('.env.example'), /^ANON_FREE_GENERATIONS=0$/m);
  assert.match(read('render.yaml'), /- key: ANON_FREE_GENERATIONS\n\s+value: "0"/);
});

test('a signed-out run is refused unless they are switched on', () => {
  const server = read('server.js');
  assert.match(server, /anonymousGenerationsEnabled = \(\) =>\s*ANON_FREE_GENERATIONS > 0 && !!ANON_DEVICE_SECRET/);
  assert.match(server, /if \(!anonymousGenerationsEnabled\(\) \|\| !ANON_ALLOWED_MODELS\.has\(requestedVersion\)\) \{\s*return res\.status\(401\)/);
});
