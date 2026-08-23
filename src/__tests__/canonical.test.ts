import { base64Decode, base64Encode, bytesToHex, utf8Decode, utf8Encode } from '../core/bytes';
import {
  challengeCanonical,
  p256JwkThumbprint,
  requestCanonical,
  requestCanonicalV2,
  rotationCanonical,
  sha256Hex,
} from '../core/canonical';

describe('bytes', () => {
  it('base64 encodes known vectors (matches btoa)', () => {
    expect(base64Encode(utf8Encode('hello'))).toBe('aGVsbG8=');
    expect(base64Encode(utf8Encode('hi'))).toBe('aGk=');
    expect(base64Encode(utf8Encode('a'))).toBe('YQ==');
    expect(base64Encode(new Uint8Array(0))).toBe('');
  });

  it('base64 round-trips arbitrary bytes', () => {
    for (const len of [0, 1, 2, 3, 16, 31, 32, 65, 91]) {
      const b = new Uint8Array(len);
      for (let i = 0; i < len; i++) b[i] = (i * 37 + 11) & 0xff;
      expect([...base64Decode(base64Encode(b))]).toEqual([...b]);
    }
  });

  it('bytesToHex is lowercase fixed-width', () => {
    expect(bytesToHex(new Uint8Array([0, 1, 15, 16, 255]))).toBe('00010f10ff');
  });
});

describe('sha256Hex', () => {
  it('matches the known "abc" vector', () => {
    expect(sha256Hex(utf8Encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('requestCanonical', () => {
  it('is exactly six fields joined by \\n (the wire contract)', () => {
    const bytes = requestCanonical({
      method: 'POST',
      pathAndQuery: '/v1/sdk/tickets',
      timestamp: '1700000000',
      nonce: 'bm9uY2U=',
      contentType: 'application/json',
      bodyHashHex: 'deadbeef',
    });
    expect(utf8Decode(bytes)).toBe(
      'POST\n/v1/sdk/tickets\n1700000000\nbm9uY2U=\napplication/json\ndeadbeef',
    );
  });

  it('uses empty strings for GET (no content-type, no body hash)', () => {
    const bytes = requestCanonical({
      method: 'GET',
      pathAndQuery: '/v1/sdk/tickets',
      timestamp: '42',
      nonce: 'n',
      contentType: '',
      bodyHashHex: '',
    });
    expect(utf8Decode(bytes)).toBe('GET\n/v1/sdk/tickets\n42\nn\n\n');
  });
});

describe('requestCanonicalV2', () => {
  it('binds the protocol versions and identity epoch', () => {
    expect(
      utf8Decode(
        requestCanonicalV2({
          method: 'GET',
          pathAndQuery: '/v1/sdk/tickets',
          timestamp: '42',
          nonce: 'n',
          contentType: '',
          bodyHashHex: '',
          identityEpoch: '7',
        }),
      ),
    ).toBe('clariodesk-request-signature-v2\nGET\n/v1/sdk/tickets\n42\nn\n\n\n2\n1\n7');
  });
});

describe('p256JwkThumbprint', () => {
  it('uses RFC 7638 canonical member order and unpadded base64url', () => {
    const spki = new Uint8Array(91);
    spki[26] = 0x04;
    for (let i = 27; i < spki.length; i++) spki[i] = i;
    expect(p256JwkThumbprint(spki)).toBe('R6ajRIemW1anQQ-mqz4LoJuW5cXykqZ7uS4LGcRPm4E');
  });
});

describe('challengeCanonical', () => {
  it('binds the challenge to the public-key hash', () => {
    const pub = utf8Encode('pretend-spki');
    const bytes = challengeCanonical({
      challengeBase64: 'Y2hhbA==',
      devicePublicKeyDer: pub,
    });
    expect(utf8Decode(bytes)).toBe(`register-device\nY2hhbA==\n${sha256Hex(pub)}`);
  });
});

describe('rotationCanonical', () => {
  it('formats rotate:<deviceId>:<oldHash>', () => {
    expect(utf8Decode(rotationCanonical({ deviceId: 'dev_1', oldPublicKeyHashHex: 'ab' }))).toBe(
      'rotate:dev_1:ab',
    );
  });
});
