---
name: refine-subtitles
description: MyArc 影片字幕從抓字幕到上線的全自動流程。使用者貼新影片（網址或 YouTube ID），或要「精修」「再精修」「校對」某支影片（content/videos/<ID>.md）的中文字幕時使用：抓日文自動字幕 → 翻譯初修 → 精修清單 → retime 切列對時（⚠ 量音量校） → 派只讀的 subtitle-proofreader 校對 → 驗證 → commit push 上線，中途不停下來問。
---

# 字幕精修與校對

規則都在 `docs/translation-guidelines.md`（§6 精修清單、§2 熟肉樣式、§4 對時與校對、§5 驗證），這裡只有順序和指令；開工前先把那份讀完。指令都在 repo 根目錄用 Bash 跑。`<ID>` 是 YouTube ID，日文字幕檔 `<ID>.ja-orig.json3` 放 repo 根目錄（不進版控）。

**全自動**：使用者給影片就從頭做到 push 上線，中途不停下來問（抓字幕、沒把握的列、commit／push 都不用等確認）。沒把握的照最合理的判斷先做，記進 guidelines 檔尾「已知待確認（<ID>）」，最後一次回報。

從哪一步開始：
- 新影片：第 0 步。
- `content/videos/<ID>.md` 只有起點（`[mm:ss.d]`）：第 2 步。
- 已對時（`[起-訖]`）要再精修：最後一節「舊稿再精修」。只要校對：第 4 步。

## 0 抓素材（直接抓）
```
yt-dlp --skip-download --write-auto-subs --sub-langs ja-orig --sub-format json3 -o "%(id)s" "https://www.youtube.com/watch?v=<ID>"
```

## 1 翻譯＋初修（主對話）
照 guidelines §0–3 寫只有起點的稿 `[mm:ss.d] 中文`，起點用日文自動字幕的時間；人名、術語、歌先查 `docs/glossary/README.md`，新確認的寫回對應檔；超過 99 分鐘寫 `[01:40:02.9]`。

## 2 精修（對時之前）
1. `node scripts/retime-subtitles.mjs content/videos/<ID>.md <ID>.ja-orig.json3 --scan`：先看孤立語氣字在哪。
2. 照 §6 精修清單從頭到尾過一遍，直接改 md。搬字、併列不動起點；想切的地方放標點，不必手動拆列。
3. 再跑一次 `--scan`，孤立語氣字要是 0。

## 3 切列＋對時
1. `node scripts/retime-subtitles.mjs content/videos/<ID>.md <ID>.ja-orig.json3 --dry` 看報告（來源類型、⚠），沒問題拿掉 `--dry` 再跑一次寫檔。
2. ⚠ 照 §4「怎麼校」處理：有 telop 就截圖；沒有就量音量——
   - `node scripts/place-blocks.mjs content/videos/<ID>.md <ID>.ja-orig.json3` 列出要排的小段和量音量的窗；
   - 瀏覽器開 `https://www.youtube.com/watch?v=<ID>`，讀 `scripts/volume-probe.js` 整段貼進 javascript 工具執行，`__run(窗)`（不要 await），`__status` 到 `done` 後 `__ana()`；
   - 照有聲段排時間寫成 spec.json（放 scratchpad），`node scripts/place-blocks.mjs content/videos/<ID>.md <ID>.ja-orig.json3 <spec.json>` 檢查，沒問題加 `--write`。
   每塊都記進 guidelines 檔尾的「已知待確認（<ID>）」：**已校**／**沒把握**（量不出停頓、按拍數比例切的）。

從這裡開始只改字、不動時間。

## 4 校對（獨立 subagent，只讀）
1. 產對照表到這個 session 的 scratchpad 目錄（路徑用 `/`）：
   ```
   node scripts/retime-subtitles.mjs content/videos/<ID>.md <ID>.ja-orig.json3 --table > "<scratchpad>/table-<ID>.txt"
   ```
2. 派 `subtitle-proofreader` agent，prompt 只給三樣：影片 ID、md 的絕對路徑、對照表的絕對路徑。不附翻譯過程或自己的判斷，要的就是一雙沒看過的眼睛。
   agent 清單裡沒有它（例如 `.claude/agents/subtitle-proofreader.md` 是這個 session 中途才建的）：改派 general-purpose，prompt 開頭寫「先讀 `<repo>/.claude/agents/subtitle-proofreader.md`，照裡面的指示做；只讀，不要改任何檔案」，再給同樣三樣。
3. 收到清單，主對話分流：
   - 意思、用詞、搬字：自己再對一次日文，同意才改字；把握度低的照最合理的理解定案，記進「已知待確認（<ID>）」。
   - 要切成兩列：逐字型用切點那個日文詞的開口時間手動切（新列起點＝那個時間，前一列的訖改成同一點；表上沒印的到 json3 查，見 §4「對時之後」）；整塊型不切。
   - 未翻：確認真的漏了才補，用 `[起-訖]` 加新行，不與前後重疊。
   - 需對音檔：照 §4「怎麼校」（有 telop 就截圖；沒有就瀏覽器播放＋WebAudio 量音量）。沒有聲音證據就不改時間，記進「已知待確認」，不要用猜的。

## 5 驗證
- `npm run validate:content`
- `node scripts/retime-subtitles.mjs content/videos/<ID>.md <ID>.ja-orig.json3 --scan`：⚠ 都校過或記了，孤立語氣字 0。
- `npm run subtitles:check`：只有動到 `src/lib/subtitle.ts` 才需要。
- 本機（preview_start `myarc`，port 3200）播幾個改過的時間點，確認字幕與聲音對得上。

## 6 上線
1. `git add content/videos/<ID>.md docs/translation-guidelines.md`（json3 不進版控），commit 訊息照既有格式 `Add <ID>: <節目名> (<成員>)`，結尾加 attribution 行。
2. `git push`（push 到 master 就部署），`gh run list -L 1` 看部署有沒有開始；失敗才去看 log。

回報使用者（做完才報）：改了什麼、沒把握的列、⚠ 的處理狀態、commit 與部署狀態。

## 舊稿再精修
已對時的稿不退回只有起點的版本：
1. 照 §6 改字，不動時間。
2. `node scripts/retime-subtitles.mjs content/videos/<ID>.md <ID>.ja-orig.json3 --resplit --dry` 預覽會在哪裡再切，沒問題拿掉 `--dry` 寫檔。
3. `--scan`、`npm run validate:content`；要校對就接第 4 步。
