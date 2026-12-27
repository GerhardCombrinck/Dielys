// Checks the App Store Connect key testflight-ios.yml signs with, by signing in
// to Apple with it, and writes it to a file when given a path.
//
//   ASC_KEY_ID=… ASC_ISSUER_ID=… ASC_KEY_P8=… node scripts/asc-key.mjs [file]
//
// Reads one thing from Apple (the app's entry) and changes nothing. Never prints
// the key. Apple answers a bad key with a bare 401 that names no reason, so what
// can be checked here is checked before asking.
import { createPrivateKey, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const BUNDLE_ID = 'za.co.dielys';

function stop(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

const { ASC_KEY_ID = '', ASC_ISSUER_ID = '', ASC_KEY_P8 = '' } = process.env;
const keyId = ASC_KEY_ID.trim();
const issuerId = ASC_ISSUER_ID.trim();
if (!/^[A-Z0-9]{10}$/.test(keyId)) stop('ASC_KEY_ID is not a key id: ten capitals and digits');
if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(issuerId)) {
  stop('ASC_ISSUER_ID is not an issuer id: a UUID, shown above the table of keys');
}

// Windows PowerShell puts a byte order mark in front of what it pipes and a
// carriage return behind it. Apple's tools then fail to read the key and report
// it as a failed sign-in.
const found = ASC_KEY_P8.replace(/\r/g, '').match(
  /-----BEGIN PRIVATE KEY-----\n[\s\S]+?\n-----END PRIVATE KEY-----/,
);
if (!found) stop('ASC_KEY_P8 is not the whole .p8 file, from its BEGIN line to its END line');
const pem = `${found[0]}\n`;
let key;
try {
  key = createPrivateKey(pem);
} catch {
  stop('ASC_KEY_P8 has the right first and last lines but is damaged in between');
}

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const unsigned = `${encode({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${encode({
  iss: issuerId,
  iat: now,
  exp: now + 300,
  aud: 'appstoreconnect-v1',
})}`;
const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
const answer = await fetch(
  `https://api.appstoreconnect.apple.com/v1/apps?filter[bundleId]=${BUNDLE_ID}`,
  { headers: { Authorization: `Bearer ${unsigned}.${signature.toString('base64url')}` } },
);
if (!answer.ok) {
  const detail = (await answer.json().catch(() => null))?.errors?.[0]?.detail ?? 'no reason given';
  stop(`App Store Connect refused the key (${answer.status}): ${detail}`);
}
if ((await answer.json()).data.length === 0) {
  stop(`the key works, but sees no app with the bundle id ${BUNDLE_ID}`);
}
console.log(`App Store Connect accepts the key, and it sees ${BUNDLE_ID}`);

const file = process.argv[2];
if (file) writeFileSync(file, pem, { mode: 0o600 });
