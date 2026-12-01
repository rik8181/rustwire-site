#!/usr/bin/env node
// Plugin Forge — keeps the "current Rust API" up to date automatically.
//
// 1. Asks Steam (anonymous login, like SteamCMD) for the current Rust Dedicated Server build.
// 2. Asks GitHub for the latest Oxide.Rust release.
// 3. If either changed: downloads only the game's code files (RustDedicated_Data/Managed/*.dll,
//    about 150 MB, not the whole 10+ GB server), puts the Oxide files over them and reads the API
//    (types, fields, methods, properties, namespaces, protocol) straight from the DLLs.
// 4. Adds the prefab paths (from the game code and corrosionhour.com) and item shortnames.
// 5. Writes rust-api.json.gz + rust-api.meta.json into FORGE_DATA_DIR, where /api/rustapi serves it.
//
// Usage: node update.js [--force] [--check]
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { extract } = require('./dotnetmeta');
let ContentManifest = null;

const APP = 258550;
const DATA = process.env.FORGE_DATA_DIR || path.join(os.homedir(), 'forge-data');
const WORK = process.env.FORGE_WORK_DIR || path.join(__dirname, 'work');
const FILE = path.join(DATA, 'rust-api.json.gz');
const META = path.join(DATA, 'rust-api.meta.json');
const FORCE = process.argv.includes('--force');
const CHECK = process.argv.includes('--check');
const UA = { 'User-Agent': 'RustWire-PluginForge/1.0 (+https://rustwire.co.uk/forge)' };

const log = (...a) => console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), ...a);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

function withTimeout(p, ms, what) {
  let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(what + ' timed out')), ms); })]).finally(() => clearTimeout(t));
}

async function steamLogin() {
  const SteamUser = require('steam-user');
  ContentManifest = require('steam-user/components/content_manifest.js');
  const client = new SteamUser({ enablePicsCache: false, autoRelogin: false });
  await withTimeout(new Promise((res, rej) => {
    client.once('loggedOn', res);
    client.once('error', rej);
    client.logOn({ anonymous: true });
  }), 60000, 'Steam login');
  return client;
}

async function steamInfo(client) {
  const { apps } = await withTimeout(client.getProductInfo([APP], [], true), 60000, 'Steam app info');
  const info = apps[APP] && apps[APP].appinfo;
  if (!info || !info.depots) throw new Error('Steam returned no app info for the Rust server');
  const build = String(info.depots.branches && info.depots.branches.public && info.depots.branches.public.buildid || '');
  const depots = [];
  for (const [id, d] of Object.entries(info.depots)) {
    if (!/^\d+$/.test(id) || !d || !d.manifests || !d.manifests.public) continue;
    const osl = String((d.config && d.config.oslist) || '');
    if (osl && !osl.split(',').includes('linux')) continue;
    const m = d.manifests.public;
    depots.push({ id: Number(id), manifest: String(typeof m === 'object' ? m.gid : m) });
  }
  if (!build || !depots.length) throw new Error('Could not find the Linux server depot on Steam');
  return { build, depots };
}

async function oxideLatest() {
  const r = await fetch('https://api.github.com/repos/OxideMod/Oxide.Rust/releases/latest', { headers: { ...UA, Accept: 'application/vnd.github+json' } });
  if (!r.ok) throw new Error('GitHub (Oxide release) answered ' + r.status);
  const j = await r.json();
  const assets = j.assets || [];
  const a = assets.find((x) => /linux/i.test(x.name) && /\.zip$/i.test(x.name)) || assets.find((x) => /\.zip$/i.test(x.name));
  if (!a) throw new Error('The latest Oxide release has no zip file');
  return { version: String(j.tag_name || j.name || '').replace(/^v/i, ''), url: a.browser_download_url, published: j.published_at || '' };
}

const MANAGED_RE = /(^|[\\/])RustDedicated_Data[\\/]Managed[\\/]([^\\/]+\.dll)$/i;

