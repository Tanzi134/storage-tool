import { useEffect, useMemo, useState } from 'react';
import { Icon, Modal, Preview, kindOf } from './media.jsx';

const PAGE = 100;

// A sure link: the full path, or a file name that no other file shares.
const sure = (f) => f.refs?.some((r) => r.exact);

function size(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = bytes ? Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 4) : 0;
  return `${(bytes / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
}

const number = (n) => n.toLocaleString('en-IN');
const total = (files) => files.reduce((sum, f) => sum + f.size, 0);
const lines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);
const when = (iso) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

// Folder of a file, `level` folders deep (1 = main folder, 2 = its sub-folder).
const folderAt = (f, level) => {
  const parts = f.key.split('/');
  if (parts.length === 1) return `${f.bucket}/(root)`;
  return `${f.bucket}/${parts.slice(0, Math.min(level, parts.length - 1)).join('/')}`;
};

// Two-level folder of a file, like data/example.com/.
const subFolder = (f) => {
  const parts = f.key.split('/');
  return parts.length > 2 ? `${parts[0]}/${parts[1]}/` : null;
};

// A pasted file link is searched by its path inside the bucket.
function searchText(input) {
  const text = input.trim();
  if (!/^https?:\/\//i.test(text)) return text.toLowerCase();
  try {
    return decodeURIComponent(new URL(text).pathname.slice(1)).toLowerCase();
  } catch {
    return text.toLowerCase();
  }
}

function saved(name) {
  return localStorage.getItem(name) ?? '';
}

function downloadCsv(files) {
  // A leading = + - @ would be run as a formula by Excel.
  const cell = (v) => `"${String(v).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
  const rows = [['bucket', 'file', 'bytes', 'modified', 'duplicate_group', 'used_in', 'url']].concat(
    files.map((f) => [f.bucket, f.key, f.size, f.modified, f.duplicate ?? '', f.refs ? f.refs.map((r) => r.where).join(' ; ') : 'not scanned', f.url]),
  );
  const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'storage-report.csv';
  link.click();
  URL.revokeObjectURL(link.href);
}

function Stat({ tone, label, value, note, share }) {
  return (
    <div className={`stat ${tone}`}>
      <span className="label">{label}</span>
      <b>{value}</b>
      <span className="note">{note}</span>
      {share !== undefined && <div className="meter"><i style={{ width: `${Math.min(share, 100)}%` }} /></div>}
    </div>
  );
}

// What to do with one copy of a duplicate file.
function CopyStatus({ f, group }) {
  if (sure(f)) return <span className="badge green" title="A scanned site links to this copy">Keep: linked</span>;
  if (group.linked) return <span className="badge amber" title="Another copy is linked, but a site you did not scan may still use this one">Unlinked, another copy is linked</span>;
  return <span className="badge gray" title="No copy of this file is linked in the scanned sites">No copy is linked</span>;
}

// Small round icons: linked, name match only, no link, duplicate.
function StatusIcons({ f, group }) {
  return (
    <span className="status-icons">
      {f.refs && sure(f) && <span className="dot green" title={`Link found (${f.refs.length} places)`}><Icon name="link" /></span>}
      {f.refs && !sure(f) && f.refs.length > 0 && <span className="dot amber" title="Name match only"><Icon name="question" /></span>}
      {f.refs && !f.refs.length && <span className="dot red" title="No link found"><Icon name="unlink" /></span>}
      {f.duplicate && <span className="dot violet" title={`Duplicate #${f.duplicate}, ${group.copies} copies`}><Icon name="copy" /></span>}
    </span>
  );
}

function UsedIn({ f }) {
  if (!f.refs) return <span className="muted">Not scanned</span>;
  if (!f.refs.length) return <span className="badge red" title="Not found in the scanned sites">No link found</span>;
  const kind = sure(f) ? 'green' : 'amber';
  const text = sure(f) ? 'Linked' : 'Name match only';
  return (
    <details className="places">
      <summary><span className={`badge ${kind}`}>{text} · {f.refs.length}</span></summary>
      {!sure(f) && <p className="muted">Many files share this name, so it is not sure which one is linked.</p>}
      {f.refs.map((r) => <div key={r.source + r.where}>{r.where}</div>)}
    </details>
  );
}

