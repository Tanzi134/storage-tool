// Keeps link scans on disk, one result per source (a website, or the bucket's own text files).
// A new scan replaces only the sources it scanned, so earlier sites stay.
import { readFile, writeFile } from 'node:fs/promises';

const FILE = new URL('../scan.json', import.meta.url);

async function read() {
  try {
    return JSON.parse(await readFile(FILE, 'utf8'));
  } catch {
    return undefined;
  }
}

// The first version kept a single scan; turn it into per-source results.
function upgrade(saved) {
  if (saved.sources) return saved;
  const sources = {};
  for (const { source, pages } of saved.counts ?? []) sources[source] = { at: saved.at, pages, warnings: [], refs: {} };
  for (const [key, places] of Object.entries(saved.refs ?? {})) {
    for (const place of places) if (sources[place.source]) (sources[place.source].refs[key] ??= []).push(place);
  }
  return { listedAt: saved.listedAt, sources };
}

async function write(saved) {
  await writeFile(FILE, JSON.stringify(saved));
}

// `scan.sources` is [{ source, pages, warnings }] for what was just scanned.
export async function saveScan(listedAt, files, scan) {
  const old = await read();
  // Results of an older file list no longer fit and are dropped.
  const saved = old && old.listedAt === listedAt ? upgrade(old) : { listedAt, sources: {} };
  const at = new Date().toISOString();
  for (const { source, pages, warnings } of scan.sources) saved.sources[source] = { at, pages, warnings, refs: {} };
  for (const file of files) {
    for (const place of file.refs ?? []) {
      (saved.sources[place.source].refs[`${file.bucket}/${file.key}`] ??= []).push(place);
    }
  }
  await write(saved);
}

export async function removeSource(listedAt, source) {
  const old = await read();
  if (!old || old.listedAt !== listedAt) return;
  const saved = upgrade(old);
  delete saved.sources[source];
  await write(saved);
}

// Only valid for the same file list: after "Refresh" the old scans no longer fit.
export async function loadScan(listedAt) {
  const old = await read();
  if (!old || old.listedAt !== listedAt) return undefined;
  const saved = upgrade(old);
  const entries = Object.entries(saved.sources);
  if (!entries.length) return undefined;
  const refs = {};
  for (const [, { refs: own }] of entries) {
    for (const [key, places] of Object.entries(own)) (refs[key] ??= []).push(...places);
  }
  return {
    at: entries.map(([, s]) => s.at).sort().at(-1),
    counts: entries.map(([source, s]) => ({ source, pages: s.pages, at: s.at })),
    warnings: entries.flatMap(([, s]) => s.warnings ?? []),
    refs,
  };
}
