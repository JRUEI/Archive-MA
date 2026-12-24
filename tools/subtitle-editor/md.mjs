// content/videos/<ID>.md 的讀寫：只動字幕行，其他行（檔頭、colors、標題、空行）與每行原本的換行原樣保留。
import { createHash } from 'node:crypto';
import { fmtTime } from './rows.mjs';

const LINE = /^\[(\d{2}:\d{2}(?::\d{2})?)(?:\.(\d))?(?:-(\d{2}:\d{2}(?::\d{2})?)(?:\.(\d))?)?\]\s*(.+)$/;
const toSec = (hms, d) => hms.split(':').reduce((a, n) => a * 60 + Number(n), 0) + Number(d ?? 0) / 10;
const same = (a, b) => Math.abs(a - b) < 0.05;

export const hashOf = (src) => createHash('sha1').update(src).digest('hex');

/** 拆成「行的骨架」與字幕列。items 依原順序：{ raw } 是非字幕行，{ row: k } 是第 k 個字幕行 */
export function parseMd(src) {
  const lines = src.split('\n');
  let bodyFrom = 0;
  if (lines[0].replace(/\r$/, '') === '---') {
    const close = lines.findIndex((l, i) => i > 0 && l.replace(/\r$/, '') === '---');
    if (close > 0) bodyFrom = close + 1; // 檔頭裡不找字幕行
  }
  const items = [];
  const rows = [];
  lines.forEach((raw, i) => {
    const m = i >= bodyFrom ? raw.trim().match(LINE) : null;
    if (!m) return items.push({ raw });
    rows.push({ start: toSec(m[1], m[2]), end: m[3] ? toSec(m[3], m[4]) : null, text: m[5], raw, cr: raw.endsWith('\r') });
    items.push({ row: rows.length - 1 });
  });
  return { items, rows };
}

/** 給編輯器用的列：加上 src（原本是第幾個字幕行） */
export const editorRows = (parsed) => parsed.rows.map((r, k) => ({ src: k, start: r.start, end: r.end, text: r.text }));

const unchanged = (r, o) => same(r.start, o.start) && (r.end === null ? o.end === null : o.end !== null && same(r.end, o.end)) && r.text === o.text;

/** 把編輯後的列寫回：沒改的行原樣輸出，改過的行重排成 [起-訖] 字；被併掉的行消失，拆出的新列接在來源列後面 */
export function serializeMd(parsed, edited) {
  const bySrc = new Map();
  for (const r of edited) {
    if (!parsed.rows[r.src]) throw new Error(`列的 src 無效：${r.src}`);
    bySrc.set(r.src, [...(bySrc.get(r.src) ?? []), r]);
  }
  const out = [];
  for (const item of parsed.items) {
    if (item.raw !== undefined) {
      out.push(item.raw);
      continue;
    }
    const orig = parsed.rows[item.row];
    for (const r of bySrc.get(item.row) ?? []) {
      out.push(unchanged(r, orig) ? orig.raw : `[${fmtTime(r.start)}${r.end === null ? '' : `-${fmtTime(r.end)}`}] ${r.text}${orig.cr ? '\r' : ''}`);
    }
  }
  return out.join('\n');
}
