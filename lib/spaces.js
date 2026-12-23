// Read-only access to DigitalOcean Spaces: only ListObjectsV2 and GetObject are used.
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { S3Client,ListObjectsV2Command, GetObjectCommand } from '@aws-sdk/client-s3';
import { pool, progress } from './pool.js';

// Read on every call, so saving .env takes effect without a restart.
function env() {
  try {
    const text = readFileSync(new URL('../.env', import.meta.url), 'utf8').replace(/^\uFEFF/, '');
    return parseEnv(text);
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

export function config() {
  const { SPACES_KEY, SPACES_SECRET, SPACES_REGION, SPACES_BUCKETS } = env();
  const missing = Object.entries({ SPACES_KEY, SPACES_SECRET, SPACES_REGION, SPACES_BUCKETS })
    .filter(([, value]) => !value?.trim())
    .map(([name]) => name);
  if (missing.length) throw new Error(`Missing in .env: ${missing.join(', ')}`);
  return {
    region: SPACES_REGION.trim(),
    buckets: SPACES_BUCKETS.split(',').map((b) => b.trim()).filter(Boolean),
    credentials: { accessKeyId: SPACES_KEY.trim(), secretAccessKey: SPACES_SECRET.trim() },
  };
}

function client({ region, credentials }) {
  return new S3Client({
    region: 'us-east-1', // Spaces picks the real region from the endpoint
    endpoint: `https://${region}.digitaloceanspaces.com`,
    credentials,
  });
}

export async function listAll() {
  const cfg = config();
  const s3 = client(cfg);
  const files = [];

  // Lists one prefix; with a delimiter it returns the sub-folders instead of their files.
  async function list(bucket, prefix, delimiter) {
    const folders = [];
    let token;
    do {
      const page = await s3.send(new ListObjectsV2Command({
        Bucket: bucket, Prefix: prefix, Delimiter: delimiter, ContinuationToken: token,
      }));
      for (const item of page.Contents ?? []) {
        if (item.Key.endsWith('/') && !item.Size) continue; // folder marker
        files.push({
          bucket,
          key: item.Key,
          size: item.Size ?? 0,
          modified: item.LastModified?.toISOString() ?? null,
          etag: item.ETag ?? '',
          url: `https://${bucket}.${cfg.region}.digitaloceanspaces.com/${item.Key.split('/').map(encodeURIComponent).join('/')}`,
        });
      }
      folders.push(...(page.CommonPrefixes ?? []).map((p) => p.Prefix));
      progress.text = `${files.length.toLocaleString('en-IN')} files listed…`;
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return folders;
  }

  for (const bucket of cfg.buckets) {
    // Split by folder (two levels) so that many folders can be listed together.
    const top = await list(bucket, undefined, '/');
    const deeper = [];
    await pool(top, 12, async (prefix) => deeper.push(...await list(bucket, prefix, '/')));
    await pool(deeper, 12, (prefix) => list(bucket, prefix));
  }
  return files;
}

let s3Reader;

// A file, or the byte range of it that was asked for, as a stream.
export async function readRange(bucket, key, range) {
  const cfg = config();
  if (!cfg.buckets.includes(bucket)) throw new Error('Unknown bucket');
  s3Reader ??= client(cfg);
  return s3Reader.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: range }));
}

export async function readText(bucket, key) {
  s3Reader ??= client(config());
  const result = await s3Reader.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return result.Body.transformToString();
}
