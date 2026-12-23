// Thumbnails, the preview window and the status icons.
import { useEffect, useRef, useState } from 'react';
import PdfThumb from './pdfThumb.jsx';

const IMAGE = /\.(jpe?g|png|gif|webp|avif|svg|bmp|ico)$/i;
const VIDEO = /\.(mp4|webm|mov|m4v|ogv)$/i;

export const kindOf = (key) => (IMAGE.test(key) ? 'image' : VIDEO.test(key) ? 'video' : 'file');

const PATHS = {
  link: <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />,
  unlink: <path d="M14.5 6.5l.5-.5a4 4 0 0 1 5.66 5.66l-1.5 1.5M9.5 17.5l-.5.5a4 4 0 0 1-5.66-5.66l1.5-1.5M4 4l16 16" />,
  copy: <path d="M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1zM16 5V4a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h1" />,
  question: <path d="M9 9a3 3 0 1 1 4.5 2.6c-1 .6-1.5 1.2-1.5 2.4M12 18h.01" />,
};

export function Icon({ name }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

// A video frame is only fetched once the card is near the screen.
function VideoFrame({ url }) {
  const box = useRef(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const watcher = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setNear(true);
        watcher.disconnect();
      }
    }, { rootMargin: '200px' });
    watcher.observe(box.current);
    return () => watcher.disconnect();
  }, []);
  return (
    <span className="frame" ref={box}>
      {near && <video src={`${url}#t=1`} preload="metadata" muted playsInline />}
      <span className="play">▶</span>
    </span>
  );
}

export function Preview({ f }) {
  const [failed, setFailed] = useState(false);
  const kind = kindOf(f.key);
  if (kind === 'video') return <VideoFrame url={f.url} />;
  if (/\.pdf$/i.test(f.key)) return <PdfThumb key={`${f.bucket}/${f.key}`} f={f} />;
  if (kind === 'image' && !failed) return <img src={f.url} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />;
  const name = f.key.split('/').pop();
  const extension = name.includes('.') ? name.split('.').pop().slice(0, 5) : 'file';
  return <span className={`tile ${extension.toLowerCase() === 'pdf' ? 'pdf' : ''}`}>{extension.toUpperCase()}</span>;
}

export function Modal({ f, onClose, children }) {
  const dialog = useRef(null);
  useEffect(() => { dialog.current.showModal(); }, []);
  return (
    // A click on the dimmed area hits the dialog element itself.
    <dialog ref={dialog} className="viewer" onClose={onClose} onClick={(e) => e.target === dialog.current && dialog.current.close()}>
      <div className="viewer-head">
        <b>{f.key.split('/').pop()}</b>
        <button onClick={() => dialog.current.close()}>Close ✕</button>
      </div>
      <div className="viewer-media">
        {kindOf(f.key) === 'video'
          ? <video src={f.url} controls autoPlay />
          : <img src={f.url} alt={f.key} />}
      </div>
      <div className="viewer-info">
        <p className="muted">{f.key}</p>
        {children}
        <p><a href={f.url} target="_blank" rel="noreferrer">Open in new tab</a></p>
      </div>
    </dialog>
  );
}
