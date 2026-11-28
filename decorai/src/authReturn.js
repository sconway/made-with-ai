/**
 * Coming back from Google, Apple or an emailed sign-in link.
 *
 * A sign-in that didn't finish comes back in the address: ?error=… from a
 * cancelled Google or Apple screen, #error=… from an emailed link that has
 * expired. main.js reads it as the page loads, takes it out of the address,
 * and reopens the sign-in sheet with one of these messages.
 *
 * Pure, so it is unit-tested in test/unit/authReturn.test.mjs.
 */

const ERROR_KEYS = ['error', 'error_code', 'error_description'];

/**
 * @param {string} href  the page's address
 * @returns {null | { code: string, description: string, cleanUrl: string }}
 *   null when the address carries no sign-in error; otherwise the error and
 *   the address without it (path, other query params, and the hash unless the
 *   error was in it), ready for history.replaceState.
 */
export function parseAuthReturnError(href) {
    let url;
    try {
        url = new URL(href);
    } catch (_) {
        return null;
    }
    const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
    const from = url.searchParams.has('error') ? url.searchParams : hash.has('error') ? hash : null;
    if (!from) return null;
    const code = from.get('error_code') || from.get('error') || '';
    const description = from.get('error_description') || '';
    ERROR_KEYS.forEach((k) => url.searchParams.delete(k));
    const keepHash = from === hash ? '' : url.hash;
    return { code, description, cleanUrl: url.pathname + url.search + keepHash };
}

/** What to tell the visitor. provider is 'google', 'apple' or null (an emailed link). */
export function authReturnMessage(err, provider) {
    const name = provider === 'apple' ? 'Apple' : provider === 'google' ? 'Google' : null;
    if (/expired|invalid/i.test(`${err?.code || ''} ${err?.description || ''}`)) {
        return 'That sign-in link has expired or was already used. Sign in again to continue.';
    }
    if (!name) return 'Sign-in didn’t finish. Please try again.';
    if (err?.code === 'access_denied') return `${name} sign-in was cancelled. Try again, or use your email.`;
    return `${name} sign-in didn’t finish. Try again, or use your email.`;
}

/**
 * Whether this sign-in made the account, so it counts as a sign-up. Supabase
 * stamps created_at and last_sign_in_at together on an account's first
 * sign-in; an account made earlier with email and now signing in with Google
 * has a last sign-in well after its creation.
 */
export function isFirstSignIn(user) {
    const created = Date.parse(user?.created_at || '');
    if (!Number.isFinite(created)) return false;
    const last = Date.parse(user?.last_sign_in_at || '');
    if (Number.isFinite(last)) return Math.abs(last - created) < 60 * 1000;
    return Date.now() - created < 10 * 60 * 1000;
}
