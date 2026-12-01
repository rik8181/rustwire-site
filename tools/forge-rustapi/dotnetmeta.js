// Reads the API (types, fields, methods, properties, events) of a .NET assembly straight from the
// file (ECMA-335 metadata). Nothing is executed, so it works on any server (x64 or ARM) without .NET.
'use strict';
const fs = require('fs');

const PRIM = { 0x01: 'System.Void', 0x02: 'System.Boolean', 0x03: 'System.Char', 0x04: 'System.SByte', 0x05: 'System.Byte', 0x06: 'System.Int16', 0x07: 'System.UInt16', 0x08: 'System.Int32', 0x09: 'System.UInt32', 0x0a: 'System.Int64', 0x0b: 'System.UInt64', 0x0c: 'System.Single', 0x0d: 'System.Double', 0x0e: 'System.String', 0x16: 'System.TypedReference', 0x18: 'System.IntPtr', 0x19: 'System.UIntPtr', 0x1c: 'System.Object' };

// coded index kinds: [bits, tables]
const CI = {
  TypeDefOrRef: [2, [0x02, 0x01, 0x1b]],
  HasConstant: [2, [0x04, 0x08, 0x17]],
  HasCustomAttribute: [5, [0x06, 0x04, 0x01, 0x02, 0x08, 0x09, 0x0a, 0x00, 0x0e, 0x17, 0x14, 0x11, 0x1a, 0x1b, 0x20, 0x23, 0x26, 0x27, 0x28, 0x2a, 0x2c, 0x2b]],
  HasFieldMarshal: [1, [0x04, 0x08]],
  HasDeclSecurity: [2, [0x02, 0x06, 0x20]],
  MemberRefParent: [3, [0x02, 0x01, 0x1a, 0x06, 0x1b]],
  HasSemantics: [1, [0x14, 0x17]],
  MethodDefOrRef: [1, [0x06, 0x0a]],
  MemberForwarded: [1, [0x04, 0x06]],
  Implementation: [2, [0x26, 0x23, 0x27]],
  CustomAttributeType: [3, [0x06, 0x0a]],
  ResolutionScope: [2, [0x00, 0x1a, 0x23, 0x01]],
  TypeOrMethodDef: [1, [0x02, 0x06]],
};

// column types: 1/2/4 = fixed bytes, 's' string, 'g' guid, 'b' blob, ['t', table] simple index, ['c', kind] coded index
const T = (t) => ['t', t], C = (k) => ['c', k];
const SCHEMA = {
  0x00: [2, 's', 'g', 'g', 'g'],
  0x01: [C('ResolutionScope'), 's', 's'],
  0x02: [4, 's', 's', C('TypeDefOrRef'), T(0x04), T(0x06)],
  0x03: [T(0x04)],
  0x04: [2, 's', 'b'],
  0x05: [T(0x06)],
  0x06: [4, 2, 2, 's', 'b', T(0x08)],
  0x07: [T(0x08)],
  0x08: [2, 2, 's'],
  0x09: [T(0x02), C('TypeDefOrRef')],
  0x0a: [C('MemberRefParent'), 's', 'b'],
  0x0b: [1, 1, C('HasConstant'), 'b'],
  0x0c: [C('HasCustomAttribute'), C('CustomAttributeType'), 'b'],
  0x0d: [C('HasFieldMarshal'), 'b'],
  0x0e: [2, C('HasDeclSecurity'), 'b'],
  0x0f: [2, 4, T(0x02)],
  0x10: [4, T(0x04)],
  0x11: ['b'],
  0x12: [T(0x02), T(0x14)],
  0x13: [T(0x14)],
  0x14: [2, 's', C('TypeDefOrRef')],
  0x15: [T(0x02), T(0x17)],
  0x16: [T(0x17)],
  0x17: [2, 's', 'b'],
  0x18: [2, T(0x06), C('HasSemantics')],
  0x19: [T(0x02), C('MethodDefOrRef'), C('MethodDefOrRef')],
  0x1a: ['s'],
  0x1b: ['b'],
  0x1c: [2, C('MemberForwarded'), 's', T(0x1a)],
  0x1d: [4, T(0x04)],
  0x1e: [4, 4],
  0x1f: [4],
  0x20: [4, 2, 2, 2, 2, 4, 'b', 's', 's'],
  0x21: [4],
  0x22: [4, 4, 4],
  0x23: [2, 2, 2, 2, 4, 'b', 's', 's', 'b'],
  0x24: [4, T(0x23)],
  0x25: [4, 4, 4, T(0x23)],
  0x26: [4, 's', 'b'],
  0x27: [4, 4, 's', 's', C('Implementation')],
  0x28: [4, 4, 's', C('Implementation')],
  0x29: [T(0x02), T(0x02)],
  0x2a: [2, 2, C('TypeOrMethodDef'), 's'],
  0x2b: [C('MethodDefOrRef'), 'b'],
  0x2c: [T(0x2a), C('TypeDefOrRef')],
};

