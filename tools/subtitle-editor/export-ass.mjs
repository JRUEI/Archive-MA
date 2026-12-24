// ASS／SRT 產生。沒有 import：字幕邏輯（lib）由呼叫端傳進來——伺服器端用 src/lib/subtitle.ts，瀏覽器用 /lib/subtitle.js，兩邊同一份。
// lib 要有 buildSubtitleRows、plainSubtitle、colorizeSubtitle、NAME_RING。rows 是編輯器的列（{ start, end, text }，end 可為 null）。

const BS = String.fromCharCode(92); // 反斜線：ASS 的覆寫標籤要用，寫在字串裡容易被吃掉
const bgr = (hex) => `&H${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`.toUpperCase();
const pad = (n, w) => String(n).padStart(w, '0');

function assTime(s) {
  const t = Math.round(s * 100);
  return `${Math.floor(t / 360000)}:${pad(Math.floor(t / 6000) % 60, 2)}:${pad(Math.floor(t / 100) % 60, 2)}.${pad(t % 100, 2)}`;
}

function srtTime(s) {
  const t = Math.round(s * 1000);
  return `${pad(Math.floor(t / 3600000), 2)}:${pad(Math.floor(t / 60000) % 60, 2)}:${pad(Math.floor(t / 1000) % 60, 2)},${pad(t % 1000, 3)}`;
}

/** 補上輔色：原案配色（full）＝每位都是主色填字＋輔色外框，輔色從 subOf（主色 → 輔色）查 */
export function withFullSubs(colors, subOf) {
  return colors.map((c) => ({ ...c, sub: subOf[c.main.toUpperCase()] ?? c.sub }));
}

const displayRows = (lib, rows) => lib.buildSubtitleRows(rows.map((r) => ({ seconds: r.start, ...(r.end !== null && { end: r.end }), text: r.text })));

/**
 * 1920×1080 的 ASS：字級與位置對照 bilibili 截圖（字底約 y=1000）；一般字白色粗體＋3px 黑外框，沒有底條；
 * 有輔色的名字填主色、外框換輔色。標點先過 plainSubtitle（熟肉樣式）。
 */
export function buildAss({ rows, colors, title = '', lib }) {
  const size = 84; // Fontsize 是字行高；微軟正黑體 em ≈ 0.75 倍，約 63px 寬
  const marginV = 70;
  const ring = Math.round((size * parseFloat(lib.NAME_RING)) / 2);
  const body = (text) =>
    lib
      .colorizeSubtitle(lib.plainSubtitle(text), colors)
      .map((p) => (p.main ? `{${BS}c${bgr(p.main)}${p.sub ? `${BS}3c${bgr(p.sub)}${BS}bord${ring}` : ''}}${p.text}{${BS}r}` : p.text.replace(/[{}]/g, '')))
      .join('');
  const head = `[Script Info]
Title: ${title}
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Microsoft JhengHei,${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,3,0,2,40,40,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const events = displayRows(lib, rows).map((r) => `Dialogue: 0,${assTime(r.start)},${assTime(r.end)},Default,,0,0,0,,${body(r.text)}`);
  return `﻿${head}${events.join('\n')}\n`;
}

/** 純文字 SRT（YouTube CC 上傳用）：標點過熟肉樣式；tags 為真時名字包 <font color>，YouTube 不一定吃 */
export function buildSrt({ rows, colors, lib, tags = false }) {
  const text = (t) =>
    lib
      .colorizeSubtitle(lib.plainSubtitle(t), colors)
      .map((p) => (tags && p.main ? `<font color="${p.main}">${p.text}</font>` : p.text))
      .join('');
  return displayRows(lib, rows)
    .map((r, i) => `${i + 1}\n${srtTime(r.start)} --> ${srtTime(r.end)}\n${text(r.text)}\n`)
    .join('\n');
}
