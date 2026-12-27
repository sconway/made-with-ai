/**
 * Reads what Apple has signed: purchases sent by the app, and the App Store's
 * notifications. Each carries its own certificates; it's genuine if they lead
 * to Apple's root below and are the kind Apple uses for App Store receipts.
 * The same checks as Apple's own library (app-store-server-library-node).
 *
 * Unit-tested in test/unit/storePurchases.test.mjs.
 */

import { X509Certificate, verify } from 'node:crypto';

/** Apple Root CA - G3, from https://www.apple.com/certificateauthority/. Valid until 2039. */
export const APPLE_ROOT = `-----BEGIN CERTIFICATE-----
MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwS
QXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9u
IEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcN
MTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBS
b290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9y
aXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49
AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtf
TjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517
IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySr
MA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gA
MGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4
at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM
6BgD56KyKA==
-----END CERTIFICATE-----`;

// What marks the certificates as App Store ones, as they're written inside:
// 1.2.840.113635.100.6.11.1 (the signer) and 1.2.840.113635.100.6.2.1 (who vouches for it).
const SIGNER = Buffer.from('060a2a864886f76364060b01', 'hex');
const VOUCHER = Buffer.from('060a2a864886f76364060201', 'hex');
const MAX_LENGTH = 100_000;

export class NotGenuineError extends Error {}

/** @returns {(jws: string) => object} what was signed; throws NotGenuineError */
export function createAppleVerifier({ root = APPLE_ROOT, now = Date.now } = {}) {
  const trusted = new X509Certificate(root);
  const issued = (cert, by) => cert.checkIssued(by) && cert.verify(by.publicKey);

  return (jws) => {
    try {
      if (typeof jws !== 'string' || jws.length > MAX_LENGTH) throw new Error('not a signed message');
      const parts = jws.split('.');
      if (parts.length !== 3) throw new Error('not a signed message');
      const [header, payload] = parts.slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url')));
      if (header.alg !== 'ES256' || header.x5c?.length !== 3) throw new Error('not signed the way Apple does');

      const [signer, voucher] = header.x5c.slice(0, 2).map((c) => new X509Certificate(Buffer.from(c, 'base64')));
      if (!voucher.ca || signer.ca || !issued(voucher, trusted) || !issued(signer, voucher)) throw new Error('not signed by Apple');
      if (!signer.raw.includes(SIGNER) || !voucher.raw.includes(VOUCHER)) throw new Error('not an App Store certificate');
      // Certificates are replaced every couple of years; what they signed stays true.
      const at = Number(payload.signedDate);
      if (!(at > 0) || at > now() + 5 * 60_000) throw new Error('no date, or one still to come');
      for (const cert of [signer, voucher, trusted]) {
        if (at < Date.parse(cert.validFrom) - 60_000 || at > Date.parse(cert.validTo) + 60_000) throw new Error('certificate out of date');
      }
      const ok = verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), { key: signer.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url'));
      if (!ok) throw new Error('wrong signature');
      return payload;
    } catch (err) {
      throw new NotGenuineError(err.message);
    }
  };
}