class Assembly {
  constructor(file) {
    const b = this.b = Buffer.isBuffer(file) ? file : fs.readFileSync(file);
    if (b.readUInt16LE(0) !== 0x5a4d) throw new Error('not a PE file');
    const pe = b.readUInt32LE(0x3c);
    if (b.readUInt32LE(pe) !== 0x4550) throw new Error('not a PE file');
    const nsec = b.readUInt16LE(pe + 6), optSize = b.readUInt16LE(pe + 20), opt = pe + 24;
    const magic = b.readUInt16LE(opt);
    const dd = opt + (magic === 0x20b ? 112 : 96);
    const cliRva = b.readUInt32LE(dd + 14 * 8);
    if (!cliRva) throw new Error('not a .NET assembly');
    this.sections = [];
    for (let i = 0, s = opt + optSize; i < nsec; i++, s += 40) this.sections.push({ va: b.readUInt32LE(s + 12), vs: Math.max(b.readUInt32LE(s + 8), b.readUInt32LE(s + 16)), raw: b.readUInt32LE(s + 20) });
    const cli = this.off(cliRva);
    const md = this.off(b.readUInt32LE(cli + 8));
    if (b.readUInt32LE(md) !== 0x424a5342) throw new Error('bad metadata');
    const vlen = b.readUInt32LE(md + 12);
    let p = md + 16 + vlen + 2;
    const nstreams = b.readUInt16LE(p); p += 2;
    this.streams = {};
    for (let i = 0; i < nstreams; i++) {
      const o = b.readUInt32LE(p), size = b.readUInt32LE(p + 4); p += 8;
      let e = p; while (b[e]) e++;
      const name = b.toString('ascii', p, e);
      p = (e + 4) & ~3;
      this.streams[name] = { o: md + o, size };
    }
    this.readTables();
  }

  off(rva) {
    for (const s of this.sections) if (rva >= s.va && rva < s.va + s.vs) return rva - s.va + s.raw;
    throw new Error('bad RVA ' + rva);
  }

  readTables() {
    const b = this.b, st = this.streams['#~'] || this.streams['#-'];
    let p = st.o + 6;
    const heap = b[p]; p += 2;
    const valid = b.readBigUInt64LE(p); p += 16;
    this.rows = new Array(64).fill(0);
    for (let i = 0; i < 64; i++) if ((valid >> BigInt(i)) & 1n) { this.rows[i] = b.readUInt32LE(p); p += 4; }
    if (heap & 0x40) p += 4; // extra data
    const sz = { s: heap & 1 ? 4 : 2, g: heap & 2 ? 4 : 2, b: heap & 4 ? 4 : 2 };
    const colSize = (c) => {
      if (typeof c === 'number') return c;
      if (typeof c === 'string') return sz[c];
      if (c[0] === 't') return this.rows[c[1]] < 65536 ? 2 : 4;
      const [bits, tabs] = CI[c[1]];
      const max = Math.max(...tabs.map((t) => this.rows[t]));
      return max < (1 << (16 - bits)) ? 2 : 4;
    };
    this.tab = {};
    for (let t = 0; t < 64; t++) {
      if (!this.rows[t]) continue;
      const sch = SCHEMA[t];
      if (!sch) throw new Error('unknown metadata table 0x' + t.toString(16));
      const sizes = sch.map(colSize), rowSize = sizes.reduce((a, x) => a + x, 0);
      this.tab[t] = { o: p, n: this.rows[t], sch, sizes, rowSize };
      p += rowSize * this.rows[t];
    }
  }

