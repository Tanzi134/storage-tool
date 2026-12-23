// Places where a link to a bucket file can live: websites, local folders, the bucket itself.
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readText } from './spaces.js';
import { pool, progress } from './pool.js';

const TEXT_FILE = /\.(html?|css|js|jsx|mjs|ts|tsx|json|xml|txt|csv|sql|php|py|md|svg|vue|ya?ml)$/i;
const MAX_LOCAL = 100 * 1024 * 1024;
const MAX_REMOTE = 5 * 1024 * 1024;

export async function crawl(startUrl, onText, warnings, maxPages = 500) {
  let start;
  try {
    start = new URL(/^https?:\/\//i.test(startUrl) ? startUrl : `https://${startUrl}`);
  } catch {
    warnings.push(`Invalid website address: ${startUrl}`);
    return 0;
  }
  const queue = [start.href];
  const seen = new Set(queue);
  let host = start.host;
  let read = 0;
  let failed = 0;
  const hashes = new Set();
  let tried = 0;

  for (let i = 0; i < queue.length && tried < maxPages; i++) {
    tried++;
    try {
      const res = await fetch(queue[i], { signal: AbortSignal.timeout(20000) });
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok || !/text|javascript|json|xml/i.test(type)) {
        // A 404 is a broken link on the site; it does not affect the scan.
        if (!res.ok && res.status !== 404) failed++;
        await res.body?.cancel();
        continue;
      }
      if (i === 0) host = new URL(res.url).host; // follow a www / https redirect
      else if (new URL(res.url).host !== host) continue;
      const body = await res.text();
      // Many sites answer every address with the same page (one app shell). Such a
      // copy adds nothing and its links only lead to more copies, so skip it.
      const hash = createHash('md5').update(body).digest('hex');
      if (hashes.has(hash)) continue;
      hashes.add(hash);
      read++;
      onText(body, res.url);
      for (const [, link] of body.matchAll(/(?:href|src)\s*=\s*["']([^"'#]+)/gi)) {
        let next;
        try { next = new URL(link.replace(/&amp;/g, '&'), res.url); } catch { continue; }
        if (next.host !== host || !/^https?:$/.test(next.protocol)) continue;
        if (/\.(jpe?g|png|gif|webp|avif|pdf|zip|mp4|mp3|woff2?|ttf|ico|docx?|xlsx?)$/i.test(next.pathname)) continue;
        if (!seen.has(next.href)) { seen.add(next.href); queue.push(next.href); }
      }
    } catch {
      failed++;
    }
  }
  if (!read) warnings.push(`${startUrl}: no page could be opened`);
  else if (failed) warnings.push(`${startUrl}: ${failed} pages were blocked or gave an error`);
  if (tried >= maxPages && tried < queue.length) warnings.push(`${startUrl}: ${maxPages} page limit reached, stopped`);
  return read;
}

export async function scanFolder(folder, onText, warnings) {
  let read = 0;
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (['node_modules', '.git'].includes(entry.name) || entry.name.startsWith('.env')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (TEXT_FILE.test(entry.name)) {
        if ((await stat(full)).size > MAX_LOCAL) {
          warnings.push(`${full}: file too large, not read`);
          continue;
        }
        onText(await readFile(full, 'utf8'), full);
        read++;
      }
    }
  }
  try {
    await walk(folder);
    if (!read) warnings.push(`${folder}: no code or text files found`);
  } catch (error) {
    warnings.push(`${folder}: ${error.code ?? error.message}`);
  }
  return read;
}

export async function scanBucket(files, onText, warnings) {
  let read = 0;
  let failed = 0;
  const texts = files.filter((f) => TEXT_FILE.test(f.key) && f.size <= MAX_REMOTE);
  await pool(texts, 16, async (file) => {
    try {
      onText(await readText(file.bucket, file.key), `bucket:${file.bucket}/${file.key}`, file);
      read++;
    } catch {
      failed++;
    }
    progress.text = `Text files in bucket: ${read + failed} / ${texts.length}`;
  });
  if (failed) warnings.push(`${failed} text files in the bucket could not be read`);
  return read;
}
