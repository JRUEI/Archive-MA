// 字幕編輯器的本機伺服器：node tools/subtitle-editor/server.mjs [YouTubeID] [--open]
// 只綁 127.0.0.1；讀寫 content/videos/<ID>.md，並把 src/lib/subtitle.ts 轉成 JS 給瀏覽器用（字幕規則只有那一份）。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { exec, spawnSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import matter from 'gray-matter';
import { editorRows, hashOf, parseMd, serializeMd } from './md.mjs';
import { validateRows } from './rows.mjs';
import { parseNameColors } from '../../src/lib/subtitle.ts';

const here = import.meta.dirname;
const root = path.resolve(here, '../..');
const videosDir = path.join(root, 'content', 'videos');
const ID = /^[A-Za-z0-9_-]{11}$/;
const BASE_PORT = 3300;

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/rows.js': ['rows.mjs', 'text/javascript; charset=utf-8'],
  '/export-ass.js': ['export-ass.mjs', 'text/javascript; charset=utf-8'],
  '/uma-subs.json': ['uma-subs.json', 'application/json; charset=utf-8'],
};

const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 5e6) reject(new Error('body too large'));
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const mdPath = (id) => path.join(videosDir, `${id}.md`);

function loadVideo(id) {
  const file = mdPath(id);
  if (!ID.test(id) || !fs.existsSync(file)) return null;
  const src = fs.readFileSync(file, 'utf8');
  const { data } = matter(src);
  return { src, data, parsed: parseMd(src) };
}

function handleSave(id, body) {
  const v = loadVideo(id);
  if (!v) return [404, { error: '找不到這支影片' }];
  if (body.hash !== hashOf(v.src)) return [409, { error: '磁碟上的檔案在載入後被改過了，請先重新載入（未存的編輯會失去，先複製需要的內容）' }];
  const rows = body.rows;
  const shapeOk =
    Array.isArray(rows) &&
    rows.every(
      (r) => Number.isInteger(r.src) && Number.isFinite(r.start) && (r.end === null || Number.isFinite(r.end)) && typeof r.text === 'string' && !/[\r\n]/.test(r.text) && r.text === r.text.trim(),
    );
  if (!shapeOk) return [400, { error: '列資料格式不對' }];
  const bad = validateRows(rows).flatMap((c, i) => (c.errors.length ? [{ i, msgs: c.errors }] : []));
  if (bad.length) return [422, { error: `有 ${bad.length} 列錯誤，不能存檔`, errors: bad }];

  const next = serializeMd(v.parsed, rows);
  const file = mdPath(id);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, next);
  fs.renameSync(tmp, file);
  const check = spawnSync(process.execPath, [path.join(root, 'scripts', 'validate-content.mjs')], { cwd: root, encoding: 'utf8' });
  if (check.status !== 0) {
    fs.writeFileSync(file, v.src); // 全站檢查沒過：還原，磁碟維持原樣
    return [500, { error: `validate:content 沒過，已還原：${(check.stderr || check.stdout).trim()}` }];
  }
  return [200, { hash: hashOf(next), rows: editorRows(parseMd(next)) }];
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    // 擋 DNS rebinding／跨站：Host 只認 localhost／127.0.0.1，寫入要求不能帶別的 Origin
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '')) return send(res, 403, { error: 'bad host' });
    if (req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return send(res, 403, { error: 'bad origin' });

    if (req.method === 'GET' && STATIC[url.pathname]) {
      const [file, type] = STATIC[url.pathname];
      return send(res, 200, fs.readFileSync(path.join(here, file)), type);
    }
    if (req.method === 'GET' && url.pathname === '/lib/subtitle.js') {
      return send(res, 200, stripTypeScriptTypes(fs.readFileSync(path.join(root, 'src', 'lib', 'subtitle.ts'), 'utf8')), 'text/javascript; charset=utf-8');
    }
    if (req.method === 'GET' && url.pathname === '/api/videos') {
      const list = fs.readdirSync(videosDir).filter((f) => f.endsWith('.md')).map((f) => ({ id: f.slice(0, -3), title: matter(fs.readFileSync(path.join(videosDir, f), 'utf8')).data.title ?? '' }));
      return send(res, 200, list);
    }
    const m = url.pathname.match(/^\/api\/video\/([^/]+)$/);
    if (m && req.method === 'GET') {
      const v = loadVideo(m[1]);
      if (!v) return send(res, 404, { error: '找不到這支影片' });
      return send(res, 200, { id: m[1], title: v.data.title ?? '', colors: parseNameColors(v.data.colors), rows: editorRows(v.parsed), hash: hashOf(v.src) });
    }
    if (m && req.method === 'PUT') {
      const [code, out] = handleSave(m[1], JSON.parse(await readBody(req)));
      return send(res, code, out);
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 500, { error: String(e.message ?? e) });
  }
});

const startId = process.argv.slice(2).find((a) => ID.test(a));
function listen(port) {
  server.once('error', (e) => {
    if (e.code === 'EADDRINUSE' && port < BASE_PORT + 10) listen(port + 1);
    else throw e;
  });
  server.listen(port, '127.0.0.1', () => {
    const url = `http://localhost:${port}/${startId ? `#${startId}` : ''}`;
    console.log(`字幕編輯器：${url}（Ctrl+C 結束）`);
    if (process.argv.includes('--open') && process.platform === 'win32') exec(`start "" "${url}"`);
  });
}
listen(BASE_PORT);