async function downloadManaged(client, depots, dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  let n = 0, bytes = 0;
  for (const d of depots) {
    let manifest;
    try {
      // getRawManifest has no 10 s limit (getManifest has), the manifest of the server depot is big
      const raw = await withTimeout(client.getRawManifest(APP, d.id, d.manifest, 'public'), 300000, 'Steam manifest ' + d.id);
      manifest = ContentManifest.parse(raw.manifest);
      if (manifest.filenames_encrypted) ContentManifest.decryptFilenames(manifest, (await client.getDepotDecryptionKey(APP, d.id)).key);
    }
    catch (e) { log('  depot', d.id, 'skipped:', e.message); continue; }
    const files = (manifest.files || []).filter((f) => MANAGED_RE.test(String(f.filename || '')));
    for (const f of files) {
      const name = String(f.filename).match(MANAGED_RE)[2];
      await withTimeout(client.downloadFile(APP, d.id, f, path.join(dir, name)), 600000, 'download ' + name);
      n++; bytes += Number(f.size || 0);
    }
    log('  depot', d.id + ':', files.length, 'files');
  }
  if (!n) throw new Error('No game code files (RustDedicated_Data/Managed) were found in the Steam depots');
  log('Downloaded', n, 'files,', (bytes / 1048576).toFixed(1), 'MB');
}

async function applyOxide(url, dir) {
  const AdmZip = require('adm-zip');
  const r = await fetch(url, { headers: UA, redirect: 'follow' });
  if (!r.ok) throw new Error('Oxide download answered ' + r.status);
  const zip = new AdmZip(Buffer.from(await r.arrayBuffer()));
  let n = 0;
  for (const e of zip.getEntries()) {
    const m = e.entryName.match(MANAGED_RE);
    if (!m || e.isDirectory) continue;
    fs.writeFileSync(path.join(dir, m[2]), e.getData()); n++;
  }
  log('Oxide files added:', n);
}

// Which DLLs to read. Rust/Facepunch/Oxide code: everything (plugins use private members via reflection too).
// Unity and Newtonsoft: public API only.
function pickAssemblies(dir) {
  const all = fs.readdirSync(dir).filter((f) => /\.dll$/i.test(f));
  const full = all.filter((f) => /^(Assembly-CSharp(-firstpass)?|Rust\..+|Facepunch\..+|Oxide\..+)\.dll$/i.test(f));
  const pub = all.filter((f) => /^(UnityEngine\.(CoreModule|PhysicsModule|AIModule|AnimationModule|TerrainModule|UIModule|ParticleSystemModule|AudioModule|JSONSerializeModule)|Newtonsoft\.Json)\.dll$/i.test(f));
  // Assembly-CSharp first so its types win on duplicates
  full.sort((a, b) => (/^Assembly-CSharp\.dll$/i.test(b) - /^Assembly-CSharp\.dll$/i.test(a)) || a.localeCompare(b));
  return { full, pub };
}

async function scrape(url) {
  const r = await fetch(url, { headers: { ...UA, Accept: 'text/html' } });
  if (!r.ok) throw new Error(url + ' answered ' + r.status);
  return (await r.text()).replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ');
}

const PREFAB_RE = /assets\/[a-z0-9_\-\/. ()]+?\.prefab/gi;

async function webPrefabs() {
  const html = await scrape('https://www.corrosionhour.com/rust-prefab-list/');
  return [...new Set((html.match(PREFAB_RE) || []).map((s) => s.toLowerCase().trim()))];
}

async function webItems() {
  const html = await scrape('https://www.corrosionhour.com/rust-item-list/');
  const items = new Set();
  for (const row of html.split(/<tr[\s>]/i).slice(1)) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
    for (let i = 0; i + 1 < cells.length; i++) {
      if (/^[a-z0-9][a-z0-9._\-]*$/.test(cells[i]) && /^-?\d{3,}$/.test(cells[i + 1])) { items.add(cells[i]); break; }
    }
  }
  return [...items];
}

