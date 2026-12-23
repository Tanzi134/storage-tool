// Marks duplicates and, after a link scan, where each file is referenced.
import { createHash } from 'node:crypto';
import { buildMatcher } from './match.js';
import { crawl, scanBucket } from './sources.js';
import { pool, progress } from './pool.js';

const SITES_AT_ONCE = 12;

export function markDuplicates(files) {
  const groups = new Map();
  for (const file of files) {
    if (!file.size || !file.etag) continue;
    const id = `${file.size}:${file.etag}`;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(file);
  }
  let number = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    number++;
    for (const file of group) file.duplicate = number;
  }
  return files;
}

export async function scanLinks(files, { websites = [], bucket = true, maxPages = 5000 }) {
  const match = buildMatcher([...new Set(files.map((f) => f.key))]);
  const refs = new Map(); // key -> Map of places

  // Many pages are identical (one app shell for every address), so match each text once.
  const byText = new Map();
  const collector = (label) => (text, where, ownFile) => {
    const id = createHash('md5').update(text).digest('hex');
    let found = byText.get(id);
    if (!found) {
      found = match(text);
      byText.set(id, found);
    }
    for (const [key, exact] of found) {
      if (ownFile && ownFile.key === key) continue; // a file does not use itself
      if (!refs.has(key)) refs.set(key, new Map());
      const places = refs.get(key);
      // Limit per source and kind, so weak matches cannot push the sure ones out.
      if ([...places.values()].filter((p) => p.source === label && p.exact === exact).length < 10) places.set(`${label}|${where}`, { source: label, where, exact });
    }
  };

  // Several sites at once; the pages of one site are read one after the other.
  let done = 0;
  let pages = 0;
  const update = () => { progress.text = `Sites: ${done} / ${websites.length} done, ${pages} pages read`; };
  const results = new Array(websites.length);
  const siteWarnings = new Array(websites.length);
  await pool(websites.map((site, index) => ({ site, index })), SITES_AT_ONCE, async ({ site, index }) => {
    const collect = collector(site);
    const own = [];
    const read = await crawl(site, (text, where) => {
      collect(text, where);
      if (++pages % 20 === 0) update();
    }, own, maxPages);
    results[index] = { source: site, pages: read };
    siteWarnings[index] = own;
    done++;
    update();
  });
  const sources = results.map((r, index) => ({ ...r, warnings: siteWarnings[index] }));

  if (bucket) {
    const own = [];
    sources.push({ source: 'bucket', pages: await scanBucket(files, collector('bucket'), own), warnings: own });
  }

  for (const file of files) file.refs = [...(refs.get(file.key)?.values() ?? [])];
  return { sources };
}
