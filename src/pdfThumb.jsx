// Draws the first page of a PDF. pdf.js asks the local server for only the byte ranges
// it needs, so a very large PDF is not downloaded as a whole.
import { useEffect, useRef, useState } from 'react';

const done = new Map(); // address -> picture, so a page is drawn only once
// A few at a time. Large PDFs have their own single line, because one can take
// minutes and would otherwise hold up all the small ones.
const BIG = 50 * 1024 * 1024;
const lines = { small: { waiting: [], running: 0, limit: 3 }, big: { waiting: [], running: 0, limit: 1 } };

function inTurn(line, work) {
  return new Promise((resolve, reject) => {
    line.waiting.push(() => work().then(resolve, reject));
    next(line);
  });
}

function next(line) {
  if (line.running >= line.limit || !line.waiting.length) return;
  line.running++;
  line.waiting.shift()().finally(() => {
    line.running--;
    next(line);
  });
}

let library;
function pdfjs() {
  library ??= Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  });
  return library;
}

async function draw(url, seconds) {
  const { getDocument } = await pdfjs();
  const task = getDocument({ url, disableAutoFetch: true, disableStream: true, rangeChunkSize: 512 * 1024 });
  const timer = setTimeout(() => task.destroy(), seconds * 1000);
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 360 / page.getViewport({ scale: 1 }).width });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    // 'print' draws without waiting for animation frames, which stop in a background tab.
    await page.render({ canvas, viewport, intent: 'print' }).promise;
    return canvas.toDataURL('image/jpeg', 0.8);
  } finally {
    clearTimeout(timer);
    task.destroy();
  }
}

export default function PdfThumb({ f }) {
  const address = `/api/pdf?bucket=${encodeURIComponent(f.bucket)}&key=${encodeURIComponent(f.key)}`;
  const box = useRef(null);
  const [picture, setPicture] = useState(() => done.get(address));

  useEffect(() => {
    if (picture) return;
    let gone = false;
    const watcher = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      watcher.disconnect();
      inTurn(f.size > BIG ? lines.big : lines.small, async () => {
        if (gone) return;
        const drawn = await draw(address, f.size > BIG ? 180 : 60);
        done.set(address, drawn);
        if (!gone) setPicture(drawn);
      }).catch((error) => console.warn('PDF preview failed', f.key, error.message));
    }, { rootMargin: '200px' });
    watcher.observe(box.current);
    return () => {
      gone = true;
      watcher.disconnect();
    };
  }, []);

  // Until the page is drawn, or if it cannot be, the card says PDF.
  return (
    <span className="frame" ref={box}>
      {picture ? <img className="page" src={picture} alt="" /> : <span className="tile pdf">PDF</span>}
    </span>
  );
}
