'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = __dirname;
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const TABLE = 'guestbook_entries';
const MAX_BODY = 8 * 1024;
const MAX_ENTRIES = 500;
const RATE_WINDOW_MS = 10_000;
const recentPosts = new Map();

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

function cleanText(value) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

function getRequestIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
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

function ensureDatabaseConfig() {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Supabase 환경변수가 설정되지 않았습니다.');
  }
}

async function supabaseRequest(pathname, options = {}) {
  ensureDatabaseConfig();
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${pathname}`, {
    ...options,
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const body = await response.text();
  if (!response.ok) {
    console.error('Supabase request failed:', response.status, body);
    throw new Error('데이터베이스 요청에 실패했습니다.');
  }
  return body ? JSON.parse(body) : [];
}

async function getEntries() {
  const rows = await supabaseRequest(`${TABLE}?select=id,nickname,message,created_at&order=created_at.desc&limit=${MAX_ENTRIES}`);
  return rows.map(row => ({
    id: row.id,
    nickname: row.nickname,
    message: row.message,
    createdAt: row.created_at
  }));
}

async function handleApi(req, res, pathname) {
  if (pathname !== '/api/guestbook') return sendJson(res, 404, { error: '요청한 API를 찾을 수 없습니다.' });

  if (req.method === 'GET') {
    try {
      const entries = await getEntries();
      return sendJson(res, 200, { entries });
    } catch (error) {
      console.error('Guestbook read failed:', error.message);
      return sendJson(res, 503, { error: '방명록을 불러오지 못했어요. 잠시 후 다시 시도해주세요.' });
    }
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

    const inserted = await supabaseRequest(`${TABLE}?select=id,nickname,message,created_at`, {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ nickname, message })
    });
    const row = inserted[0];
    const entry = {
      id: row.id,
      nickname: row.nickname,
      message: row.message,
      createdAt: row.created_at
    };
    recentPosts.set(ip, now);
    const entries = await getEntries();
    return sendJson(res, 201, { entry, entries });
  } catch (error) {
    if (error.status) return sendJson(res, error.status, { error: error.message });
    console.error('Guestbook save failed:', error);
    return sendJson(res, 503, { error: '저장 중 문제가 생겼어요. 잠시 후 다시 시도해주세요.' });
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

  let requested;
  try { requested = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname); }
  catch { res.writeHead(400); return res.end('Bad Request'); }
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
  console.log(`New Year Tteokguk site running on port ${PORT}`);
});
