// Plugin Forge — per-user cloud projects
// Auth: Discord OAuth access token (same RustWire Discord app) sent as "Authorization: Bearer <token>".
// Storage: Supabase table public.forge_projects, accessed ONLY from here with the service role key.
// Env vars (Oracle server: /etc/site-api/rustwire.env, then: sudo systemctl restart site-rustwire):
//   SUPABASE_SERVICE_ROLE_KEY  (required, never expose in the browser) - a new sb_secret_... key or the legacy service_role key
//   SUPABASE_URL               (optional, defaults to the RustWire project)

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://pqlmxnatxfvjhjxwoydf.supabase.co';
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const TABLE = 'forge_projects';
const MAX_PROJECTS = 50;
const MAX_BYTES = 4 * 1024 * 1024;
const ALLOWED_ORIGINS = ['https://rustwire.co.uk', 'https://www.rustwire.co.uk'];

// Small per-instance cache so every autosave doesn't hit the Discord API.
const tokenCache = new Map(); // token -> { id, until }

async function discordUserId(token) {
  const hit = tokenCache.get(token);
  if (hit && hit.until > Date.now()) return hit.id;
  const r = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  const u = await r.json();
  if (!u || !u.id) return null;
  tokenCache.set(token, { id: String(u.id), until: Date.now() + 5 * 60 * 1000 });
  if (tokenCache.size > 5000) tokenCache.clear();
  return String(u.id);
}

function sb(path, options = {}) {
  return fetch(SUPABASE_URL + '/rest/v1/' + path, {
    ...options,
    headers: {
      apikey: SERVICE_KEY,
      // Legacy service_role keys are JWTs and go in Authorization too; new sb_secret_ keys only go in apikey.
      ...(SERVICE_KEY.startsWith('eyJ') ? { Authorization: 'Bearer ' + SERVICE_KEY } : {}),
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      ...(options.headers || {}),
    },
  });
}

const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));
const cleanName = (v) => String(v || 'Untitled').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80) || 'Untitled';

export default async function handler(req, res) {
  const origin = req.headers.origin || '';
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  }
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();

  if (!SERVICE_KEY) return res.status(500).json({ error: 'Cloud saves are not configured (missing SUPABASE_SERVICE_ROLE_KEY).' });

  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token || token.length > 200) return res.status(401).json({ error: 'Not signed in.' });

  let uid;
  try { uid = await discordUserId(token); } catch (_) { uid = null; }
  if (!uid) return res.status(401).json({ error: 'Login expired.' });
  const owner = 'discord_id=eq.' + encodeURIComponent(uid);

  const id = req.query && req.query.id;
  if (id && !isUuid(id)) return res.status(400).json({ error: 'Bad project id.' });

  try {
    if (req.method === 'GET' && !id) {
      const r = await sb(`${TABLE}?select=id,name,created_at,updated_at&${owner}&order=updated_at.desc&limit=${MAX_PROJECTS}`);
      if (!r.ok) throw new Error('list failed');
      return res.status(200).json({ projects: await r.json() });
    }

    if (req.method === 'GET' && id) {
      const r = await sb(`${TABLE}?select=id,name,data,updated_at&id=eq.${id}&${owner}`);
      const rows = r.ok ? await r.json() : [];
      if (!rows.length) return res.status(404).json({ error: 'Project not found.' });
      return res.status(200).json(rows[0]);
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    if ((req.method === 'POST' || req.method === 'PUT') && body.data !== undefined) {
      if (typeof body.data !== 'object' || body.data === null) return res.status(400).json({ error: 'Bad project data.' });
      if (JSON.stringify(body.data).length > MAX_BYTES) return res.status(413).json({ error: 'Project is too large (max 4 MB).' });
    }

    if (req.method === 'POST') {
      const c = await sb(`${TABLE}?select=id&${owner}`, { headers: { Prefer: 'count=exact' }, method: 'HEAD' });
      const total = parseInt((c.headers.get('content-range') || '').split('/')[1] || '0', 10);
      if (total >= MAX_PROJECTS) return res.status(409).json({ error: `You can keep up to ${MAX_PROJECTS} projects — delete an old one first.` });
      const r = await sb(TABLE, { method: 'POST', body: JSON.stringify({ discord_id: uid, name: cleanName(body.name), data: body.data || {} }) });
      const rows = r.ok ? await r.json() : [];
      if (!rows.length) throw new Error('create failed');
      return res.status(201).json({ id: rows[0].id });
    }

    if (req.method === 'PUT' && id) {
      const patch = { updated_at: new Date().toISOString() };
      if (body.name !== undefined) patch.name = cleanName(body.name);
      if (body.data !== undefined) patch.data = body.data;
      const r = await sb(`${TABLE}?id=eq.${id}&${owner}`, { method: 'PATCH', body: JSON.stringify(patch) });
      const rows = r.ok ? await r.json() : [];
      if (!rows.length) return res.status(404).json({ error: 'Project not found.' });
      return res.status(200).json({ id });
    }

    if (req.method === 'DELETE' && id) {
      const r = await sb(`${TABLE}?id=eq.${id}&${owner}`, { method: 'DELETE' });
      const rows = r.ok ? await r.json() : [];
      if (!rows.length) return res.status(404).json({ error: 'Project not found.' });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Method not allowed.' });
  } catch (e) {
    console.error('[forge]', e && e.message);
    return res.status(500).json({ error: 'Server error — please try again.' });
  }
}
