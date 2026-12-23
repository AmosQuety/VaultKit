import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual, scrypt as scryptCb } from 'crypto';
import { promisify } from 'util';

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

export function md5Hex(input: Buffer): string {
  return createHash('md5').update(input).digest('hex');
}

export function randomToken(bytes = 24): string {
  return randomBytes(bytes).toString('base64url');
}

export function hmacHex(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Share-link passwords, hashed with scrypt from Node's standard library and stored
 * as `scrypt$<salt>$<hash>`. scrypt is a memory-hard password hash like bcrypt
 * (NFR3 asks for bcrypt-style server-side comparison) and needs no native module.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltB64, hashB64] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64url');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64url'), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * AES-256-GCM for secrets VaultKit must store (AuthHub client secrets, webhook secrets).
 * Format: `enc:v1:<iv>:<tag>:<ciphertext>` (base64url parts). Values without the
 * prefix are returned as-is so rows written before encryption existed keep working.
 */
export function createSecretBox(keyMaterial: string | undefined) {
  const key = keyMaterial ? deriveKey(keyMaterial) : null;
  return {
    enabled: key !== null,
    encrypt(plain: string): string {
      if (!key) return plain;
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `enc:v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${ct.toString('base64url')}`;
    },
    decrypt(stored: string): string {
      if (!stored.startsWith('enc:v1:')) return stored;
      if (!key) throw new Error('ENCRYPTION_KEY is required to read encrypted secrets');
      const [, , ivB64, tagB64, ctB64] = stored.split(':');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
      decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64url')), decipher.final()]).toString('utf8');
    }
  };
}
export type SecretBox = ReturnType<typeof createSecretBox>;

function deriveKey(material: string): Buffer {
  // A 64-char hex string is used directly; anything else is hashed to 32 bytes.
  if (/^[0-9a-fA-F]{64}$/.test(material)) return Buffer.from(material, 'hex');
  return createHash('sha256').update(material).digest();
}