  // row is 1-based; returns array of raw column values
  row(t, r) {
    const tb = this.tab[t]; if (!tb || r < 1 || r > tb.n) return null;
    let p = tb.o + (r - 1) * tb.rowSize; const out = [];
    for (let i = 0; i < tb.sizes.length; i++) {
      const s = tb.sizes[i];
      out.push(s === 1 ? this.b[p] : s === 2 ? this.b.readUInt16LE(p) : this.b.readUInt32LE(p));
      p += s;
    }
    return out;
  }

  str(i) {
    const st = this.streams['#Strings']; let p = st.o + i, e = p;
    while (this.b[e]) e++;
    return this.b.toString('utf8', p, e);
  }

  blob(i) {
    const st = this.streams['#Blob']; const r = { b: this.b, p: st.o + i };
    const len = uncompress(r);
    return { b: this.b, p: r.p, end: r.p + len };
  }

  // all string literals in code (#US heap)
  userStrings() {
    const st = this.streams['#US']; if (!st) return [];
    const out = []; const r = { b: this.b, p: st.o + 1 }; const end = st.o + st.size;
    while (r.p < end) {
      const len = uncompress(r); if (!len) continue;
      const n = len - 1; out.push(this.b.toString('utf16le', r.p, r.p + (n & ~1))); r.p += len;
    }
    return out;
  }
}

function uncompress(r) {
  const a = r.b[r.p];
  if ((a & 0x80) === 0) { r.p += 1; return a; }
  if ((a & 0xc0) === 0x80) { const v = ((a & 0x3f) << 8) | r.b[r.p + 1]; r.p += 2; return v; }
  const v = ((a & 0x1f) << 24) | (r.b[r.p + 1] << 16) | (r.b[r.p + 2] << 8) | r.b[r.p + 3]; r.p += 4; return v >>> 0;
}

const stripTick = (n) => { const i = n.indexOf('`'); return i >= 0 ? n.slice(0, i) : n; };

