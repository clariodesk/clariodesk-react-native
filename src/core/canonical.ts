import { sha256 } from '@noble/hashes/sha256';

import { base64Encode, bytesToHex, utf8Encode } from './bytes';

/**
 * Canonical-string assembly for signed device requests.
 *
 * Mirrors the server and the Flutter SDK
 * (`lib/src/canonical.dart`) byte-for-byte. The order, the literal `\n`
 * separators, and the empty-string rule for missing fields are all part of the
 * wire contract — changing any of them breaks signature verification. Keep this
 * file in lock-step with those two.
 */

/** Hex-encoded SHA-256 of arbitrary bytes. */
export function sha256Hex(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

/**
 * Registration canonical (§4.1). Bound to the public key being registered so a
 * stolen challenge can't be replayed against a different keypair.
 *
 *   register-device\n<challengeBase64>\n<sha256hex(publicKeyDer)>
 */
export function challengeCanonical(args: {
  challengeBase64: string;
  devicePublicKeyDer: Uint8Array;
}): Uint8Array {
  const hash = sha256Hex(args.devicePublicKeyDer);
  return utf8Encode(`register-device\n${args.challengeBase64}\n${hash}`);
}

/**
 * Per-request canonical (§4.2). Six components joined by `\n`:
 *
 *   <METHOD>\n<pathAndQuery>\n<timestamp>\n<nonce>\n<contentType>\n<bodyHashHex>
 *
 * - `pathAndQuery` MUST be the raw path-and-query the server will see, exactly
 *   as bytes — no normalization, no query-param sorting.
 * - `contentType` is the empty string when the body is empty.
 * - `bodyHashHex` is the empty string for empty bodies, NOT sha256("").
 */
export function requestCanonical(args: {
  method: string;
  pathAndQuery: string;
  timestamp: string;
  nonce: string;
  contentType: string;
  bodyHashHex: string;
}): Uint8Array {
  return utf8Encode(
    [
      args.method,
      args.pathAndQuery,
      args.timestamp,
      args.nonce,
      args.contentType,
      args.bodyHashHex,
    ].join('\n'),
  );
}

/** Identity protocol v1 canonicalization. The identity epoch is deliberately
 * empty only on ordered identity-control transitions whose signed JSON body
 * carries `identityTransitionSeq`. */
export function requestCanonicalV2(args: {
  method: string;
  pathAndQuery: string;
  timestamp: string;
  nonce: string;
  contentType: string;
  bodyHashHex: string;
  identityEpoch: string;
}): Uint8Array {
  return utf8Encode(
    [
      'clariodesk-request-signature-v2',
      args.method,
      args.pathAndQuery,
      args.timestamp,
      args.nonce,
      args.contentType,
      args.bodyHashHex,
      '2',
      '1',
      args.identityEpoch,
    ].join('\n'),
  );
}

function base64Url(bytes: Uint8Array): string {
  return base64Encode(bytes).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/** RFC 7638 P-256 JWK thumbprint from a standard P-256 SPKI-DER key. */
export function p256JwkThumbprint(spkiDer: Uint8Array): string {
  if (spkiDer.length < 65 || spkiDer[spkiDer.length - 65] !== 0x04) {
    throw new Error('invalid P-256 SPKI public key');
  }
  const point = spkiDer.slice(spkiDer.length - 65);
  const x = base64Url(point.slice(1, 33));
  const y = base64Url(point.slice(33, 65));
  const canonicalJwk = `{"crv":"P-256","kty":"EC","x":"${x}","y":"${y}"}`;
  return base64Url(sha256(utf8Encode(canonicalJwk)));
}

/**
 * Proof-of-possession canonical for the device-key rotation flow.
 * Signed by the NEW private key; binds the rotation to a
 * specific device + the SHA-256 hex hash of the old public key. Not used by v1
 * but kept in lock-step with the server so a later rotate() needs no wire work.
 *
 *   rotate:<deviceId>:<oldPublicKeyHashHex>
 */
export function rotationCanonical(args: {
  deviceId: string;
  oldPublicKeyHashHex: string;
}): Uint8Array {
  return utf8Encode(`rotate:${args.deviceId}:${args.oldPublicKeyHashHex}`);
}
