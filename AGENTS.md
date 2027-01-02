# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.

# MyArc 備忘

- 設計文件：`docs/superpowers/specs/2026-10-06-raw-archive-design.md`
- 一支影片 = `content/videos/<YouTubeID>.md`；改完跑 `npm run validate:content`
- 字幕行 `[mm:ss.d] 中文` 或 `[起-訖] 中文`。新影片翻好後先精修（清單在 `docs/translation-guidelines.md` §6，本機 skill `refine-subtitles` 帶整個流程），再用 `node scripts/retime-subtitles.mjs content/videos/<ID>.md <ID>.ja-orig.json3` 依日文自動字幕切列、補 `-訖`（只吃只有起點的稿；yt-dlp 抓檔指令在腳本開頭）。輸出若有 ⚠ 可疑併塊（自動字幕起點不可信），上線前必須對畫面／聽音檔校過（沒 telop 就用 `scripts/place-blocks.mjs` ＋ 瀏覽器貼 `scripts/volume-probe.js` 量音量，見 §4）。新影片全程自動做到 push，不停下來問，沒把握的記進「已知待確認」最後回報。已校時的稿只改字：`--scan` 只做檢查、`--resplit` 把超過上限的列再切短（起訖與 ⚠ 區塊不動）、`--table` 印校對對照表。細節見 `docs/translation-guidelines.md` §4
- 本地啟動：Windows `dev_archive.bat`；Mac `npm run dev -- -p 3200`，再自己開 `http://localhost:3200`（port 3200；沒有 `node_modules` 先跑 `npm ci`）
- 字幕編輯器（對軸調軸、改字、存回 md、匯出 ASS／SRT）：Windows `edit_subs.bat [ID]`；Mac `npm run editor -- [ID]`，瀏覽器不會自動開，照終端機印的網址開（port 3300，設計文件 `docs/superpowers/specs/2026-10-27-subtitle-editor-design.md`，程式在 `tools/subtitle-editor/`，不會部署）。字幕規則共用 `src/lib/subtitle.ts`；列的驗證數字（12 字、停留下限）抄自 `scripts/retime-subtitles.mjs`，改那邊要一起改 `rows.mjs`。改完跑 `npm run editor:check`
- 上線：GitHub Pages `https://jruei.github.io/Archive-MA/`，push 到 `master` 後由 `.github/workflows/deploy.yml` 靜態輸出、執行 `scripts/check_site.py --check-git` 前置檢查通過後才部署；新增／修改影片要 commit + push 才會上線。本機模擬與檢查：`GITHUB_ACTIONS=true npm run build && python3 scripts/check_site.py --check-git`（`next.config.ts` 在 Actions 下才改成 export + basePath，產出 `out/`，要掛在 `/Archive-MA/` 底下才開得起來）
- 翻譯／修飾字稿的原則：`docs/translation-guidelines.md`
- 字幕裡的馬娘／聲優名字上色：影片檔頭 `colors:`（`words` 比對字幕字串、`main` 填字、`sub` 有寫才多一圈細環，粗細統一 `NAME_RING`），疊層在 `SubtitleOverlay` 渲染；色來自ウマ娘公式站 `--color-main/--color-sub`，兩色太近或主色太暗的角色只留主色。預覽方案在 `docs/demos/demo_uma_color_variants.html`
- 版面比較與方案提案做成 `docs/demos/demo_xxx.html`，不要寫成 Markdown 報告