// Builds the API of one assembly. opts.publicOnly: only public types and members (used for UnityEngine).
function extract(file, opts = {}) {
  const A = new Assembly(file);
  const nT = A.rows[0x02];
  const enclosing = new Map();
  for (let r = 1; r <= A.rows[0x29]; r++) { const [nested, encl] = A.row(0x29, r); enclosing.set(nested, encl); }
  const gp = new Map(); // owner key -> names by number
  for (let r = 1; r <= A.rows[0x2a]; r++) {
    const [num, , owner, name] = A.row(0x2a, r);
    const key = (owner & 1 ? 'm' : 't') + (owner >>> 1);
    if (!gp.has(key)) gp.set(key, []);
    gp.get(key)[num] = A.str(name);
  }
  const tdName = new Map();
  const typeDefName = (r) => {
    if (tdName.has(r)) return tdName.get(r);
    const row = A.row(0x02, r); if (!row) return '';
    let n = stripTick(A.str(row[1]));
    const enc = enclosing.get(r);
    n = enc ? typeDefName(enc) + '.' + n : (A.str(row[2]) ? A.str(row[2]) + '.' : '') + n;
    tdName.set(r, n); return n;
  };
  const typeRefName = (r, depth = 0) => {
    const row = A.row(0x01, r); if (!row || depth > 20) return '';
    const scope = row[0], tag = scope & 3, idx = scope >>> 2;
    const n = stripTick(A.str(row[1])), ns = A.str(row[2]);
    if (tag === 3) return typeRefName(idx, depth + 1) + '.' + n;
    return (ns ? ns + '.' : '') + n;
  };
  let ctxType = 0, ctxMethod = 0;
  const genName = (kind, num) => { const l = gp.get(kind === 't' ? 't' + ctxType : 'm' + ctxMethod); return (l && l[num]) || (kind === 't' ? 'T' : 'M') + num; };
  const tdor = (coded) => {
    const tag = coded & 3, idx = coded >>> 2;
    if (tag === 0) return typeDefName(idx);
    if (tag === 1) return typeRefName(idx);
    const row = A.row(0x1b, idx); if (!row) return '';
    return sigType(A.blob(row[0]));
  };
  const sigType = (r, depth = 0) => {
    if (r.p >= r.end || depth > 40) return '';
    const e = r.b[r.p++];
    if (PRIM[e]) return PRIM[e];
    switch (e) {
      case 0x0f: return sigType(r, depth + 1) + '*';
      case 0x10: return sigType(r, depth + 1);
      case 0x11: case 0x12: return tdor(uncompress(r));
      case 0x13: return genName('t', uncompress(r));
      case 0x1e: return genName('m', uncompress(r));
      case 0x1d: return sigType(r, depth + 1) + '[]';
      case 0x14: { const el = sigType(r, depth + 1); const rank = uncompress(r); const ns = uncompress(r); for (let i = 0; i < ns; i++) uncompress(r); const nl = uncompress(r); for (let i = 0; i < nl; i++) uncompress(r); return el + '[' + ','.repeat(Math.max(0, rank - 1)) + ']'; }
      case 0x15: { r.p++; const base = tdor(uncompress(r)); const n = uncompress(r); const args = []; for (let i = 0; i < n; i++) args.push(sigType(r, depth + 1)); return base + '<' + args.join(',') + '>'; }
      case 0x1b: { methodSig(r); return 'System.IntPtr'; }
      case 0x1f: case 0x20: uncompress(r); return sigType(r, depth + 1);
      case 0x45: case 0x41: return sigType(r, depth + 1);
      default: return '';
    }
  };
  const methodSig = (r) => {
    const cc = r.b[r.p++];
    if (cc & 0x10) uncompress(r);
    const n = uncompress(r);
    const ret = sigType(r);
    return { n, ret };
  };

  const range = (t, listCol, r, total) => {
    const start = A.row(t, r)[listCol];
    const next = r < A.rows[t] ? A.row(t, r + 1)[listCol] : total + 1;
    return [start, next];
  };
  // property / event maps: typedef -> [start, end)
  const mapRanges = (mapTab, targetTab) => {
    const m = new Map(); const n = A.rows[mapTab];
    for (let r = 1; r <= n; r++) {
      const [parent, start] = A.row(mapTab, r);
      const end = r < n ? A.row(mapTab, r + 1)[1] : A.rows[targetTab] + 1;
      m.set(parent, [start, end]);
    }
    return m;
  };
  const props = mapRanges(0x15, 0x17), events = mapRanges(0x12, 0x14);
  const accessorPublic = new Map(); // property/event -> public?
  for (let r = 1; r <= A.rows[0x18]; r++) {
    const [, method, assoc] = A.row(0x18, r);
    const mrow = A.row(0x06, method); if (!mrow) continue;
    const pub = (mrow[2] & 7) === 6;
    const key = (assoc & 1 ? 'p' : 'e') + (assoc >>> 1);
    accessorPublic.set(key, accessorPublic.get(key) || pub);
  }

  const types = {}, namespaces = new Set();
  for (let r = 1; r <= nT; r++) {
    const row = A.row(0x02, r);
    const flags = row[0], rawName = A.str(row[1]);
    if (rawName === '<Module>' || rawName.indexOf('<') >= 0) continue;
    const vis = flags & 7;
    const enc = enclosing.get(r);
    if (opts.publicOnly) {
      if (enc ? vis !== 2 : vis !== 1) continue;
      let e = enc, ok = true; while (e) { const er = A.row(0x02, e); const ev = er[0] & 7; if (enclosing.get(e) ? ev !== 2 : ev !== 1) { ok = false; break; } e = enclosing.get(e); }
      if (!ok) continue;
    }
    ctxType = r; ctxMethod = 0;
    let name = typeDefName(r);
    const g = gp.get('t' + r);
    if (g && g.length) name += '<' + g.join(',') + '>';
    if (types[name]) continue;
    let top = r; while (enclosing.get(top)) top = enclosing.get(top);
    const ns = A.str(A.row(0x02, top)[2]); if (ns) namespaces.add(ns);
    const base = row[3] ? tdor(row[3]) : '';
    const k = flags & 0x20 ? 'i' : base === 'System.Enum' ? 'e' : base === 'System.ValueType' && name !== 'System.Enum' ? 's' : 'c';
    const members = [], seen = new Set();
    const add = (e) => { if (e && !seen.has(e)) { seen.add(e); members.push(e); } };

    const [f0, f1] = range(0x02, 4, r, A.rows[0x04]);
    for (let f = f0; f < f1; f++) {
      const fr = A.row(0x04, f); if (!fr) continue;
      const fname = A.str(fr[1]); if (fname.indexOf('<') >= 0) continue;
      if (opts.publicOnly && (fr[0] & 7) !== 6) continue;
      const s = A.blob(fr[2]); s.p++;
      add(fname + ':' + sigType(s));
    }
    const [m0, m1] = range(0x02, 5, r, A.rows[0x06]);
    for (let m = m0; m < m1; m++) {
      const mr = A.row(0x06, m); if (!mr) continue;
      const mname = A.str(mr[3]); if (mname.indexOf('<') >= 0) continue;
      const mflags = mr[2];
      if (opts.publicOnly && (mflags & 7) !== 6) continue;
      ctxMethod = m;
      const sig = methodSig(A.blob(mr[4]));
      if (mname === '.ctor') { add('.ctor/' + sig.n); continue; }
      if (mname === '.cctor') continue;
      if ((mflags & 0x800) && !mname.startsWith('op_')) continue; // property/event accessors
      add(mname + '/' + sig.n + ':' + sig.ret);
    }
    ctxMethod = 0;
    const pr = props.get(r);
    if (pr) for (let p = pr[0]; p < pr[1]; p++) {
      const prow = A.row(0x17, p); if (!prow) continue;
      const pname = A.str(prow[1]); if (pname.indexOf('<') >= 0) continue;
      if (opts.publicOnly && !accessorPublic.get('p' + p)) continue;
      const s = A.blob(prow[2]); s.p++; uncompress(s);
      add(pname + ':' + sigType(s));
    }
    const ev = events.get(r);
    if (ev) for (let e = ev[0]; e < ev[1]; e++) {
      const erow = A.row(0x14, e); if (!erow) continue;
      const ename = A.str(erow[1]); if (ename.indexOf('<') >= 0) continue;
      if (opts.publicOnly && !accessorPublic.get('e' + e)) continue;
      add(ename + ':event');
    }
    types[name] = { b: base, k, m: members };
  }

  // literal constant of a field, e.g. Rust.Protocol.network
  const constant = (typeName, fieldName) => {
    for (let r = 1; r <= nT; r++) {
      if (typeDefName(r) !== typeName) continue;
      const [f0, f1] = range(0x02, 4, r, A.rows[0x04]);
      for (let f = f0; f < f1; f++) {
        if (A.str(A.row(0x04, f)[1]) !== fieldName) continue;
        for (let c = 1; c <= A.rows[0x0b]; c++) {
          const [type, , parent, value] = A.row(0x0b, c);
          if ((parent & 3) !== 0 || parent >>> 2 !== f) continue;
          const v = A.blob(value);
          if (type === 0x08) return String(A.b.readInt32LE(v.p));
          if (type === 0x09) return String(A.b.readUInt32LE(v.p));
          if (type === 0x0e) return A.b.toString('utf16le', v.p, v.end);
        }
      }
    }
    return '';
  };

  let asmName = '';
  if (A.rows[0x20]) asmName = A.str(A.row(0x20, 1)[7]);
  return { name: asmName, types, namespaces: [...namespaces], constant, userStrings: () => A.userStrings() };
}

module.exports = { extract, Assembly };
