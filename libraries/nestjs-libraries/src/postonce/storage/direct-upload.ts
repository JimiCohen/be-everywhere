import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/** The smallest part a bucket takes, and the most parts one file may have: the browser cuts a file by the same two numbers (@uppy/aws-s3). */
const PART_BYTES = 5 * 1024 * 1024;
const MOST_PARTS = 10_000;

const signature = (organizationId: string, made: string) => {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is not set');
  const key = createHmac('sha256', secret).update('postonce:direct-upload:v1').digest();
  return createHmac('sha256', key).update(`${organizationId}/${made}`).digest('hex').slice(0, 32);
};

/**
 * D-230: the name of a file a browser sends straight to the bucket. It says how long the file is and is signed for
 * one workspace, so every later step knows both without anything being stored. The extension comes after it.
 */
export const directName = (organizationId: string, size: number): string => {
  const made = `${randomBytes(12).toString('hex')}-${size.toString(36)}`;
  return `${made}-${signature(organizationId, made)}`;
};

/** The announced length of a file this workspace began to send, or null when the name is not one of its own. */
export const directSize = (organizationId: string, key: unknown): number | null => {
  const [, made, size, given] = /^([0-9a-f]{24}-([0-9a-z]+))-([0-9a-f]{32})\.\w+$/.exec(typeof key === 'string' ? key : '') ?? [];
  if (!made || !timingSafeEqual(Buffer.from(given), Buffer.from(signature(organizationId, made)))) return null;
  return parseInt(size, 36);
};

/** How long this part of the file is, or null when the file has no such part. */
export const partLength = (size: number, part: number): number | null => {
  const each = Math.max(PART_BYTES, Math.ceil(size / MOST_PARTS));
  const parts = Math.ceil(size / each);
  if (!Number.isInteger(part) || part < 1 || part > parts) return null;
  return part < parts ? each : size - each * (parts - 1);
};
