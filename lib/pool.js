// Runs the worker over the items, a few at a time.
export async function pool(items, limit, worker) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await worker(items[next++]);
  }));
}

// What the server is doing right now, shown on the screen.
export const progress = { text: '' };
