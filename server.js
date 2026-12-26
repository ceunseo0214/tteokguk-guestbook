'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'guestbook.json');
const MAX_BODY = 8 * 1024;
const MAX_ENTRIES = 500;
const RATE_WINDOW_MS = 10_000;
const recentPosts = new Map();

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(DATA_FILE)) fs.writeFileSync(DATA_FILE, '[]\n', 'utf8');

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(data));
}

function readEntries() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.error('Could not read guestbook data:', error.message);
    return [];
  }
}

function writeEntries(entries) {
  const tempFile = `${DATA_FILE}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tempFile, `${JSON.stringify(entries, null, 2)}\n`, 'utf8');
  fs.renameSync(tempFile, DATA_FILE);
}

function cleanText(value) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

function getRequestIp(req) {
  // Only trust forwarded client IPs when the app is behind a hosting proxy we control.
  const forwarded = process.env.TRUST_PROXY === 'true'
    ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    : '';
  return (forwarded || req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let tooLarge = false;
    req.on('data', chunk => {
      if (tooLarge) return;
      body += chunk;
      if (Buffer.byteLength(body, 'utf8') > MAX_BODY) {
        tooLarge = true;
        body = '';
      }
    });
    req.on('end', () => {
      if (tooLarge) return reject(Object.assign(new Error('요청이 너무 큽니다.'), { status: 413 }));
      resolve(body);
    });
    req.on('error', reject);
  });
}

async function handleApi(req, res, pathname) {
  if (pathname !== '/api/guestbook') return sendJson(res, 404, { error: '요청한 API를 찾을 수 없습니다.' });

  if (req.method === 'GET') {
    const entries = readEntries().slice(0, MAX_ENTRIES);
    return sendJson(res, 200, { entries });
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, { error: '허용되지 않은 요청입니다.' });
  }

  const ip = getRequestIp(req);
  const now = Date.now();

  try {
    const raw = await readBody(req);
    let body;
    try { body = JSON.parse(raw); }
    catch { return sendJson(res, 400, { error: '입력 내용을 확인해주세요.' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return sendJson(res, 400, { error: '입력 내용을 확인해주세요.' });
    }

    const nickname = cleanText(body.nickname);
    const message = cleanText(body.message);
    if (!nickname || nickname.length > 12) {
      return sendJson(res, 400, { error: '닉네임은 1~12자로 입력해주세요.' });
    }
    if (!message || message.length > 120) {
      return sendJson(res, 400, { error: '새해의 안부는 1~120자로 입력해주세요.' });
    }

    const lastPost = recentPosts.get(ip) || 0;
    if (now - lastPost < RATE_WINDOW_MS) {
      return sendJson(res, 429, { error: '잠깐만 쉬었다가 다시 올려주세요. (10초 간격)' });
    }

    const entries = readEntries();
    const entry = {
      id: crypto.randomUUID(),
      nickname,
      message,
      createdAt: new Date().toISOString()
    };
    const updated = [entry, ...entries].slice(0, MAX_ENTRIES);
    writeEntries(updated);
    recentPosts.set(ip, now);
    return sendJson(res, 201, { entry, entries: updated });
  } catch (error) {
    if (error.status) return sendJson(res, error.status, { error: error.message });
    console.error('Guestbook save failed:', error);
    return sendJson(res, 500, { error: '저장 중 문제가 생겼어요. 잠시 후 다시 시도해주세요.' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(req.method === 'HEAD' ? undefined : 'ok');
  }
  if (url.pathname.startsWith('/api/')) return handleApi(req, res, url.pathname);

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Allow': 'GET, HEAD' });
    return res.end('Method Not Allowed');
  }

  const requested = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const filePath = path.resolve(ROOT, `.${requested}`);
  if (!filePath.startsWith(`${ROOT}${path.sep}`)) {
    res.writeHead(403); return res.end('Forbidden');
  }

  fs.stat(filePath, (statError, stat) => {
    if (statError || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const contentType = mimeTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`New Year Tteokguk site running at http://localhost:${PORT}`);
});
