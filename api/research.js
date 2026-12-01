// Plugin Forge — research proxy.
// umod.org and the Steam Web API don't send CORS headers, so the browser can't call them
// from rustwire.co.uk directly. This endpoint fetches them server-side (read-only, fixed hosts only).
//   GET /api/research?q=<search>&page=1   -> uMod Rust plugin search (JSON)
//   GET /api/research?src=<PluginName>.cs -> plugin source from umod.org (text)
//   GET /api/research?steam=1             -> latest Rust news from Steam (JSON)

const UA = 'RustWire-PluginForge/1.0 (+https://rustwire.co.uk/forge.html)';
const MAX_SRC = 3 * 1024 * 1024;
const TTL = 5 * 60 * 1000;
const cache = new Map();

async function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL) return hit.v;
  const v = await fn();
  cache.set(key, { t: Date.now(), v });
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  return v;
}

async function get(url, as) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: as === 'json' ? 'application/json' : 'text/plain' }, signal: ctrl.signal });
    if (!r.ok) throw Object.assign(new Error('Upstream HTTP ' + r.status), { status: r.status });
    if (as === 'json') return await r.json();
    const t = await r.text();
    if (t.length > MAX_SRC) throw Object.assign(new Error('File too large'), { status: 413 });
    return t;
  } finally { clearTimeout(timer); }
}

const pick = (p) => ({
  name: p.name, title: p.title, description: p.description, author: p.author, slug: p.slug, url: p.url,
  download_url: p.download_url, icon_url: p.icon_url, downloads: p.downloads, downloads_shortened: p.downloads_shortened,
  latest_release_version: p.latest_release_version, latest_release_version_formatted: p.latest_release_version_formatted,
  latest_release_at: p.latest_release_at, tags_all: p.tags_all,
});

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });
  const q = req.query || {};
  try {
    if (q.q !== undefined) {
      const query = String(q.q).trim().slice(0, 100);
      if (!query) return res.status(400).json({ error: 'Empty search' });
      const page = Math.min(20, Math.max(1, parseInt(q.page, 10) || 1));
      const url = `https://umod.org/plugins/search.json?query=${encodeURIComponent(query)}&page=${page}&sort=downloads&sortdir=desc&categories%5B%5D=rust`;
      const j = await cached('q:' + query.toLowerCase() + ':' + page, () => get(url, 'json'));
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.status(200).json({ data: (j.data || []).map(pick), total: j.total || 0, last_page: j.last_page || 1 });
    }
    if (q.src !== undefined) {
      const file = String(q.src);
      if (!/^[A-Za-z0-9_]{1,80}\.cs$/.test(file)) return res.status(400).json({ error: 'Invalid plugin file name' });
      const t = await cached('src:' + file, () => get('https://umod.org/plugins/' + file, 'text'));
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.status(200).send(t);
    }
    if (q.steam !== undefined) {
      const j = await cached('steam', () => get('https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=252490&count=6&maxlength=400&format=json', 'json'));
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.status(200).json(j);
    }
    return res.status(400).json({ error: 'Use ?q=, ?src= or ?steam=1' });
  } catch (e) {
    const code = e.status === 404 ? 404 : e.status === 413 ? 413 : 502;
    return res.status(code).json({ error: e.name === 'AbortError' ? 'Upstream timeout' : String(e.message || e) });
  }
}
