// Checks Apple's push key by signing in to both of Apple's push services with
// it, then stores it as the Worker secret APNS_KEY_JSON (README, ADR 0023).
//
//   node scripts/apns-key.mjs path/to/AuthKey_XXXXXXXXXX.p8 [dev] [prod]
//
// With no deployment named it only checks. Never prints the key, and nobody is
// woken: the push it offers Apple is for a phone that does not exist.
import { spawnSync } from 'node:child_process';
import { createPrivateKey, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:http2';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEAM_ID = 'S4N7BH57U6';
const TOPIC = 'za.co.dielys';
const SERVICES = {
  production: 'https://api.push.apple.com',
  sandbox: 'https://api.sandbox.push.apple.com',
};

function stop(message) {
  console.error(message);
  process.exit(1);
}

const [file, ...deployments] = process.argv.slice(2);
if (!file) stop('Usage: node scripts/apns-key.mjs path/to/AuthKey_XXXXXXXXXX.p8 [dev] [prod]');
const unknown = deployments.find((name) => name !== 'dev' && name !== 'prod');
if (unknown) stop(`${unknown} is not a deployment: dev or prod`);
if (!existsSync(file)) stop(`There is no file at ${file}`);
const keyId = basename(file).match(/^AuthKey_([A-Z0-9]{10})\b.*\.p8$/)?.[1];
if (!keyId) stop("Keep the name Apple gave the file, AuthKey_ and ten characters: it holds the key's id");

const pem = readFileSync(file, 'utf8').replace(/\r/g, '').trim();
let key;
try {
  key = createPrivateKey(pem);
} catch {
  stop('The file is not a whole .p8 key');
}

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const unsigned = `${encode({ alg: 'ES256', kid: keyId })}.${encode({
  iss: TEAM_ID,
  iat: Math.floor(Date.now() / 1000),
})}`;
const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
const token = `${unsigned}.${signature.toString('base64url')}`;

/** What Apple says to a push for a phone that does not exist. */
function ask(host) {
  return new Promise((resolve, reject) => {
    const session = connect(host);
    session.on('error', reject);
    session.setTimeout(15_000, () => session.destroy(new Error('no answer in 15 seconds')));
    const request = session.request({
      ':method': 'POST',
      ':path': `/3/device/${'0'.repeat(64)}`,
      authorization: `bearer ${token}`,
      'apns-topic': TOPIC,
      'apns-push-type': 'background',
      'apns-priority': '5',
    });
    let text = '';
    request.setEncoding('utf8');
    request.on('data', (part) => {
      text += part;
    });
    request.on('error', reject);
    request.on('end', () => {
      session.close();
      try {
        resolve(JSON.parse(text).reason);
      } catch {
        resolve(text || 'nothing');
      }
    });
    request.end(JSON.stringify({ aps: { 'content-available': 1 } }));
  });
}

for (const [name, host] of Object.entries(SERVICES)) {
  const reason = await ask(host).catch((error) => stop(`Could not reach Apple: ${error.message}`));
  // The phone is what it objects to, so the key itself was accepted.
  if (reason !== 'BadDeviceToken') stop(`Apple's ${name} service refused the key: ${reason}`);
  console.log(`Apple's ${name} service accepts the key`);
}

const server = fileURLToPath(new URL('../server/', import.meta.url));
for (const name of deployments) {
  const put = spawnSync(
    process.execPath,
    ['node_modules/wrangler/bin/wrangler.js', 'secret', 'put', 'APNS_KEY_JSON', '--env', name],
    {
      cwd: server,
      input: JSON.stringify({ team_id: TEAM_ID, key_id: keyId, private_key: `${pem}\n`, topic: TOPIC }),
      stdio: ['pipe', 'inherit', 'inherit'],
    },
  );
  if (put.status !== 0) stop(`The key was not stored on ${name}`);
  console.log(`Stored on ${name}`);
}