async function main() {
  fs.mkdirSync(DATA, { recursive: true });
  const old = readJson(META) || {};

  log('Checking Steam for the current Rust server build...');
  const client = await steamLogin();
  try {
    const steam = await steamInfo(client);
    log('Rust server build:', steam.build, '(stored:', (old.steamBuild || 'none') + ')');
    let oxide = null;
    try { oxide = await oxideLatest(); log('Oxide:', oxide.version, '(stored:', (old.oxide || 'none') + ')'); }
    catch (e) { log('Oxide check failed:', e.message); }

    const changed = steam.build !== old.steamBuild || (oxide && oxide.version !== old.oxide);
    if (!changed && !FORCE) { log('Up to date — nothing to do.'); return; }
    if (CHECK) { log('An update is available (run without --check to install it).'); return; }

    const dir = path.join(WORK, 'Managed');
    log('Downloading the game code files from Steam...');
    await downloadManaged(client, steam.depots, dir);
    if (oxide) await applyOxide(oxide.url, dir);

    log('Reading the API from the DLLs...');
    const { full, pub } = pickAssemblies(dir);
    const types = {}, namespaces = new Set(), prefabs = new Set();
    let protocol = '', members = 0;
    for (const [list, publicOnly] of [[full, false], [pub, true]]) {
      for (const f of list) {
        let r;
        try { r = extract(path.join(dir, f), { publicOnly }); } catch (e) { log('  skipped', f + ':', e.message); continue; }
        for (const [k, v] of Object.entries(r.types)) if (!types[k]) { types[k] = v; members += v.m.length; }
        r.namespaces.forEach((n) => namespaces.add(n));
        if (!protocol) protocol = r.constant('Rust.Protocol', 'network');
        if (!publicOnly) for (const s of r.userStrings()) { const m = s.match(/^assets\/.+\.prefab$/i); if (m) prefabs.add(s.toLowerCase()); }
      }
    }
    const minTypes = Number(process.env.FORGE_MIN_TYPES || 1000);
    if (Object.keys(types).length < minTypes || (minTypes >= 1000 && !types.BasePlayer)) throw new Error('The API looks incomplete (' + Object.keys(types).length + ' types) — not replacing the current one');
    log('Types:', Object.keys(types).length, 'members:', members, 'namespaces:', namespaces.size, 'protocol:', protocol || '?');

    const prev = (() => { try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(FILE)).toString('utf8')); } catch { return null; } })();
    let items = [];
    try { const w = await webPrefabs(); w.forEach((p) => prefabs.add(p)); log('Prefabs from corrosionhour.com:', w.length); }
    catch (e) { log('Prefab list download failed:', e.message); }
    // a manual export from a real server has the complete prefab list — keep it
    if (prev && prev.source !== 'auto' && Array.isArray(prev.prefabs)) prev.prefabs.forEach((p) => prefabs.add(p));
    if (prefabs.size < 2000 && prev && Array.isArray(prev.prefabs)) { prev.prefabs.forEach((p) => prefabs.add(p)); log('Kept the previous prefab list too.'); }
    try { items = await webItems(); log('Items from corrosionhour.com:', items.length); }
    catch (e) { log('Item list download failed:', e.message); }
    if (items.length < 300) { items = prev && Array.isArray(prev.items) ? prev.items : items; log('Using the previous item list (' + items.length + ').'); }

    const generated = new Date().toISOString();
    const data = {
      format: 1, generated, protocol, build: steam.build, oxide: oxide ? oxide.version : (old.oxide || ''), source: 'auto',
      namespaces: [...namespaces].sort(), types, prefabs: [...prefabs].sort(), items: [...new Set(items)].sort(),
    };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(data)), { level: 9 });
    const meta = {
      protocol, build: steam.build, steamBuild: steam.build, oxide: data.oxide, generated, uploadedAt: generated, uploadedBy: 'automatic (Steam)', source: 'auto',
      counts: { types: Object.keys(types).length, prefabs: data.prefabs.length, items: data.items.length, namespaces: data.namespaces.length },
    };
    fs.writeFileSync(FILE + '.tmp', gz); fs.renameSync(FILE + '.tmp', FILE);
    fs.writeFileSync(META + '.tmp', JSON.stringify(meta)); fs.renameSync(META + '.tmp', META);
    fs.rmSync(dir, { recursive: true, force: true });
    log('Done:', (gz.length / 1048576).toFixed(1), 'MB written to', FILE);
  } finally {
    try { client.logOff(); } catch {}
  }
}

main().then(() => setTimeout(() => process.exit(0), 500)).catch((e) => { log('ERROR:', e && e.stack || e); process.exit(1); });
