// 字幕編輯器的自我檢查：node tools/subtitle-editor/check.mjs（npm run editor:check）。不用測試框架，失敗就 exit 1。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import * as lib from '../../src/lib/subtitle.ts';
import { buildAss, buildSrt, withFullSubs } from './export-ass.mjs';
import { editorRows, hashOf, parseMd, serializeMd } from './md.mjs';
import { charCount, fmtTime, mergeRows, parseTime, shiftRows, splitRow, validateRows } from './rows.mjs';

let n = 0;
const test = (name, fn) => {
  try {
    fn();
    n++;
  } catch (e) {
    console.error(`✗ ${name}\n${e.stack}`);
    process.exitCode = 1;
  }
};
const R = (start, end, text, src = 0) => ({ src, start, end, text });

test('時間寫法來回', () => {
  assert.equal(fmtTime(83.4), '01:23.4');
  assert.equal(fmtTime(3599.9), '59:59.9');
  assert.equal(fmtTime(3600), '01:00:00.0'); // 滿 1 小時改 hh:mm:ss.d（與 retime-subtitles 的 stamp、現有的稿一致）
  assert.equal(fmtTime(6002.9), '01:40:02.9');
  for (const t of [0, 0.1, 59.9, 83.4, 3600, 6002.9]) assert.equal(parseTime(fmtTime(t)), t);
  assert.equal(parseTime('83.4'), 83.4);
  assert.equal(parseTime('1:23.4'), 83.4);
  assert.ok(Number.isNaN(parseTime('abc')));
  assert.ok(Number.isNaN(parseTime('')));
});

test('驗證：錯誤與警告', () => {
  const ok = validateRows([R(1, 2, '你好嗎'), R(2, 3, '好')]);
  assert.deepEqual(ok.map((c) => c.errors), [[], []]);
  assert.ok(validateRows([R(1, 1, '字')])[0].errors.length); // 訖不晚於起
  assert.ok(validateRows([R(2, 3, '甲'), R(1, 2, '乙')])[1].errors.length); // 起點倒退
  assert.ok(validateRows([R(1, 3, '甲'), R(2, 4, '乙')])[0].errors.length); // 訖晚於下一列起點
  assert.ok(validateRows([R(1, 2, '')])[0].errors.length); // 空字
  assert.deepEqual(validateRows([R(1, null, '字')])[0], { errors: [], warns: [] }); // 沒寫訖不檢查
  assert.ok(validateRows([R(0, 5, '一二三四五六七八九十一二三')])[0].warns.length); // 13 字
  assert.ok(validateRows([R(0, 0.5, '一二三四五六')])[0].warns.length); // 停留太短
  assert.equal(charCount('「好，嗎？」'), 2);
});

test('平移／切開／合併', () => {
  const rs = [R(1, 2, '甲', 0), R(2, 3, '乙', 1), R(3, null, '丙', 2)];
  assert.deepEqual(shiftRows(rs, 1, 2, 0.5).map((r) => [r.start, r.end]), [[1, 2], [2.5, 3.5], [3.5, null]]);
  assert.equal(shiftRows(rs, 0, 0, -5)[0].start, 0); // 不會低於 0
  const sp = splitRow([R(0, 4, '一二三四五六', 7)], 0, 2, 3);
  assert.deepEqual(sp, [R(0, 2, '一二三', 7), R(2, 4, '四五六', 7)]);
  assert.equal(splitRow([R(0, 4, '一二', 0)], 0, 4, 1), null); // 切點在列尾
  assert.equal(splitRow([R(0, 4, '一二', 0)], 0, 2, 0), null); // 前半沒字
  const mg = mergeRows([R(0, 2, 'ab', 3), R(2, 4, 'cd', 4)], 0);
  assert.deepEqual(mg, [R(0, 4, 'ab cd', 3)]); // 英數相接補空格
  assert.equal(mergeRows([R(0, 2, '甲')], 0), null);
});

