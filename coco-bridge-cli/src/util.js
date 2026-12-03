'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { ethers } = require('ethers');

function parseArgs(argv) {
  const out = { command: null, args: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      out.args.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq >= 0) {
        out.flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          out.flags[key] = next;
          i++;
        } else {
          out.flags[key] = true;
        }
      }
    } else if (!out.command) {
      out.command = a;
    } else {
      out.args.push(a);
    }
  }
  return out;
}

function defaultDir() {
  return process.env.COCO_BRIDGE_DIR || path.join(os.homedir(), '.coco-bridge');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch (_) {}
}

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function writeJson(file, value, mode = 0o600) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode });
  try { fs.chmodSync(file, mode); } catch (_) {}
}

function configPath(dir) {
  return path.join(dir, 'config.json');
}

function keysPath(dir) {
  return path.join(dir, 'keys.enc.json');
}

function loadConfig(dir) {
  const cfg = readJson(configPath(dir));
  if (!cfg) throw new Error(`No config at ${configPath(dir)}. Run "coco-bridge init" first.`);
  return cfg;
}

function saveConfig(dir, cfg) {
  writeJson(configPath(dir), cfg);
}

function loadKeyBlob(dir) {
  const blob = readJson(keysPath(dir));
  if (!blob) throw new Error(`No encrypted keys at ${keysPath(dir)}. Run "coco-bridge init" first.`);
  return blob;
}

function saveKeyBlob(dir, blob) {
  writeJson(keysPath(dir), blob);
}

function promptHidden(label) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      return reject(new Error('Set COCO_BRIDGE_PASSWORD (non-interactive shell)'));
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let value = '';
    process.stdout.write(label);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          rl.close();
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false);
          stdin.pause();
          rl.close();
          reject(new Error('cancelled'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function getPassword(flags = {}) {
  if (flags.password) return String(flags.password);
  if (process.env.COCO_BRIDGE_PASSWORD) return String(process.env.COCO_BRIDGE_PASSWORD);
  return promptHidden('Keystore password: ');
}

function encryptKeys(keys, password) {
  if (!password || password.length < 8) throw new Error('Keystore password must be at least 8 characters');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(keys), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    version: 1,
    kdf: 'scrypt',
    cipher: 'aes-256-gcm',
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
    ciphertext: ciphertext.toString('hex'),
  };
}

function decryptKeys(blob, password) {
  if (!blob || blob.version !== 1) throw new Error('Unsupported keystore');
  const salt = Buffer.from(blob.salt, 'hex');
  const iv = Buffer.from(blob.iv, 'hex');
  const key = crypto.scryptSync(password, salt, 32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(Buffer.from(blob.tag, 'hex'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext, 'hex')),
    decipher.final(),
  ]);
  return JSON.parse(plaintext.toString('utf8'));
}

async function loadKeys(dir, flags) {
  const blob = loadKeyBlob(dir);
  const password = await getPassword(flags);
  return decryptKeys(blob, password);
}

function parseUnits(value, decimals, label) {
  const s = String(value == null ? '' : value).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`${label} must be a positive number`);
  const out = ethers.parseUnits(s, decimals);
  if (out <= 0n) throw new Error(`${label} must be greater than zero`);
  return out;
}

function hexUtf8(value) {
  return '0x' + Buffer.from(String(value), 'utf8').toString('hex');
}

function hexBytes(value) {
  return '0x' + Buffer.from(value).toString('hex');
}

function short(value) {
  const s = String(value || '');
  return s.length > 14 ? s.slice(0, 8) + '…' + s.slice(-4) : s;
}

function print(label, value) {
  console.log(`${label.padEnd(24)} ${value}`);
}

module.exports = {
  parseArgs,
  defaultDir,
  ensureDir,
  readJson,
  writeJson,
  configPath,
  keysPath,
  loadConfig,
  saveConfig,
  loadKeyBlob,
  saveKeyBlob,
  promptHidden,
  getPassword,
  encryptKeys,
  decryptKeys,
  loadKeys,
  parseUnits,
  hexUtf8,
  hexBytes,
  short,
  print,
};
