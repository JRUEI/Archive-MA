// 字幕列的純函式：時間格式、驗證、平移／拆列／合併。瀏覽器（/rows.js）、伺服器、check.mjs 共用，不 import 任何東西。
// 一列 = { src, start, end, text }：src 是它在 md 裡原本是第幾個字幕行（拆出來的新列沿用來源列的 src），end 為 null 表示沒寫訖。

// 下面三個數字抄自 scripts/retime-subtitles.mjs（MAX、MIN_ABS、CPS_MAX），那支腳本載入就會跑主程式，不能 import；兩邊要一起改。
export const MAX_CHARS = 12;
const MIN_ABS = 0.8;
const CPS_MAX = 9;

export const r1 = (x) => Math.round(x * 10) / 10;

/** md 的時間寫法：不滿 1 小時 mm:ss.d，滿 1 小時 hh:mm:ss.d（與 retime-subtitles 的 stamp 相同） */
export function fmtTime(t) {
  const d = Math.round(t * 10);
  const s = Math.floor(d / 10);
  const pad = (n) => String(n).padStart(2, '0');
  return `${s >= 3600 ? `${pad(Math.floor(s / 3600))}:` : ''}${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}.${d % 10}`;
}

/** 讀使用者輸入的時間：「1:23.4」「01:02:03.5」或純秒數「83.4」；讀不懂回 NaN */
export function parseTime(text) {
  const s = String(text).trim();
  if (!/^\d+(?::\d{1,2}){0,2}(?:\.\d+)?$/.test(s)) return NaN;
  return r1(s.split(':').reduce((a, n) => a * 60 + Number(n), 0));
}

/** 一列幾個字，標點不算（與 retime-subtitles 的 bare 相同） */
export const charCount = (s) => s.replace(/[\s，。、？！；：…—「」『』（）()《》～・,.!?［］\[\]]/g, '').length;

/** 每列的檢查結果：errors 擋存檔，warns 只標示 */
export function validateRows(rows) {
  return rows.map((r, i) => {
    const errors = [];
    const warns = [];
    const prev = rows[i - 1];
    const next = rows[i + 1];
    if (!r.text.trim()) errors.push('字為空');
    if (r.end !== null && r.end <= r.start) errors.push('訖不晚於起');
    if (prev && r.start < prev.start) errors.push('起點早於上一列');
    if (r.end !== null && next && r.end > next.start + 1e-6) errors.push('訖晚於下一列起點');
    const c = charCount(r.text);
    if (c > MAX_CHARS) warns.push(`${c} 字，超過 ${MAX_CHARS}`);
    if (r.end !== null && r.end > r.start && r.end - r.start < Math.max(MIN_ABS, 0.4 + c / CPS_MAX) - 1e-6) warns.push('停留太短');
    return { errors, warns };
  });
}

/** 平移 [from, to]（含）這幾列的起訖，delta 秒；不會低於 0 */
export function shiftRows(rows, from, to, delta) {
  return rows.map((r, i) =>
    i < from || i > to ? r : { ...r, start: Math.max(0, r1(r.start + delta)), end: r.end === null ? null : Math.max(0, r1(r.end + delta)) },
  );
}

/** 在時間 t、字的第 cut 個位置把第 i 列切成兩列；切不開（t 不在列內、任一半沒字）回 null */
export function splitRow(rows, i, t, cut) {
  const r = rows[i];
  t = r1(t);
  const a = r.text.slice(0, cut).trim();
  const b = r.text.slice(cut).trim();
  if (!a || !b || t <= r.start || (r.end !== null && t >= r.end)) return null;
  return [...rows.slice(0, i), { src: r.src, start: r.start, end: t, text: a }, { src: r.src, start: t, end: r.end, text: b }, ...rows.slice(i + 1)];
}

/** 把第 i 列與下一列併成一列：起取前者、訖取後者；中間只有英數相接才補空格 */
export function mergeRows(rows, i) {
  const a = rows[i];
  const b = rows[i + 1];
  if (!b) return null;
  const sep = /[A-Za-z0-9]$/.test(a.text) && /^[A-Za-z0-9]/.test(b.text) ? ' ' : '';
  return [...rows.slice(0, i), { src: a.src, start: a.start, end: b.end, text: a.text + sep + b.text }, ...rows.slice(i + 2)];
}
