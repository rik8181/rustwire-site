// Plugin Forge — the API of the current Rust build, exported from a real server with the
// ForgeApiExport Oxide plugin. Everyone can read it; only the site owner can upload a new one.
//   GET  /api/rustapi?meta=1  -> { protocol, build, generated, uploadedAt, counts }
//   GET  /api/rustapi         -> the export (gzip)
//   POST /api/rustapi         -> { gz: base64 of the gzipped export }  (Authorization: Bearer <Discord token>, owner only)
// Files are kept outside the website folder so a deploy never removes them:
//   FORGE_DATA_DIR (default ~/forge-data). Owners: FORGE_ADMIN_IDS (comma separated Discord IDs).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const DIR = process.env.FORGE_DATA_DIR || path.join(os.homedir(), 'forge-data');
const FILE = path.join(DIR, 'rust-api.json.gz');
const META = path.join(DIR, 'rust-api.meta.json');
const ADMINS = String(process.env.FORGE_ADMIN_IDS || '1150895418033569792').split(',').map((s) => s.trim()).filter(Boolean);
const ALLOWED_ORIGINS = ['https://rustwire.co.uk', 'https://www.rustwire.co.uk'];

async function discordUser(token) {
  const r = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  return r.json();
}

export default async function handler(req, res) {
  const origin = req.headers.origin || '';
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();

  if (req.method === 'GET') {
    if (!fs.existsSync(FILE) || !fs.existsSync(META)) return res.status(404).json({ error: 'No Rust API export has been uploaded yet.' });
    const meta = JSON.parse(fs.readFileSync(META, 'utf8'));
    if (req.query && req.query.meta !== undefined) {
      res.setHeader('Cache-Control', 'no-cache');
      return res.status(200).json(meta);
    }
    const etag = '"' + meta.uploadedAt + '"';
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'public, max-age=600');
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Encoding', 'gzip');
    return res.status(200).end(fs.readFileSync(FILE));
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'GET or POST only' });

  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Sign in with Discord first.' });
  const user = await discordUser(token).catch(() => null);
  if (!user || !user.id) return res.status(401).json({ error: 'Your Discord sign-in has expired — sign in again.' });
  if (!ADMINS.includes(String(user.id))) return res.status(403).json({ error: 'Only the site owner can upload the Rust API.' });

  const body = req.body || {};
  if (typeof body.gz !== 'string' || !body.gz) return res.status(400).json({ error: 'Missing file data.' });
  let gz, data;
  try {
    gz = Buffer.from(body.gz, 'base64');
    data = JSON.parse(zlib.gunzipSync(gz, { maxOutputLength: 200 * 1024 * 1024 }).toString('utf8'));
  } catch (e) {
    return res.status(400).json({ error: 'The file is not a valid ForgeApiExport.json.' });
  }
  if (!data || data.format !== 1 || !data.types || !Array.isArray(data.prefabs) || !Array.isArray(data.items)) {
    return res.status(400).json({ error: 'The file is not a ForgeApiExport.json (made by the ForgeApiExport plugin).' });
  }

  const meta = {
    protocol: String(data.protocol || ''), build: String(data.build || ''), oxide: String(data.oxide || ''), generated: String(data.generated || ''),
    uploadedAt: new Date().toISOString(), uploadedBy: user.username || user.id,
    counts: { types: Object.keys(data.types).length, prefabs: data.prefabs.length, items: data.items.length, namespaces: (data.namespaces || []).length },
  };
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE + '.tmp', gz);
  fs.renameSync(FILE + '.tmp', FILE);
  fs.writeFileSync(META, JSON.stringify(meta));
  return res.status(200).json(meta);
}
