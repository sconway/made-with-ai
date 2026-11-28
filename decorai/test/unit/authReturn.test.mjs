// Coming back from Google, Apple or an emailed link (src/authReturn.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAuthReturnError, authReturnMessage, isFirstSignIn } from '../../src/authReturn.js';

test('an address without an error is left alone', () => {
  assert.equal(parseAuthReturnError('https://decorait.app/design'), null);
  assert.equal(parseAuthReturnError('https://decorait.app/#access_token=abc&refresh_token=def'), null);
  assert.equal(parseAuthReturnError('not a url'), null);
});

test('a cancelled provider screen: the error comes out of the query, other params stay', () => {
  const err = parseAuthReturnError('https://decorait.app/design?ref=ig&error=access_denied&error_code=access_denied&error_description=The+user+denied+access');
  assert.deepEqual(err, { code: 'access_denied', description: 'The user denied access', cleanUrl: '/design?ref=ig' });
});

test('an expired emailed link: the error comes out of the hash', () => {
  const err = parseAuthReturnError('https://decorait.app/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
  assert.equal(err.code, 'otp_expired');
  assert.equal(err.cleanUrl, '/');
});

test('each case gets a plain message', () => {
  assert.equal(authReturnMessage({ code: 'access_denied' }, 'google'), 'Google sign-in was cancelled. Try again, or use your email.');
  assert.equal(authReturnMessage({ code: 'server_error' }, 'apple'), 'Apple sign-in didn’t finish. Try again, or use your email.');
  assert.match(authReturnMessage({ code: 'otp_expired', description: 'Email link is invalid or has expired' }, null), /expired or was already used/);
  assert.equal(authReturnMessage({ code: 'unexpected_failure' }, null), 'Sign-in didn’t finish. Please try again.');
});

test('a first sign-in counts as a sign-up; a returning or linked account does not', () => {
  const t = '2026-11-28T10:00:00.000Z';
  assert.equal(isFirstSignIn({ created_at: t, last_sign_in_at: '2026-11-28T10:00:00.400Z' }), true);
  assert.equal(isFirstSignIn({ created_at: '2026-01-01T00:00:00Z', last_sign_in_at: t }), false);
  assert.equal(isFirstSignIn({ created_at: new Date().toISOString() }), true);
  assert.equal(isFirstSignIn({}), false);
});
