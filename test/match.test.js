import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMatcher } from '../lib/match.js';
import { markDuplicates } from '../lib/report.js';

const keys = ['img/a.jpg', 'img/banana.jpg', 'docs/My File.pdf', 'फोटो/झंडा.png', 'x/data', 'site1/1.png', 'site2/1.png', 'site3/sub/1.png'];
const match = buildMatcher(keys);
const found = (text) => [...match(text).keys()].sort();

test('a full path is a sure match', () => {
  assert.equal(match('<img src="https://h/img/a.jpg?v=2">').get('img/a.jpg'), true);
});

test('a name that only one file has is a sure match', () => {
  assert.equal(match('src="/uploads/a.jpg"').get('img/a.jpg'), true);
});

test('a name that many files share is only a weak match', () => {
  const result = match('<img src="1.png">');
  assert.deepEqual([...result], [['site1/1.png', false], ['site2/1.png', false], ['site3/sub/1.png', false]]);
});

test('folder and name together make the match sure again', () => {
  const result = match('<img src="https://h/site2/1.png">');
  assert.equal(result.get('site2/1.png'), true);
  assert.equal(result.get('site1/1.png'), false);
});

test('a short name does not match inside a longer one', () => {
  assert.deepEqual(found('banana.jpg'), ['img/banana.jpg']);
  assert.deepEqual(found('a.jpgx'), []);
});

test('encoded, escaped and non-English links are found', () => {
  assert.deepEqual(found('href="docs/My%20File.pdf"'), ['docs/My File.pdf']);
  assert.deepEqual(found('{"u":"https:\\/\\/h\\/img\\/a.jpg"}'), ['img/a.jpg']);
  assert.deepEqual(found('url(%E0%A4%9D%E0%A4%82%E0%A4%A1%E0%A4%BE.png)'), ['फोटो/झंडा.png']);
});

test('a bare name without extension is not matched', () => {
  assert.deepEqual(found('var data = 1'), []);
});

test('same size and checksum are grouped as duplicates', () => {
  const files = markDuplicates([
    { key: 'a', size: 5, etag: 'e' }, { key: 'b', size: 5, etag: 'e' }, { key: 'c', size: 6, etag: 'e' },
  ]);
  assert.deepEqual(files.map((f) => f.duplicate), [1, 1, undefined]);
});