const SAMPLE = `---\ntitle: 測試\nyoutube: aaaaaaaaaaa\n---\n\n[00:01.0-00:02.0] 第一列\n[00:02.0] 第二列\n\n[00:03.5-00:05.0] 第三列\n`;
test('md：原樣來回、只動改過的行', () => {
  for (const src of [SAMPLE, SAMPLE.replace(/\n/g, '\r\n')]) {
    const p = parseMd(src);
    assert.equal(p.rows.length, 3);
    assert.equal(serializeMd(p, editorRows(p)), src); // 沒動就逐位元組相同（含 CRLF）
    const eol = src.includes('\r') ? '\r\n' : '\n';
    const rs = editorRows(p);
    rs[1] = { ...rs[1], text: '改過', end: 2.8 };
    const out = serializeMd(p, rs);
    const a = src.split(eol), b = out.split(eol);
    assert.deepEqual(b.map((l, i) => l !== a[i]), a.map((_, i) => i === 6)); // 只有第 7 行不同
    assert.equal(b[6], '[00:02.0-00:02.8] 改過');
    assert.ok(out.includes(`改過${eol}`)); // 換行格式（CRLF 或 LF）照原樣
  }
});
test('md：切開與合併後的寫回', () => {
  const p = parseMd(SAMPLE);
  const rs = editorRows(p);
  const out = serializeMd(p, mergeRows(splitRow(rs, 0, 1.5, 1), 0)).split('\n'); // 切了又併回去，等於沒動
  assert.equal(out[5], '[00:01.0-00:02.0] 第一列');
  const two = serializeMd(p, splitRow(rs, 0, 1.5, 1)).split('\n');
  assert.deepEqual(two.slice(5, 8), ['[00:01.0-00:01.5] 第', '[00:01.5-00:02.0] 一列', '[00:02.0] 第二列']);
  assert.ok(!serializeMd(p, mergeRows(rs, 0)).includes('[00:02.0] 第二列')); // 被併掉的行消失
  assert.equal(hashOf('a'), hashOf('a'));
  assert.notEqual(hashOf('a'), hashOf('b'));
});

const root = path.resolve(import.meta.dirname, '../..');
const subOf = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'uma-subs.json'), 'utf8'));
test('匯出：標點、數量、輔色', () => {
  const rows = [R(1, 2, '賽馬娘，開始了。', 0), R(2, null, '「新田」說？', 1)];
  const colors = [{ words: ['新田'], main: '#3D89E9', sub: '#F8A717' }];
  const ass = buildAss({ rows, colors, title: 'T', lib });
  assert.ok(ass.startsWith('﻿[Script Info]'));
  const lines = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
  assert.equal(lines.length, 2);
  assert.ok(!/[，。]/.test(lines.map((l) => l.split(',,,').pop()).join(''))); // 熟肉樣式：標點濾掉
  assert.ok(lines[1].includes('\\c&HE9893D&\\3c&H17A7F8&\\bord5}新田'));
  const srt = buildSrt({ rows, colors, lib });
  assert.ok(srt.startsWith('1\n00:00:01,000 --> 00:00:02,000\n賽馬娘 開始了\n'));
  assert.ok(buildSrt({ rows, colors, lib, tags: true }).includes('<font color="#3D89E9">新田</font>'));
  assert.ok(!srt.includes('\r') && !srt.startsWith('﻿'));
  assert.equal(withFullSubs([{ words: ['x'], main: '#3d89e9' }], subOf)[0].sub, '#F8A717'); // 主色大小寫不拘
});

test('實檔：每支影片都能原樣來回，且沒有編輯器判定的錯誤', () => {
  const dir = path.join(root, 'content', 'videos');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const p = parseMd(src);
    assert.equal(serializeMd(p, editorRows(p)), src, `${f} 來回不一致`);
    const rs = editorRows(p);
    const bad = validateRows(rs).findIndex((c) => c.errors.length);
    const { data } = matter(src);
    // 只有起點的稿（[mm:ss]）沒寫訖，不在檢查範圍；有寫訖的稿一定要過
    assert.ok(bad < 0, `${f} 第 ${bad + 1} 列有錯：${validateRows(rs)[bad]?.errors}`);
    assert.ok(lib.parseNameColors(data.colors).length >= 0);
    buildAss({ rows: rs, colors: lib.parseNameColors(data.colors), title: data.title, lib }); // 不會丟錯
  }
});

console.log(process.exitCode ? '有檢查沒過' : `字幕編輯器：${n} 組檢查通過`);