export default function App() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [websites, setWebsites] = useState(() => saved('websites'));
  const [bucketScan, setBucketScan] = useState(true);
  const [view, setView] = useState('all');
  const [folder, setFolder] = useState('');
  const [level, setLevel] = useState(1);
  const [source, setSource] = useState('');
  const [sub, setSub] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [layout, setLayout] = useState(() => saved('layout') || 'thumbs');
  const [open, setOpen] = useState(null);

  async function load(url, options, message) {
    setBusy(message);
    setError('');
    try {
      const res = await fetch(url, options);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setData(json);
      setSource('');
      setSub('');
      if (!json.scan) setView('all');
      setPage(0);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  const refresh = () => load('/api/files?fresh=1', undefined, 'Fetching a new list from Spaces…');
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // The scan runs on the server; wait here until it is finished, then load the result.
  async function waitForScan() {
    setBusy('Scanning for links. This can take a long time, you can keep this page open.');
    for (;;) {
      await sleep(1500);
      const job = await fetch('/api/job').then((r) => r.json());
      if (!job.state) {
        setBusy('');
        setError('The tool is running old code. Press Ctrl+C in its terminal, run npm start again, then reload this page.');
        return;
      }
      if (job.state === 'done') break;
      if (job.state === 'error') {
        setBusy('');
        setError(job.error);
        return;
      }
    }
    await load('/api/files', undefined, 'Loading the result…');
  }

  useEffect(() => {
    // After a page reload, a scan may still be running.
    fetch('/api/job').then((r) => r.json()).then((job) => (
      job.state === 'running' ? waitForScan() : load('/api/files', undefined, 'Loading the file list…')
    ));
  }, []);

  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!busy) { setStatus(''); return; }
    const timer = setInterval(() => {
      fetch('/api/progress').then((r) => r.json()).then((p) => setStatus(p.text)).catch(() => {});
    }, 1000);
    return () => clearInterval(timer);
  }, [busy]);

  async function scan() {
    localStorage.setItem('websites', websites);
    setError('');
    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ websites: lines(websites), bucket: bucketScan }),
    });
    if (!res.ok && res.status !== 409) {
      setError((await res.json()).error);
      return;
    }
    await waitForScan();
  }

  async function removeScan(source) {
    const res = await fetch('/api/scan/remove', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source }),
    });
    if (!res.ok) return setError((await res.json()).error);
    await load('/api/files', undefined, 'Loading the result…');
  }

  const files = data?.files ?? [];
  const scanned = Boolean(data?.scan);
  const unused = scanned ? files.filter((f) => !f.refs.length) : [];
  const duplicates = files.filter((f) => f.duplicate);
  // Space freed if one copy of every group is kept.
  const extra = total(duplicates) - total([...new Map(duplicates.map((f) => [f.duplicate, f])).values()]);
  const totalBytes = total(files);

  const counts = useMemo(() => ({
    all: files.length,
    used: scanned ? files.filter(sure).length : 0,
    weak: scanned ? files.filter((f) => f.refs.length && !sure(f)).length : 0,
    unused: unused.length,
    duplicate: duplicates.length,
  }), [data]);

  const folderRows = useMemo(() => {
    const map = new Map();
    for (const f of files) {
      const name = folderAt(f, level);
      const row = map.get(name) ?? { name, count: 0, bytes: 0 };
      row.count++;
      row.bytes += f.size;
      map.set(name, row);
    }
    return [...map.values()].sort((a, b) => b.bytes - a.bytes);
  }, [files, level]);

  // How many folders there are at each level.
  const folderCounts = useMemo(() => [1, 2].map((n) => new Set(files.map((f) => folderAt(f, n))).size), [files]);

  // Folders that hold files with no link, biggest first.
  // Folders that hold at least one file the scanned sites really link to.
  // Only links from the websites count here: a stray name match inside some HTML file stored
  // in the bucket (like A.pdf) must not pull a whole folder into the scanned sites.
  const linkedFolders = useMemo(
    // A very short name (B.pdf, Pune.pdf) is too easy to meet by chance, so it does not count.
    () => new Set(files.filter((f) => f.key.split('/').pop().replace(/\.[^.]*$/, '').length >= 8 && f.refs?.some((r) => r.exact && r.source !== 'bucket')).map(subFolder).filter(Boolean)),
    [data],
  );

  // Folders of the scanned sites that hold files with no link, biggest first.
  const unusedFolders = useMemo(() => {
    const map = new Map();
    for (const f of unused) {
      const name = subFolder(f);
      if (name && linkedFolders.has(name)) map.set(name, (map.get(name) ?? 0) + f.size);
    }
    return [...map].sort((a, b) => b[1] - a[1]);
  }, [data]);

  // Per duplicate group: how many copies there are and how many a scanned site links to.
  const groups = useMemo(() => {
    const map = new Map();
    for (const f of duplicates) {
      const g = map.get(f.duplicate) ?? { copies: 0, linked: 0, scoped: false };
      g.copies++;
      if (sure(f)) g.linked++;
      // The group touches a scanned site if any copy sits in one of its folders.
      if (linkedFolders.has(subFolder(f))) g.scoped = true;
      map.set(f.duplicate, g);
    }
    return map;
  }, [data, linkedFolders]);

  // Copies nobody links to, while another copy of the same file is linked.
  const spare = useMemo(
    () => (scanned ? duplicates.filter((f) => !sure(f) && groups.get(f.duplicate).linked > 0) : []),
    [data, groups],
  );

  const scopedUnused = useMemo(() => unused.filter((f) => linkedFolders.has(subFolder(f))), [data, linkedFolders]);

  // The numbers on the icons and tabs are the numbers of files each one opens.
  const badges = {
    ...counts,
    unused: scopedUnused.length,
    duplicate: scanned ? duplicates.filter((f) => groups.get(f.duplicate).scoped).length : duplicates.length,
  };

  const shown = useMemo(() => {
    const q = searchText(search);
    const inChoice = (f) => {
      if (view === 'duplicate') return !scanned || sub === '*' || groups.get(f.duplicate).scoped;
      if (view === 'unused') return sub === '*' || (sub ? subFolder(f) === sub : linkedFolders.has(subFolder(f)));
      return !source || f.refs?.some((r) => r.source === source && (view === 'weak' || r.exact));
    };
    const base = view === 'unused' ? unused : view === 'used' ? files.filter(sure) : view === 'weak' ? files.filter((f) => f.refs?.length && !sure(f)) : view === 'duplicate' ? duplicates : files;
    return base
      .filter((f) => (!folder || folderAt(f, level) === folder) && inChoice(f) && f.key.toLowerCase().includes(q))
      .sort((a, b) => (view === 'duplicate' ? b.size - a.size || a.duplicate - b.duplicate : b.size - a.size));
  }, [data, view, folder, level, source, sub, search, linkedFolders, groups]);

  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const choose = (setter) => (value) => { setter(value); setPage(0); };
  const maxFolder = folderRows[0]?.bytes || 1;
  const showView = (id) => {
    choose(setView)(id);
    setSub('');
    if (id !== 'used' && id !== 'weak') setSource('');
  };
  const jumpTo = (id) => {
    showView(id);
    setFolder('');
    setSearch('');
    document.getElementById('files').scrollIntoView({ behavior: 'smooth' });
  };
  const chooseLayout = (id) => {
    localStorage.setItem('layout', id);
    setLayout(id);
  };
  // Pictures and videos open in the window here; other files in a new tab.
  const openFile = (event, f) => {
    if (kindOf(f.key) === 'file' || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    setOpen(f);
  };
  const visible = shown.slice(page * PAGE, (page + 1) * PAGE);
  const short = (n) => new Intl.NumberFormat('en', { notation: 'compact' }).format(n);
  const notices = [['used', 'Link found', 'link', 'green'], ['unused', 'No link found', 'unlink', 'red'], ['duplicate', 'Duplicate', 'copy', 'violet']];
  const tabs = [['all', 'All'], ['used', 'Link found'], ['weak', 'Name match only'], ['unused', 'No link found'], ['duplicate', 'Duplicate']];

  return (
    <>
      <header className="bar">
        <div className="bar-inner">
          <h1>Storage Tool</h1>
          <span className="pill">Read-only</span>
          <span className="spacer" />
          <nav className="notices">
            {notices.map(([id, name, icon, tone]) => {
              const ready = scanned || id === 'duplicate';
              const label = ready ? `${name}: ${number(badges[id])} files` : `${name}: run a scan first`;
              return (
                <button key={id} className={`notice ${tone} ${view === id ? 'active' : ''}`} disabled={!ready} title={label} aria-label={label} onClick={() => jumpTo(id)}>
                  <Icon name={icon} />
                  {ready && badges[id] > 0 && <span className="bubble">{short(badges[id])}</span>}
                </button>
              );
            })}
          </nav>
          {data?.listedAt && <small className="muted">List from {when(data.listedAt)}</small>}
          <button onClick={refresh} disabled={Boolean(busy)}>Refresh list</button>
          <a className="button" href="/api/logout">Log out</a>
        </div>
      </header>

      <main>
        {error && <div className="alert red">{error}</div>}
        {busy && <div className="alert blue"><span className="spinner" />{busy} {status}</div>}

        <section className="stats">
          <Stat tone="blue" label="Total storage" value={size(totalBytes)} note={`${number(files.length)} files`} />
          <Stat tone="violet" label="Folders" value={number(folderCounts[0])} note={`${number(folderCounts[1])} including sub-folders`} />
          <Stat tone="amber" label="Extra copies" value={size(extra)} note={`Space you get back if one copy of each file is kept. All ${number(duplicates.length)} duplicate files together, originals included, are ${size(total(duplicates))}.`} share={totalBytes ? (extra / totalBytes) * 100 : 0} />
          <Stat
            tone="red"
            label="No link found"
            value={scanned ? size(total(scopedUnused)) : '—'}
            note={scanned ? `${number(scopedUnused.length)} files in the folders of the scanned sites, ${totalBytes ? Math.round((total(scopedUnused) / totalBytes) * 100) : 0}% of storage. The rest of the bucket (${size(total(unused) - total(scopedUnused))}) is not tied to any scanned site.` : 'Run a scan first'}
            share={scanned && totalBytes ? (total(scopedUnused) / totalBytes) * 100 : undefined}
          />
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Link scan</h2>
            <span className="muted">Finds which files your websites really use</span>
          </div>
          <div className="scan-form">
            <label className="grow">
              <span className="field-label">Websites, one per line</span>
              <textarea rows="5" value={websites} onChange={(e) => setWebsites(e.target.value)} placeholder={'https://example.com\nhttps://another-site.in'} />
            </label>
            <div className="options">
              <label className="check">
                <input type="checkbox" checked={bucketScan} onChange={(e) => setBucketScan(e.target.checked)} />
                <span>Also search inside HTML, CSS, JS and JSON files in the bucket</span>
              </label>
              <button className="primary" onClick={scan} disabled={Boolean(busy) || !lines(websites).length}>Scan websites</button>
            </div>
          </div>

          {scanned && (
            <div className="result">
              <div className="chips">
                <span className="chip">Last scan {when(data.scan.at)}</span>
                <span className="chip">{number(data.scan.counts.length)} sources</span>
                <span className="chip">{number(data.scan.counts.reduce((sum, c) => sum + c.pages, 0))} pages and files read</span>
              </div>
              {data.scan.counts.some((c) => !c.pages) && (
                <div className="alert amber">
                  <b>Not opened at all.</b> Their files will wrongly show as “No link found”:{' '}
                  {data.scan.counts.filter((c) => !c.pages).map((c) => c.source).join(', ')}
                </div>
              )}
              <details>
                <summary>Pages read per source ({data.scan.counts.length})</summary>
                <ul className="plain">
                  {data.scan.counts.map((c) => (
                    <li key={c.source}>
                      <span>{c.source}<small className="muted"> · scanned {c.at && when(c.at)}</small></span>
                      <span><b>{number(c.pages)}</b> <button className="small" disabled={Boolean(busy)} onClick={() => removeScan(c.source)}>Remove</button></span>
                    </li>
                  ))}
                </ul>
              </details>
              {data.scan.warnings.length > 0 && (
                <details>
                  <summary>{data.scan.warnings.length} warnings</summary>
                  {data.scan.warnings.map((w) => <p className="muted" key={w}>{w}</p>)}
                </details>
              )}
              <p className="note-box">“No link found” does not prove a file is unused. The link may be in a database, email, WhatsApp or a page behind a login. Take a backup before deleting.</p>
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Folders</h2>
            <div className="segmented">
              {[[1, 'Main folders'], [2, 'Sub-folders']].map(([n, name]) => (
                <button key={n} className={level === n ? 'active' : ''} onClick={() => { setLevel(n); setFolder(''); setPage(0); }}>{name} · {number(folderCounts[n - 1])}</button>
              ))}
            </div>
          </div>
          <div className="scroll">
            <table>
              <thead><tr><th>Folder</th><th className="num">Files</th><th className="num">Size</th><th className="bar-col" /></tr></thead>
              <tbody>
                {folderRows.map((r) => (
                  <tr key={r.name} className={folder === r.name ? 'selected' : ''} onClick={() => choose(setFolder)(folder === r.name ? '' : r.name)}>
                    <td className="name">{r.name}</td>
                    <td className="num">{number(r.count)}</td>
                    <td className="num">{size(r.bytes)}</td>
                    <td className="bar-col"><div className="meter thin"><i style={{ width: `${(r.bytes / maxFolder) * 100}%` }} /></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted">Click a folder to show only its files below.</p>
        </section>

        <section className="panel" id="files">
          <div className="panel-head">
            <h2>Files</h2>
            <span className="muted">Largest first</span>
            <div className="segmented">
              {[['thumbs', 'Thumbnails'], ['list', 'List']].map(([id, name]) => (
                <button key={id} className={layout === id ? 'active' : ''} onClick={() => chooseLayout(id)}>{name}</button>
              ))}
            </div>
          </div>
          <div className="tabs">
            {tabs.map(([id, name]) => (
              <button
                key={id}
                className={view === id ? 'active' : ''}
                disabled={!scanned && (id === 'used' || id === 'weak' || id === 'unused')}
                onClick={() => showView(id)}
              >
                {name} <span className="count">{scanned || id === 'all' || id === 'duplicate' ? number(badges[id]) : '—'}</span>
              </button>
            ))}
          </div>
          <div className="toolbar">
            {scanned && view !== 'unused' && view !== 'all' && view !== 'duplicate' && (
              <select value={source} onChange={(e) => choose(setSource)(e.target.value)}>
                <option value="">{view === 'weak' ? 'Name seen in: anywhere' : 'Found in: anywhere'}</option>
                {data.scan.counts.map((c) => <option key={c.source} value={c.source}>{view === 'weak' ? 'Name seen in: ' : 'Found in: '}{c.source === 'bucket' ? 'files inside the bucket' : c.source}</option>)}
              </select>
            )}
            {scanned && view === 'duplicate' && (
              <select value={sub} onChange={(e) => choose(setSub)(e.target.value)}>
                <option value="">Duplicates in folders of the scanned sites</option>
                <option value="*">Everything, all duplicates in the bucket</option>
              </select>
            )}
            {scanned && view === 'unused' && (
              <select value={sub} onChange={(e) => choose(setSub)(e.target.value)}>
                <option value="">Folders of the scanned sites ({unusedFolders.length})</option>
                <option value="*">Everything, all folders in the bucket</option>
                {unusedFolders.map(([name, bytes]) => <option key={name} value={name}>{name} ({size(bytes)})</option>)}
              </select>
            )}
            <input className="search" placeholder="Search by name, or paste a file link" value={search} onChange={(e) => choose(setSearch)(e.target.value)} />
            <button onClick={() => downloadCsv(shown)} disabled={!shown.length}>Download CSV</button>
          </div>
          <p className="summary">
            <b>{number(shown.length)}</b> files · <b>{size(total(shown))}</b>
            {view === 'duplicate' && scanned && (
              <span className="muted"> · {number(spare.length)} copies ({size(total(spare))}) are unlinked while another copy is linked: check these first</span>
            )}
            {folder && <button className="chip clear" onClick={() => choose(setFolder)('')}>Folder: {folder} ✕</button>}
          </p>
          {layout === 'thumbs' ? (
            <div className="grid">
              {visible.map((f) => (
                <div className="card" key={`${f.bucket}/${f.key}`}>
                  <a className="preview" href={f.url} target="_blank" rel="noreferrer" title={f.key} onClick={(e) => openFile(e, f)}>
                    <Preview f={f} />
                  </a>
                  <StatusIcons f={f} group={groups.get(f.duplicate)} />
                  <div className="card-text">
                    <b title={f.key}>{f.key.split('/').pop()}</b>
                    <span className="muted" title={f.key}>{f.key.slice(0, f.key.lastIndexOf('/') + 1)}</span>
                    <span className="muted">{size(f.size)} · {f.modified?.slice(0, 10)}</span>
                    {view === 'duplicate' && scanned && <CopyStatus f={f} group={groups.get(f.duplicate)} />}
                  </div>
                </div>
              ))}
              {!shown.length && <p className="empty">No files match.</p>}
            </div>
          ) : (
          <div className="scroll wide">
            <table>
              <thead><tr><th>File</th><th className="num">Size</th><th>Date</th><th>Used in</th></tr></thead>
              <tbody>
                {visible.map((f) => {
                  const cut = f.key.lastIndexOf('/') + 1;
                  return (
                    <tr key={`${f.bucket}/${f.key}`}>
                      <td>
                        <a href={f.url} target="_blank" rel="noreferrer" onClick={(e) => openFile(e, f)}><span className="dir">{f.key.slice(0, cut)}</span><b>{f.key.slice(cut)}</b></a>
                        {f.duplicate && <span className="badge gray">Duplicate #{f.duplicate} · {groups.get(f.duplicate).copies} copies</span>}
                        {view === 'duplicate' && scanned && <CopyStatus f={f} group={groups.get(f.duplicate)} />}
                      </td>
                      <td className="num">{size(f.size)}</td>
                      <td className="nowrap">{f.modified?.slice(0, 10)}</td>
                      <td><UsedIn f={f} /></td>
                    </tr>
                  );
                })}
                {!shown.length && <tr><td colSpan="4" className="empty">No files match.</td></tr>}
              </tbody>
            </table>
          </div>
          )}
          <div className="pager">
            <button disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
            <span>Page {page + 1} of {number(pages)}</span>
            <button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        </section>
      </main>

      {open && (
        <Modal key={open.key} f={open} onClose={() => setOpen(null)}>
          <p>{size(open.size)} · {open.modified?.slice(0, 10)} <StatusIcons f={open} group={groups.get(open.duplicate)} /></p>
          <UsedIn f={open} />
        </Modal>
      )}
    </>
  );
}
