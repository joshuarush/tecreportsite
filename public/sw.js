/* Armadollar's range block cache. DuckDB-WASM's worker uses fetch(), so its
 * parquet reads pass through this worker when the page is served over HTTPS
 * or localhost. A release hash in ?v= keeps old blocks from crossing releases. */
const CACHE_NAME = 'armadollar-data-blocks-v1';
const BLOCK_SIZE = 1024 * 1024;
const MAX_BYTES = 500 * 1024 * 1024;

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

function isDataRequest(request) {
  const url = new URL(request.url);
  return request.method === 'GET' && url.pathname.endsWith('.parquet') && !request.headers.has('X-Armadollar-Block');
}

function rangeFor(request, size) {
  const header = request.headers.get('Range');
  if (!header) return null;
  const match = /^bytes=(\d+)-(\d*)$/i.exec(header);
  if (!match) return null;
  const start = Number(match[1]);
  const requestedEnd = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return null;
  return { start, end: Math.min(size - 1, requestedEnd), firstBlock: Math.floor(start / BLOCK_SIZE), lastBlock: Math.floor(Math.min(size - 1, requestedEnd) / BLOCK_SIZE) };
}

async function responseSize(url) {
  const head = await fetch(new Request(url, { method: 'HEAD', headers: { 'X-Armadollar-Block': '1' } }));
  const length = Number(head.headers.get('Content-Length'));
  if (Number.isFinite(length) && length >= 0) return length;
  const probe = await fetch(new Request(url, { headers: { Range: 'bytes=0-0', 'X-Armadollar-Block': '1' } }));
  const contentRange = probe.headers.get('Content-Range') || '';
  const match = /\/(\d+)$/.exec(contentRange);
  if (!match) throw new Error('Data server did not expose a usable file size');
  return Number(match[1]);
}

async function blockResponse(url, block, cache) {
  const parsed = new URL(url);
  const version = parsed.searchParams.get('v') || 'unversioned';
  const key = new Request(`${parsed.origin}${parsed.pathname}?v=${encodeURIComponent(version)}&__block=${block}`);
  const hit = await cache.match(key);
  if (hit) {
    const headers = new Headers(hit.headers);
    headers.set('X-Armadollar-Cache', 'HIT');
    headers.set('X-Armadollar-Last-Used', String(Date.now()));
    const body = await hit.arrayBuffer();
    await cache.put(key, new Response(body, { status: 200, headers }));
    return new Response(body, { status: 200, headers });
  }
  const start = block * BLOCK_SIZE;
  const end = start + BLOCK_SIZE - 1;
  const response = await fetch(new Request(url, { headers: { Range: `bytes=${start}-${end}`, 'X-Armadollar-Block': '1' } }));
  if (!response.ok && response.status !== 206) return response;
  const body = await response.arrayBuffer();
  const headers = new Headers(response.headers);
  headers.set('X-Armadollar-Last-Used', String(Date.now()));
  headers.set('X-Armadollar-Block-Bytes', String(body.byteLength));
  await cache.put(key, new Response(body, { status: 200, headers }));
  return new Response(body, { status: 200, headers });
}

async function evictIfNeeded(cache) {
  const entries = [];
  let total = 0;
  for (const request of await cache.keys()) {
    const response = await cache.match(request);
    if (!response) continue;
    const size = Number(response.headers.get('X-Armadollar-Block-Bytes')) || 0;
    total += size;
    entries.push({ request, used: Number(response.headers.get('X-Armadollar-Last-Used')) || 0, size });
  }
  entries.sort((a, b) => a.used - b.used);
  for (const entry of entries) {
    if (total <= MAX_BYTES) break;
    await cache.delete(entry.request);
    total -= entry.size;
  }
}

self.addEventListener('fetch', event => {
  if (!isDataRequest(event.request)) return;
  event.respondWith((async () => {
    const url = event.request.url;
    if (!event.request.headers.has('Range')) return fetch(event.request);
    const size = await responseSize(url);
    const range = rangeFor(event.request, size);
    if (!range) return new Response('Invalid range', { status: 416 });
    const cache = await caches.open(CACHE_NAME);
    const blocks = [];
    for (let block = range.firstBlock; block <= range.lastBlock; block++) {
      blocks.push(await blockResponse(url, block, cache));
    }
    const bytes = new Uint8Array(range.end - range.start + 1);
    let offset = 0;
    for (let i = 0; i < blocks.length; i++) {
      const body = new Uint8Array(await blocks[i].arrayBuffer());
      const blockStart = (range.firstBlock + i) * BLOCK_SIZE;
      const from = Math.max(range.start, blockStart) - blockStart;
      const to = Math.min(range.end, blockStart + body.length - 1) - blockStart + 1;
      bytes.set(body.slice(from, to), offset);
      offset += to - from;
    }
    await evictIfNeeded(cache);
    return new Response(bytes, {
      status: 206,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.byteLength),
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
        'Accept-Ranges': 'bytes',
        'X-Armadollar-Cache': blocks.every(block => block.headers.get('X-Armadollar-Cache') === 'HIT') ? 'HIT' : 'MISS',
      },
    });
  })().catch(() => fetch(event.request)));
});
