'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const bin = path.resolve(__dirname, '..', 'bin', 'coco-bridge.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coco-bridge-smoke-'));

try {
  const help = execFileSync(process.execPath, [bin, 'help'], { encoding: 'utf8' });
  assert.match(help, /CoCo Bridge CLI/);

  execFileSync(process.execPath, [
    bin,
    'init',
    '--dir', dir,
    '--factory', '0x1111111111111111111111111111111111111111',
    '--platform-taxes', '0x2222222222222222222222222222222222222222',
    '--platform-expenses', '0x3333333333333333333333333333333333333333',
    '--platform-admin', '0x4444444444444444444444444444444444444444',
    '--name', 'Smoke Bridge',
  ], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { COCO_BRIDGE_PASSWORD: 'testpass123' }),
  });

  const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  const keys = JSON.parse(fs.readFileSync(path.join(dir, 'keys.enc.json'), 'utf8'));
  assert.equal(config.host.name, 'Smoke Bridge');
  assert.ok(config.host.cocoAddress);
  assert.ok(config.host.owner);
  assert.equal(keys.version, 1);
  assert.ok(keys.ciphertext);
  console.log('coco-bridge smoke test passed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
