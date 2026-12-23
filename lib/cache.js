// Keeps the last file list on disk, so it is fetched from Spaces only on "Refresh".
import { readFile, writeFile } from 'node:fs/promises';
import { config, listAll } from './spaces.js';

const FILE = new URL('../cache.json', import.meta.url);
let memory;
let running;

export async function getFiles(fresh = false) {
  const { region, buckets } = config();
  const id = `${region}:${buckets.join(',')}`;
  if (!fresh) {
    memory ??= await readFile(FILE, 'utf8').then(JSON.parse).catch(() => undefined);
    if (memory?.id === id) return memory;
  }
  // A second request during a listing waits for the same one.
  running ??= listAll()
    .then(async (files) => {
      memory = { id, buckets, listedAt: new Date().toISOString(), files };
      await writeFile(FILE, JSON.stringify(memory));
      return memory;
    })
    .finally(() => { running = undefined; });
  return running;
}
