// Finds which bucket keys are mentioned in a piece of text.
// It errs on the side of "used": a matching file name counts even without its folder.
// Memory grows with the number of keys only, so it copes with lakhs of files.

export function normalize(text) {
  return text
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => {
      try { return decodeURIComponent(run); } catch { return run; }
    })
    .toLowerCase();
}

const WORD = /[\p{L}\p{N}_-]/u;
const isWord = (ch) => {
  const code = ch.charCodeAt(0);
  if (code < 128) {
    return (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95 || code === 45 || (code >= 65 && code <= 90);
  }
  return WORD.test(ch);
};

const EXTENSION = /\.[a-z0-9]{1,8}$/;
const SEPARATOR = new Set(' \t\n\r/\\"\'<>()=,:;|[]{}`&?#@!*+~'.split(''));
const STOP = new Set('"<>\n\r`'.split(''));

export function buildMatcher(keys) {
  const withExt = new Map();
  const withoutExt = new Map();
  const extensions = new Set();
  let longest = 0;
  const add = (map, pattern, key, exact) => {
    const list = map.get(pattern);
    if (list) list.push({ key, exact });
    else map.set(pattern, [{ key, exact }]);
  };
  // A short form (file name, or folder/file name) is only trusted when no other file has it.
  // "1.png" exists in many folders, so mentioning "1.png" proves nothing about any one of them.
  const names = new Map();
  const pairs = new Map();
  const parts = (key) => {
    const full = key.toLowerCase();
    const cut = full.lastIndexOf('/');
    const name = full.slice(cut + 1);
    const parent = cut > 0 ? full.slice(full.lastIndexOf('/', cut - 1) + 1, cut) : '';
    return { full, name, pair: parent ? `${parent}/${name}` : name };
  };
  const bump = (map, id) => map.set(id, (map.get(id) ?? 0) + 1);
  for (const key of keys) {
    const { name, pair } = parts(key);
    bump(names, name);
    bump(pairs, pair);
  }

  for (const key of keys) {
    const { full, name, pair } = parts(key);
    if (EXTENSION.test(name)) {
      extensions.add(name.slice(name.lastIndexOf('.')));
      add(withExt, full, key, true);
      if (pair !== full && pair !== name) add(withExt, pair, key, pairs.get(pair) === 1);
      // Names without an extension ("data", "images") are too common to match alone.
      if (name !== full) add(withExt, name, key, names.get(name) === 1);
      longest = Math.max(longest, full.length);
    } else if (full) {
      add(withoutExt, full, key, true);
    }
  }

  // Returns Map<key, exact> for every key found in the text.
  return function match(input) {
    const text = normalize(input);
    const found = new Map();
    const record = (map, candidate) => {
      for (const { key, exact } of map.get(candidate) ?? []) {
        found.set(key, exact || found.get(key) === true);
      }
    };

    // Every ".ext" that some file really has may be the end of a key (".length" and the like are skipped).
    // A key starts right after a separator, and a quote or tag ends the search backwards.
    for (const hit of text.matchAll(/\.[a-z0-9]{1,8}/g)) {
      if (!extensions.has(hit[0])) continue;
      const end = hit.index + hit[0].length;
      if (end < text.length && isWord(text[end])) continue;
      for (let start = hit.index; start >= 0 && end - start <= longest; start--) {
        if (STOP.has(text[start])) break;
        if (start === 0 || SEPARATOR.has(text[start - 1])) record(withExt, text.slice(start, end));
      }
    }

    if (withoutExt.size) {
      for (const [token] of text.matchAll(/[^\s"'<>()?#=,]+/g)) {
        for (let start = 0; start >= 0; start = token.indexOf('/', start) + 1 || -1) {
          record(withoutExt, token.slice(start));
        }
      }
    }
    return found;
  };
}
