// Experiment: kde v krátké české próze leží úspora proti UTF-8.
// Seznamy slov a koncovek se čtou z JOURNAL.md, aby se po měření nedaly tiše změnit.
// Abeceda charset6 (indexy zmrazené před během):
//   0–37  písmena a–z bez q,w,x, pak á č ď é ě í ň ó ř š ť ú ů ý ž
//   38 mezera, 39 LF
//   40–50  . , ! ? : ; - ' „ “ —
//   51–60  číslice 0–9
//   61 SHIFT, 62 ESC + 16bit kódový bod, 63 MORPH

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Encoder, Decoder, cumFromCounts } from './range.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'experiment', 'data');
const outDir = path.join(root, 'experiment', 'out');
const journalPath = path.join(root, 'JOURNAL.md');

const LETTERS = [
  'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p',
  'r', 's', 't', 'u', 'v', 'y', 'z',
  'á', 'č', 'ď', 'é', 'ě', 'í', 'ň', 'ó', 'ř', 'š', 'ť', 'ú', 'ů', 'ý', 'ž',
];
const PUNCT = ['.', ',', '!', '?', ':', ';', '-', "'", '„', '“', '—'];
const DIGITS = [...'0123456789'];

if (LETTERS.length !== 38) throw new Error('letter budget');
if (PUNCT.length !== 11) throw new Error('punct budget');

const SYM_SHIFT = 61;
const SYM_ESC = 62;
const SYM_MORPH = 63;

const SYM_CHAR = new Array(64).fill(null);
const CHAR = new Map();
LETTERS.forEach((ch, i) => { SYM_CHAR[i] = ch; CHAR.set(ch, i); });
SYM_CHAR[38] = ' ';
CHAR.set(' ', 38);
SYM_CHAR[39] = '\n';
CHAR.set('\n', 39);
PUNCT.forEach((ch, i) => { SYM_CHAR[40 + i] = ch; CHAR.set(ch, 40 + i); });
DIGITS.forEach((ch, i) => { SYM_CHAR[51 + i] = ch; CHAR.set(ch, 51 + i); });

const CHAPTERS = [
  'Úvod', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX',
  'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII',
];
const TRAIN_N = 3;

function parseFrozenLists(md) {
  const wordLine = md.split('\n').find((line) => line.startsWith('pro při bez pod nad než'));
  const endLine = md.split('\n').find((line) => line.startsWith('ovat, oval,'));
  if (!wordLine || !endLine) throw new Error('v JOURNAL.md chybí zmrazené seznamy');
  const words = wordLine.trim().split(/\s+/);
  const endings = endLine.trim().split(/,\s*/);
  // Rozpočet byl 64 slotů po 6 bitech. Platí zapsaný seznam, i když je kratší.
  if (words.length < 1 || words.length > 64) throw new Error(`funkčních slov je ${words.length}`);
  if (endings.length !== 16) throw new Error(`koncovek je ${endings.length}, čekám 16`);
  const byLen = endings.map((e, i) => ({ e, i })).sort((a, b) => b.e.length - a.e.length || a.i - b.i);
  return { words, endings, endingsByLen: byLen.map((x) => x.e) };
}

class BitWriter {
  constructor() { this.bytes = []; this.acc = 0; this.n = 0; this.bits = 0; }
  write(value, bits) {
    if (!Number.isInteger(bits) || bits < 0 || bits > 24) throw new Error('bits');
    for (let i = bits - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((value >>> i) & 1);
      this.n++;
      this.bits++;
      if (this.n === 8) { this.bytes.push(this.acc & 255); this.acc = 0; this.n = 0; }
    }
  }
  writeBig(code, len) {
    for (let i = len - 1; i >= 0; i--) this.write(Number((code >> BigInt(i)) & 1n), 1);
  }
  pack() {
    if (this.n) this.bytes.push((this.acc << (8 - this.n)) & 255);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(this.bits);
    return Buffer.concat([head, Buffer.from(this.bytes)]);
  }
}

class BitReader {
  constructor(payload, bitLength) { this.buf = payload; this.bitLength = bitLength; this.pos = 0; }
  remaining() { return this.bitLength - this.pos; }
  read(n) {
    if (n > this.remaining()) throw new Error(`overread ${n} > ${this.remaining()}`);
    let v = 0;
    for (let i = 0; i < n; i++) {
      const byte = this.buf[this.pos >> 3] ?? 0;
      v = (v << 1) | ((byte >> (7 - (this.pos & 7))) & 1);
      this.pos++;
    }
    return v;
  }
}

function openPacked(buf) {
  if (buf.length < 4) throw new Error('short pack');
  const bitLength = buf.readUInt32BE(0);
  const need = 4 + Math.ceil(bitLength / 8);
  if (buf.length !== need) throw new Error(`pack size ${buf.length} != ${need}`);
  return new BitReader(buf.subarray(4), bitLength);
}

function spellOps(text) {
  const ops = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    const low = ch.toLowerCase();
    const sym = [...low].length === 1 ? CHAR.get(low) : undefined;
    if (sym == null) ops.push({ esc: cp });
    else if (ch !== low) ops.push({ sym: SYM_SHIFT }, { sym });
    else ops.push({ sym });
  }
  return ops;
}

function costOps(ops) {
  let n = 0;
  for (const op of ops) n += op.esc != null ? 22 : 6;
  return n;
}

function emitOps(bw, ops) {
  for (const op of ops) {
    if (op.esc != null) { bw.write(SYM_ESC, 6); bw.write(op.esc, 16); }
    else bw.write(op.sym, 6);
  }
}

function encodeCharset(text) {
  const bw = new BitWriter();
  emitOps(bw, spellOps(text));
  return bw.pack();
}

function wordCase(word) {
  const chars = [...word];
  const lower = chars.map((c) => c.toLowerCase()).join('');
  const upperFirst = chars.length > 0 && chars[0] !== chars[0].toLowerCase()
    && chars.slice(1).every((c) => c === c.toLowerCase());
  const allLower = word === lower;
  if (allLower) return { lower, cap: 0 };
  if (upperFirst) return { lower, cap: 1 };
  return null;
}

function encodeMorph(text, words, endingsByLen) {
  const wordIndex = new Map(words.map((w, i) => [w, i]));
  const bw = new BitWriter();
  const stats = { functionHits: 0, endingHits: 0, functionSaved: 0, endingSaved: 0, functionBits: 0, endingBits: 0, spellBits: 0 };
  const chars = [...text];
  let i = 0;
  const isLetter = (ch) => /\p{L}/u.test(ch);
  while (i < chars.length) {
    if (!isLetter(chars[i])) {
      emitOps(bw, spellOps(chars[i]));
      stats.spellBits += costOps(spellOps(chars[i]));
      i++;
      continue;
    }
    let j = i + 1;
    while (j < chars.length && isLetter(chars[j])) j++;
    const word = chars.slice(i, j).join('');
    const spell = spellOps(word);
    const spellCost = costOps(spell);
    let best = { cost: spellCost, emit: () => emitOps(bw, spell), kind: 'spell', saved: 0 };
    const cased = wordCase(word);
    if (cased) {
      const idx = wordIndex.get(cased.lower);
      if (idx != null) {
        const cost = 14;
        if (cost < best.cost) best = { cost, kind: 'fn', saved: spellCost - cost, emit: () => {
          bw.write(SYM_MORPH, 6); bw.write(0, 1); bw.write(idx, 6); bw.write(cased.cap, 1);
        } };
      }
      for (let e = 0; e < endingsByLen.length; e++) {
        const ending = endingsByLen[e];
        if (!cased.lower.endsWith(ending)) continue;
        const stem = cased.lower.slice(0, cased.lower.length - ending.length);
        const stemChars = [...stem];
        if (stemChars.length < 3 || stemChars.length > 15) continue;
        if (!stemChars.every((ch) => CHAR.has(ch) && LETTERS.includes(ch))) continue;
        const cost = 16 + 6 * stemChars.length;
        if (cost < best.cost) {
          const endIndex = endingsByLen.indexOf(ending);
          best = { cost, kind: 'end', saved: spellCost - cost, emit: () => {
            bw.write(SYM_MORPH, 6);
            bw.write(1, 1);
            bw.write(endIndex, 4);
            bw.write(stemChars.length, 4);
            bw.write(cased.cap, 1);
            for (const ch of stemChars) bw.write(CHAR.get(ch), 6);
          } };
        }
        break;
      }
    }
    best.emit();
    if (best.kind === 'fn') {
      stats.functionHits++;
      stats.functionSaved += best.saved;
      stats.functionBits += best.cost;
    } else if (best.kind === 'end') {
      stats.endingHits++;
      stats.endingSaved += best.saved;
      stats.endingBits += best.cost;
    } else stats.spellBits += spellCost;
    i = j;
  }
  return { buf: bw.pack(), stats };
}

function decodeText(buf, words, endingsByLen) {
  const br = openPacked(buf);
  let out = '';
  while (br.remaining() > 0) {
    const sym = br.read(6);
    if (sym === SYM_SHIFT) {
      const s2 = br.read(6);
      const ch = SYM_CHAR[s2];
      if (!ch) throw new Error('shift target');
      out += ch.toUpperCase();
    } else if (sym === SYM_ESC) {
      out += String.fromCodePoint(br.read(16));
    } else if (sym === SYM_MORPH) {
      const kind = br.read(1);
      if (kind === 0) {
        const index = br.read(6);
        const cap = br.read(1);
        let w = words[index];
        if (w == null) throw new Error('word index');
        if (cap) w = [...w][0].toUpperCase() + [...w].slice(1).join('');
        out += w;
      } else {
        const ei = br.read(4);
        const sl = br.read(4);
        const cap = br.read(1);
        let stem = '';
        for (let k = 0; k < sl; k++) {
          const ch = SYM_CHAR[br.read(6)];
          if (!ch || !LETTERS.includes(ch)) throw new Error('stem symbol');
          stem += ch;
        }
        const ending = endingsByLen[ei];
        if (!ending) throw new Error('ending index');
        let w = stem + ending;
        if (cap) w = [...w][0].toUpperCase() + [...w].slice(1).join('');
        out += w;
      }
    } else {
      const ch = SYM_CHAR[sym];
      if (ch == null) throw new Error('bad symbol ' + sym);
      out += ch;
    }
  }
  return out;
}

function lz77Tokens(buf) {
  const tokens = [];
  const W = 255;
  // First three bytes -> positions in the current window. Encoder compares the
  // byte the decoder would actually copy, including overlapping runs.
  const heads = new Map();
  const keyOf = (i) => (buf[i] << 16) | (buf[i + 1] << 8) | buf[i + 2];
  for (let i = 0; i < buf.length;) {
    let bestLen = 0;
    let bestDist = 0;
    if (i + 2 < buf.length) {
      const arr = heads.get(keyOf(i));
      if (arr) {
        const minJ = i - W;
        let start = 0;
        while (start < arr.length && arr[start] < minJ) start++;
        if (start > 0) arr.splice(0, start);
        for (let p = arr.length - 1; p >= 0; p--) {
          const j = arr[p];
          const dist = i - j;
          if (dist < 1 || dist > W) continue;
          const maxL = Math.min(258, buf.length - i);
          let l = 0;
          while (l < maxL && buf[i - dist + (l % dist)] === buf[i + l]) l++;
          if (l > bestLen) { bestLen = l; bestDist = dist; }
        }
      }
    }
    if (bestLen >= 3) {
      for (let k = 0; k < bestLen && i + k + 2 < buf.length; k++) {
        const key = keyOf(i + k);
        let arr = heads.get(key);
        if (!arr) heads.set(key, arr = []);
        arr.push(i + k);
      }
      tokens.push({ d: bestDist, l: bestLen });
      i += bestLen;
    } else {
      if (i + 2 < buf.length) {
        const key = keyOf(i);
        let arr = heads.get(key);
        if (!arr) heads.set(key, arr = []);
        arr.push(i);
      }
      tokens.push({ b: buf[i] });
      i++;
    }
  }
  return tokens;
}

function lz77Encode(input) {
  const buf = Buffer.from(input);
  const tokens = lz77Tokens(buf);
  const out = [buf.length >>> 24, (buf.length >>> 16) & 255, (buf.length >>> 8) & 255, buf.length & 255];
  for (let p = 0; p < tokens.length;) {
    const chunk = tokens.slice(p, p + 8);
    let flags = 0;
    const payload = [];
    chunk.forEach((t, idx) => {
      if (t.b == null) {
        flags |= 1 << (7 - idx);
        payload.push(t.d & 255, (t.l - 3) & 255);
      } else payload.push(t.b & 255);
    });
    out.push(flags, ...payload);
    p += chunk.length;
  }
  return Buffer.from(out);
}

function lz77Decode(packed) {
  const target = packed.readUInt32BE(0);
  const out = Buffer.alloc(target);
  let o = 0;
  let pos = 4;
  while (o < target) {
    const flags = packed[pos++];
    for (let bit = 0; bit < 8 && o < target; bit++) {
      if ((flags & (1 << (7 - bit))) === 0) out[o++] = packed[pos++];
      else {
        const dist = packed[pos++];
        const len = packed[pos++] + 3;
        if (dist < 1 || dist > o) throw new Error('bad dist');
        for (let k = 0; k < len; k++) out[o] = out[o - dist], o++;
      }
    }
  }
  if (pos !== packed.length) throw new Error(`lz tail ${packed.length - pos}`);
  return out.toString('utf8');
}

function huffmanTree(freq) {
  const heap = [];
  let seq = 0;
  for (const [sym, w] of freq) {
    if (w > 0) heap.push({ w, sym, seq: seq++ });
  }
  if (heap.length === 0) heap.push({ w: 1, sym: 256, seq: seq++ });
  if (heap.length === 1) {
    return new Map([[heap[0].sym, { code: 0n, len: 1 }]]);
  }
  while (heap.length > 1) {
    heap.sort((a, b) => a.w - b.w || a.seq - b.seq);
    const a = heap.shift();
    const b = heap.shift();
    heap.push({ w: a.w + b.w, seq: seq++, left: a, right: b });
  }
  const lengths = [];
  const walk = (node, len) => {
    if (node.sym != null) lengths.push({ sym: node.sym, len: Math.max(len, 1) });
    else { walk(node.left, len + 1); walk(node.right, len + 1); }
  };
  walk(heap[0], 0);
  lengths.sort((a, b) => a.len - b.len || a.sym - b.sym);
  const codes = new Map();
  let code = 0n;
  let prev = 0;
  for (const item of lengths) {
    code <<= BigInt(item.len - prev);
    codes.set(item.sym, { code, len: item.len });
    code += 1n;
    prev = item.len;
  }
  return codes;
}

function huffmanModel(trainText) {
  const freq = new Map();
  for (let i = 0; i < 256; i++) freq.set(i, 0);
  freq.set(256, 1);
  for (const b of Buffer.from(trainText, 'utf8')) freq.set(b, freq.get(b) + 1);
  for (const [sym, w] of [...freq]) if (sym !== 256 && w === 0) freq.delete(sym);
  const codes = huffmanTree(freq);
  if (!codes.has(256)) throw new Error('missing ESC');
  return codes;
}

function encodeHuffman(text, codes) {
  const entries = [...codes.entries()].sort((a, b) => a[0] - b[0]);
  const header = Buffer.alloc(2 + entries.length * 3);
  header.writeUInt16BE(entries.length, 0);
  let p = 2;
  for (const [sym, { len }] of entries) {
    header.writeUInt16BE(sym, p);
    header[p + 2] = len;
    p += 3;
  }
  const bw = new BitWriter();
  for (const b of Buffer.from(text, 'utf8')) {
    const c = codes.get(b);
    if (c) bw.writeBig(c.code, c.len);
    else {
      const esc = codes.get(256);
      bw.writeBig(esc.code, esc.len);
      bw.write(b, 8);
    }
  }
  return Buffer.concat([header, bw.pack()]);
}

function decodeHuffman(buf) {
  const n = buf.readUInt16BE(0);
  const listed = [];
  let p = 2;
  for (let i = 0; i < n; i++) {
    listed.push({ sym: buf.readUInt16BE(p), len: buf[p + 2] });
    p += 3;
  }
  listed.sort((a, b) => a.len - b.len || a.sym - b.sym);
  const codes = new Map();
  let code = 0n;
  let prev = 0;
  let maxLen = 1;
  for (const item of listed) {
    code <<= BigInt(item.len - prev);
    codes.set(item.sym, { code, len: item.len });
    code += 1n;
    prev = item.len;
    if (item.len > maxLen) maxLen = item.len;
  }
  const root = {};
  for (const [sym, { code: c, len }] of codes) {
    let node = root;
    for (let i = len - 1; i >= 0; i--) {
      const bit = Number((c >> BigInt(i)) & 1n);
      node = node[bit] ??= {};
    }
    node.sym = sym;
  }
  const br = openPacked(buf.subarray(p));
  const bytes = [];
  while (br.remaining() > 0) {
    let node = root;
    while (node.sym == null) {
      const bit = br.read(1);
      node = node[bit];
      if (!node) throw new Error('huff path');
    }
    if (node.sym === 256) bytes.push(br.read(8));
    else bytes.push(node.sym);
  }
  return Buffer.from(bytes).toString('utf8');
}

function decodeEntities(s) {
  const named = {
    nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
    hellip: '…', mdash: '—', ndash: '–', laquo: '«', raquo: '»',
    bdquo: '„', ldquo: '“', rdquo: '”', rsquo: '’', lsquo: '‘', thinsp: ' ',
  };
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, name) => named[name.toLowerCase()] ?? m);
}

function htmlToText(html) {
  let s = html;
  s = s.replace(/<script[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, '');
  s = s.replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, '');
  s = s.replace(/<span\b[^>]*class="[^"]*pagenum[^"]*"[^>]*>[\s\S]*?<\/span>/gi, '');
  s = s.replace(/<table\b[^>]*class="[^"]*metadata[^"]*"[\s\S]*?<\/table>/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|h\d|li|tr|blockquote)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  s = s.replace(/\u00ad/g, '');
  s = s.replace(/\r/g, '');
  s = s.replace(/[ \t]+\n/g, '\n');
  s = s.replace(/[ \t]{2,}/g, ' ');
  s = s.replace(/ *\n */g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim() + '\n';
}

async function loadCorpus() {
  const cache = path.join(dataDir, 'chapters.json');
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(cache)) {
    const cached = JSON.parse(fs.readFileSync(cache, 'utf8'));
    if (cached.length === CHAPTERS.length) return cached;
  }
  // Wikisource začal vracet 429. Jedno stažení veřejně dostupného textu z MKP.
  // Text díla je bez autorských práv; grafická úprava vydání se neukládá.
  const url = 'https://web2.mlp.cz/koweb/00/03/34/76/44/babicka.html';
  const res = await fetch(url, {
    headers: { 'user-agent': 'LocalCompressionExperiment/0.1 (public-domain text; local measurement)' },
  });
  if (!res.ok) throw new Error(`MKP ${res.status}`);
  const html = await res.text();
  const marker = 'name="_Toc337465064"';
  const at = html.indexOf(marker);
  if (at < 0) throw new Error('v HTML chybí Úvod');
  const body = html.slice(html.lastIndexOf('<p', at));
  const chunks = body.split(/<p class=e-booknadpis2\b[^>]*>/i).slice(1);
  const found = [];
  for (const chunk of chunks) {
    const title = chunk.match(/<a name="_Toc\d+">\s*(Úvod|[IVX]+)\.?\s*<\/a>/);
    if (!title) continue;
    const withoutHeading = chunk.replace(/<a name="_Toc\d+">[\s\S]*?<\/a>/, '');
    const text = htmlToText(withoutHeading.split(/<p class=e-booktirautoradlo/i)[0]);
    found.push({ id: title[1], text });
  }
  const rank = new Map(CHAPTERS.map((id, i) => [id, i]));
  const chapters = CHAPTERS.map((id) => {
    const hit = found.find((c) => c.id === id);
    if (!hit) throw new Error(`chybí kapitola ${id}`);
    return hit;
  }).sort((a, b) => rank.get(a.id) - rank.get(b.id));
  fs.writeFileSync(cache, JSON.stringify(chapters));
  return chapters;
}

function assertRoundtrip(name, input, output) {
  if (input !== output) {
    const n = Math.min(input.length, output.length);
    let i = 0;
    while (i < n && input[i] === output[i]) i++;
    throw new Error(`${name} roundtrip selhal na ${i}: ${JSON.stringify(input.slice(i, i + 40))} != ${JSON.stringify(output.slice(i, i + 40))}`);
  }
}

function utf8Len(s) { return Buffer.byteLength(s, 'utf8'); }

function measureOne(text, trainCodes, words, endingsByLen) {
  const utf8 = utf8Len(text);
  const charset = encodeCharset(text);
  assertRoundtrip('charset', text, decodeText(charset, words, endingsByLen));
  const morph = encodeMorph(text, words, endingsByLen);
  assertRoundtrip('morph', text, decodeText(morph.buf, words, endingsByLen));
  const huff = encodeHuffman(text, trainCodes);
  assertRoundtrip('huff', text, decodeHuffman(huff));
  const lz = lz77Encode(text);
  assertRoundtrip('lz77', text, lz77Decode(lz));
  const rawIn = Buffer.from(text, 'utf8');
  const raw = zlib.deflateRawSync(rawIn, { level: 9 });
  assertRoundtrip('raw', text, zlib.inflateRawSync(raw).toString('utf8'));
  const wrapped = zlib.deflateSync(rawIn, { level: 9 });
  assertRoundtrip('zlib', text, zlib.inflateSync(wrapped).toString('utf8'));
  const n = [...text].length || 1;
  const sizes = {
    utf8,
    charset6: charset.length,
    morph: morph.buf.length,
    huff: huff.length,
    lz77: lz.length,
    deflateRaw: raw.length,
    zlib: wrapped.length,
  };
  const bpc = {};
  for (const [k, v] of Object.entries(sizes)) bpc[k] = (v * 8) / n;
  return { n, sizes, bpc, stats: morph.stats };
}

function fineCrossover(text, words, endingsByLen) {
  const chars = [...text];
  const limit = Math.min(chars.length, 20000);
  let first = null;
  let lastLead = null;
  const points = [];
  for (let n = 40; n <= limit; n += 20) {
    const slice = chars.slice(0, n).join('');
    const a = encodeCharset(slice).length;
    const b = zlib.deflateRawSync(Buffer.from(slice, 'utf8'), { level: 9 }).length;
    const lead = a <= b ? 'charset6' : 'deflateRaw';
    if (lead !== lastLead) {
      points.push({ n, lead, charset6: a, deflateRaw: b });
      lastLead = lead;
      if (lead === 'deflateRaw' && first == null) first = n;
    }
  }
  return { firstDeflateLeadsAt: first, changes: points };
}

function svgChart(rows) {
  const series = [
    ['utf8', '#8a8f98'],
    ['charset6', '#0b6e4f'],
    ['morph', '#c44900'],
    ['huff', '#1d4e89'],
    ['lz77', '#7a4eab'],
    ['deflateRaw', '#9b2226'],
    ['zlib', '#bb9457'],
    ['order1', '#111111'],
  ];
  const W = 960;
  const H = 560;
  const L = 64;
  const R = 180;
  const T = 28;
  const B = 48;
  const xs = rows.map((r) => Math.log10(r.n));
  const ys = rows.flatMap((r) => series.filter(([k]) => r.bpc[k] != null).map(([k]) => r.bpc[k]));
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = 2;
  const y1 = 12;
  const X = (n) => L + (Math.log10(n) - x0) / (x1 - x0 || 1) * (W - L - R);
  const Y = (v) => T + (y1 - Math.min(y1, Math.max(y0, v))) / (y1 - y0) * (H - T - B);
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`);
  parts.push(`<rect width="100%" height="100%" fill="#f7f4ee"/>`);
  parts.push(`<text x="${L}" y="20" font-family="Palatino, Georgia, serif" font-size="16">Bity na znak, testovací část Babičky</text>`);
  parts.push(`<text x="${W - R}" y="20" text-anchor="end" font-family="Palatino, Georgia, serif" font-size="11" fill="#666">osa oříznutá na 2–12; Huffman u N=100 je 25,1</text>`);
  for (let i = 0; i <= 4; i++) {
    const v = y0 + (y1 - y0) * i / 4;
    const y = Y(v);
    parts.push(`<line x1="${L}" y1="${y.toFixed(1)}" x2="${W - R}" y2="${y.toFixed(1)}" stroke="#ddd6c8"/>`);
    parts.push(`<text x="${L - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" font-family="ui-monospace, monospace" fill="#444">${v.toFixed(2)}</text>`);
  }
  for (const [name, color] of series) {
    const present = rows.filter((r) => r.bpc[name] != null);
    if (!present.length) continue;
    const d = present.map((r, i) => `${i ? 'L' : 'M'}${X(r.n).toFixed(1)},${Y(r.bpc[name]).toFixed(1)}`).join(' ');
    const dash = name === 'order1' ? ' stroke-dasharray="5 4"' : '';
    parts.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="2"${dash}/>`);
  }
  series.forEach(([name, color], i) => {
    const y = T + i * 22;
    parts.push(`<line x1="${W - R + 16}" y1="${y}" x2="${W - R + 40}" y2="${y}" stroke="${color}" stroke-width="3"/>`);
    parts.push(`<text x="${W - R + 46}" y="${y + 4}" font-size="12" font-family="ui-monospace, monospace">${name}</text>`);
  });
  parts.push(`<text x="${(L + W - R) / 2}" y="${H - 12}" text-anchor="middle" font-size="12" font-family="Palatino, Georgia, serif">délka prefixu (log)</text>`);
  parts.push(`</svg>`);
  return parts.join('\n');
}

function evalPredictions(grid, cross, fullStats, fullSizes) {
  const short = grid.filter((r) => r.n <= 400);
  const p1 = short.length > 0 && short.every((r) => r.sizes.charset6 < r.sizes.deflateRaw);
  const full = grid[grid.length - 1];
  const morphSave = (full.sizes.charset6 - full.sizes.morph) / full.sizes.charset6;
  const p2 = morphSave < 0.08;
  const p3 = fullStats.functionSaved > fullStats.endingSaved;
  const after = grid.filter((r) => r.n >= 2048);
  const p4 = after.some((r) => r.sizes.deflateRaw < r.sizes.charset6)
    && after.every((r) => r.n < 2048 || r.n > 8192 || true);
  // P4 jako interval: existuje přechod v 2–8 KB a od posledního bodu mřížky ≥ 8 KB deflate vede, pokud takový bod je.
  const inBand = cross.changes.filter((c) => c.n >= 2000 && c.n <= 8000 && c.lead === 'deflateRaw');
  const tail = grid.filter((r) => r.n >= 8192);
  const p4hold = inBand.length > 0 && (tail.length === 0 || tail.every((r) => r.sizes.deflateRaw < r.sizes.charset6));
  const p5 = grid[0].sizes.lz77 > grid[0].sizes.charset6
    && full.sizes.lz77 > full.sizes.deflateRaw;
  return {
    p1, p2, p3, p4: p4hold, p5,
    morphSaveRatio: morphSave,
    fullBytes: fullSizes,
    crossover: cross.firstDeflateLeadsAt,
  };
}

async function main() {
  const md = fs.readFileSync(journalPath, 'utf8');
  const { words, endingsByLen } = parseFrozenLists(md);
  const fixedSamples = [
    '',
    'a',
    'A',
    'Babička měla syna.',
    '123 qwx — „text“\nŘekl: není!',
    'Příliš žluťoučký kůň úpěl ďábelské ódy.',
    'Jsem na zahradě, protože jeho růže ještě kvetou.',
    'Schoval oval a učení.',
  ];
  const dummyCodes = huffmanModel(fixedSamples.join('\n') + 'abcdefghijklmnopqrstuvwxyzáčďéěíňóřšťúůýž ');
  for (const s of fixedSamples) {
    assertRoundtrip('s-charset', s, decodeText(encodeCharset(s), words, endingsByLen));
    assertRoundtrip('s-morph', s, decodeText(encodeMorph(s, words, endingsByLen).buf, words, endingsByLen));
    assertRoundtrip('s-huff', s, decodeHuffman(encodeHuffman(s, dummyCodes)));
    assertRoundtrip('s-lz', s, lz77Decode(lz77Encode(s)));
  }
  // Overlapping RLE, the case the windowed search likes to get wrong.
  assertRoundtrip('s-rle', 'aaaaaaa', lz77Decode(lz77Encode('aaaaaaa')));
  assertRoundtrip('s-rle2', 'abcabcabcabc', lz77Decode(lz77Encode('abcabcabcabc')));

  const chapters = await loadCorpus();
  const train = chapters.slice(0, TRAIN_N).map((c) => c.text).join('\n');
  const test = chapters.slice(TRAIN_N).map((c) => c.text).join('\n');
  const codes = huffmanModel(train);
  const maxLen = Math.max(...[...codes.values()].map((c) => c.len));
  console.log(`train ${[...train].length} znaků, test ${[...test].length}, huffman maxLen ${maxLen}, symbolů ${codes.size}`);

  const head = test.slice(0, 180).replaceAll('\n', '¶');
  console.log('začátek testu:', head);

  const gridN = [100, 200, 400, 800, 1600, 3200, 6400, 12800, 25600, [...test].length]
    .filter((n, i, a) => n <= [...test].length && a.indexOf(n) === i);
  const chars = [...test];
  const grid = [];
  for (const n of gridN) {
    const slice = chars.slice(0, n).join('');
    const row = measureOne(slice, codes, words, endingsByLen);
    grid.push(row);
    const s = row.sizes;
    console.log(
      `N=${String(n).padStart(6)} utf8=${s.utf8} set=${s.charset6} morph=${s.morph} huff=${s.huff} lz=${s.lz77} raw=${s.deflateRaw} zlib=${s.zlib} fn=${row.stats.functionHits}/${row.stats.functionSaved}b end=${row.stats.endingHits}/${row.stats.endingSaved}b`,
    );
  }
  console.log('hledám předěl charset6 / deflate…');
  const cross = fineCrossover(test, words, endingsByLen);
  console.log(JSON.stringify(cross));
  const verdict = evalPredictions(grid, cross, grid[grid.length - 1].stats, grid[grid.length - 1].sizes);
  console.log(JSON.stringify(verdict, null, 2));

  fs.mkdirSync(outDir, { recursive: true });
  const payload = {
    trainChapters: chapters.slice(0, TRAIN_N).map((c) => c.id),
    testChapters: chapters.slice(TRAIN_N).map((c) => c.id),
    trainChars: [...train].length,
    testChars: [...test].length,
    huffmanMaxLen: maxLen,
    huffmanSymbols: codes.size,
    grid: grid.map(({ n, sizes, bpc, stats }) => ({ n, sizes, bpc, stats })),
    cross,
    verdict,
    testHead: chapters[TRAIN_N].text.slice(0, 400),
  };
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(payload, null, 2));
  const csv = ['n,utf8,charset6,morph,huff,lz77,deflateRaw,zlib,fnHits,fnSaved,endHits,endSaved'];
  for (const row of grid) {
    const s = row.sizes;
    const t = row.stats;
    csv.push([row.n, s.utf8, s.charset6, s.morph, s.huff, s.lz77, s.deflateRaw, s.zlib, t.functionHits, t.functionSaved, t.endingHits, t.endingSaved].join(','));
  }
  fs.writeFileSync(path.join(outDir, 'grid.csv'), csv.join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, 'chart.svg'), svgChart(grid));
  console.log('zapsáno experiment/out/');
}

function symbolOps(text) {
  return spellOps(text);
}

function crossEntropy(trainText, testText) {
  const train = symbolOps(trainText);
  const test = symbolOps(testText);
  const A = 64;
  const o0 = new Array(A).fill(0);
  const o1 = Array.from({ length: A }, () => new Array(A).fill(0));
  // Model sees charset symbol ids in emit order. The 16 bits after ESC are added raw, outside the model.
  const trainSyms = train.map((op) => (op.esc != null ? SYM_ESC : op.sym));
  for (let i = 0; i < trainSyms.length; i++) {
    o0[trainSyms[i]]++;
    if (i > 0) o1[trainSyms[i - 1]][trainSyms[i]]++;
  }
  const testSyms = test.map((op) => (op.esc != null ? SYM_ESC : op.sym));
  let bits0 = 0;
  let bits1 = 0;
  let escBits = 0;
  const c0 = o0.reduce((a, b) => a + b, 0) + A;
  for (let i = 0; i < test.length; i++) {
    const s = testSyms[i];
    bits0 += -Math.log2((o0[s] + 1) / c0);
    const ctx = i === 0 ? 38 : testSyms[i - 1];
    let rowSum = 0;
    for (let k = 0; k < A; k++) rowSum += o1[ctx][k];
    const denom = rowSum + A;
    bits1 += -Math.log2((o1[ctx][s] + 1) / denom);
    if (test[i].esc != null) escBits += 16;
  }
  const n = [...testText].length || 1;
  let nnz = 0;
  let max = 0;
  for (let a = 0; a < A; a++) {
    for (let b = 0; b < A; b++) {
      if (o1[a][b] > 0) nnz++;
      if (o1[a][b] > max) max = o1[a][b];
    }
  }
  return {
    symbols: testSyms.length,
    chars: n,
    order0Bits: bits0 + escBits,
    order1Bits: bits1 + escBits,
    order0Bpc: (bits0 + escBits) / n,
    order1Bpc: (bits1 + escBits) / n,
    escBits,
    nonzeroPairs: nnz,
    maxCount: max,
    // 12 bits to name the pair, 16 bits for the count. A crude shipping cost, not a codec.
    crudeModelBytes: Math.ceil(nnz * 28 / 8),
  };
}

function tablesFromCounts(counts) {
  return counts.map((row) => {
    const freq = Array.from(row, (c) => c + 1);
    const cum = cumFromCounts(freq);
    return { cum, total: cum[64] };
  });
}

function trainCounts(trainText) {
  const counts = Array.from({ length: 64 }, () => new Uint16Array(64));
  const syms = spellOps(trainText).map((op) => (op.esc != null ? SYM_ESC : op.sym));
  for (let i = 1; i < syms.length; i++) counts[syms[i - 1]][syms[i]]++;
  return counts;
}

function packModel(counts) {
  const pairs = [];
  for (let a = 0; a < 64; a++) {
    for (let b = 0; b < 64; b++) if (counts[a][b]) pairs.push(a, b, counts[a][b]);
  }
  const buf = Buffer.alloc(2 + (pairs.length / 3) * 4);
  buf.writeUInt16BE(pairs.length / 3, 0);
  let p = 2;
  for (let i = 0; i < pairs.length; i += 3) {
    buf[p++] = pairs[i];
    buf[p++] = pairs[i + 1];
    buf.writeUInt16BE(pairs[i + 2], p);
    p += 2;
  }
  return buf;
}

function unpackModel(buf) {
  const n = buf.readUInt16BE(0);
  const counts = Array.from({ length: 64 }, () => new Uint16Array(64));
  let p = 2;
  for (let i = 0; i < n; i++) {
    const a = buf[p++];
    const b = buf[p++];
    counts[a][b] = buf.readUInt16BE(p);
    p += 2;
  }
  return { counts, headerBytes: p, tables: tablesFromCounts(counts) };
}

function symbolsToString(syms, escs) {
  let out = '';
  let e = 0;
  for (let i = 0; i < syms.length; i++) {
    const sym = syms[i];
    if (sym === SYM_SHIFT) {
      const ch = SYM_CHAR[syms[++i]];
      if (!ch) throw new Error('shift');
      out += ch.toUpperCase();
    } else if (sym === SYM_ESC) {
      out += String.fromCodePoint(escs[e++]);
    } else {
      const ch = SYM_CHAR[sym];
      if (ch == null) throw new Error('sym ' + sym);
      out += ch;
    }
  }
  if (e !== escs.length) throw new Error('esc leftover');
  return out;
}

function encodeAri(counts, text) {
  const tables = tablesFromCounts(counts);
  const model = packModel(counts);
  const ops = spellOps(text);
  const escs = [];
  const syms = [];
  for (const op of ops) {
    if (op.esc != null) { syms.push(SYM_ESC); escs.push(op.esc); }
    else syms.push(op.sym);
  }
  const enc = new Encoder();
  let ctx = 38;
  for (const s of syms) {
    const t = tables[ctx];
    enc.encode(t.cum[s], t.cum[s + 1] - t.cum[s], t.total);
    ctx = s;
  }
  const range = enc.finish();
  const escBuf = Buffer.alloc(escs.length * 2);
  escs.forEach((cp, i) => escBuf.writeUInt16BE(cp, i * 2));
  const head = Buffer.alloc(8);
  head.writeUInt32BE(syms.length, 0);
  head.writeUInt32BE(range.length, 4);
  return Buffer.concat([model, head, range, escBuf]);
}

function decodeAri(buf) {
  const { headerBytes, tables } = unpackModel(buf);
  let p = headerBytes;
  const nSym = buf.readUInt32BE(p);
  const rangeLen = buf.readUInt32BE(p + 4);
  p += 8;
  const range = buf.subarray(p, p + rangeLen);
  p += rangeLen;
  const dec = new Decoder(range);
  const syms = [];
  let ctx = 38;
  for (let i = 0; i < nSym; i++) {
    const t = tables[ctx];
    const s = dec.decode(t.cum, t.total);
    syms.push(s);
    ctx = s;
  }
  const escs = [];
  while (p + 1 < buf.length) {
    escs.push(buf.readUInt16BE(p));
    p += 2;
  }
  if (p !== buf.length) throw new Error('tail');
  return symbolsToString(syms, escs);
}

function trainOrder2(trainText) {
  const syms = spellOps(trainText).map((op) => (op.esc != null ? SYM_ESC : op.sym));
  const counts = new Uint32Array(64 * 64 * 64);
  for (let i = 2; i < syms.length; i++) {
    counts[((syms[i - 2] * 64 + syms[i - 1]) * 64) + syms[i]]++;
  }
  const rowSum = new Uint32Array(64 * 64);
  for (let row = 0; row < 64 * 64; row++) {
    let sum = 0;
    const base = row * 64;
    for (let k = 0; k < 64; k++) sum += counts[base + k];
    rowSum[row] = sum;
  }
  let nnz = 0;
  let max = 0;
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] > 0) nnz++;
    if (counts[i] > max) max = counts[i];
  }
  return { counts, rowSum, nnz, max, trainSymbols: syms.length };
}

function scoreOrder2Prefixes(model, testText, points) {
  const want = new Set(points);
  const chars = [...testText];
  const rows = [];
  let bits = 0;
  let escBits = 0;
  let symbols = 0;
  let c2 = 38;
  let c1 = 38;
  for (let i = 0; i < chars.length; i++) {
    for (const op of spellOps(chars[i])) {
      const s = op.esc != null ? SYM_ESC : op.sym;
      const row = c2 * 64 + c1;
      const denom = model.rowSum[row] + 64;
      const num = model.counts[row * 64 + s] + 1;
      bits += -Math.log2(num / denom);
      if (op.esc != null) escBits += 16;
      symbols++;
      c2 = c1;
      c1 = s;
    }
    const n = i + 1;
    if (want.has(n)) {
      rows.push({
        n,
        chars: n,
        symbols,
        order2Bits: bits + escBits,
        escBits,
        order2Bpc: (bits + escBits) / n,
      });
    }
  }
  return rows;
}

function trainLzModel(trainText) {
  const tokens = lz77Tokens(Buffer.from(trainText, 'utf8'));
  const lit = new Uint32Array(256);
  const lenC = new Uint32Array(256);
  const distC = new Uint32Array(255);
  let nLit = 0;
  let nMatch = 0;
  for (const t of tokens) {
    if (t.b != null) {
      nLit++;
      lit[t.b]++;
    } else {
      if (t.d < 1 || t.d > 255 || t.l < 3 || t.l > 258) throw new Error('train token');
      nMatch++;
      lenC[t.l - 3]++;
      distC[t.d - 1]++;
    }
  }
  const plus = (arr) => Array.from(arr, (c) => c + 1);
  const litFreq = plus(lit);
  const lenFreq = plus(lenC);
  const distFreq = plus(distC);
  const flagFreq = [nLit + 1, nMatch + 1];
  return {
    lit, lenC, distC, nLit, nMatch,
    litCum: cumFromCounts(litFreq),
    lenCum: cumFromCounts(lenFreq),
    distCum: cumFromCounts(distFreq),
    flagCum: cumFromCounts(flagFreq),
  };
}

function packLzModel(model) {
  const buf = Buffer.alloc(2 * (256 + 256 + 255));
  let p = 0;
  for (const c of model.lit) {
    if (c > 65535) throw new Error('lit count');
    buf.writeUInt16BE(c, p);
    p += 2;
  }
  for (const c of model.lenC) {
    if (c > 65535) throw new Error('len count');
    buf.writeUInt16BE(c, p);
    p += 2;
  }
  for (const c of model.distC) {
    if (c > 65535) throw new Error('dist count');
    buf.writeUInt16BE(c, p);
    p += 2;
  }
  return buf;
}

function unpackLzModel(buf) {
  const need = 2 * (256 + 256 + 255);
  if (buf.length < need) throw new Error('lz model');
  const lit = [];
  const lenC = [];
  const distC = [];
  let p = 0;
  for (let i = 0; i < 256; i++) { lit.push(buf.readUInt16BE(p)); p += 2; }
  for (let i = 0; i < 256; i++) { lenC.push(buf.readUInt16BE(p)); p += 2; }
  for (let i = 0; i < 255; i++) { distC.push(buf.readUInt16BE(p)); p += 2; }
  const nLit = lit.reduce((a, b) => a + b, 0);
  const nMatch = lenC.reduce((a, b) => a + b, 0);
  const plus = (arr) => arr.map((c) => c + 1);
  return {
    headerBytes: need,
    litCum: cumFromCounts(plus(lit)),
    lenCum: cumFromCounts(plus(lenC)),
    distCum: cumFromCounts(plus(distC)),
    flagCum: cumFromCounts([nLit + 1, nMatch + 1]),
  };
}

function encodeLzEnt(text, model) {
  const raw = Buffer.from(text, 'utf8');
  const tokens = lz77Tokens(raw);
  const header = packLzModel(model);
  if (raw.length === 0) {
    const head = Buffer.alloc(8);
    return { buf: Buffer.concat([header, head]), tokens: 0, matches: 0, payloadBits: 0 };
  }
  const enc = new Encoder();
  let payloadBits = 0;
  let matches = 0;
  const flagTotal = model.flagCum[2];
  const litTotal = model.litCum[256];
  const lenTotal = model.lenCum[256];
  const distTotal = model.distCum[255];
  for (const t of tokens) {
    if (t.b != null) {
      const size = model.flagCum[1] - model.flagCum[0];
      enc.encode(model.flagCum[0], size, flagTotal);
      payloadBits += -Math.log2(size / flagTotal);
      const lsize = model.litCum[t.b + 1] - model.litCum[t.b];
      enc.encode(model.litCum[t.b], lsize, litTotal);
      payloadBits += -Math.log2(lsize / litTotal);
    } else {
      matches++;
      const size = model.flagCum[2] - model.flagCum[1];
      enc.encode(model.flagCum[1], size, flagTotal);
      payloadBits += -Math.log2(size / flagTotal);
      const li = t.l - 3;
      const lsize = model.lenCum[li + 1] - model.lenCum[li];
      enc.encode(model.lenCum[li], lsize, lenTotal);
      payloadBits += -Math.log2(lsize / lenTotal);
      const di = t.d - 1;
      const dsize = model.distCum[di + 1] - model.distCum[di];
      enc.encode(model.distCum[di], dsize, distTotal);
      payloadBits += -Math.log2(dsize / distTotal);
    }
  }
  const range = enc.finish();
  const head = Buffer.alloc(8);
  head.writeUInt32BE(raw.length, 0);
  head.writeUInt32BE(range.length, 4);
  return { buf: Buffer.concat([header, head, range]), tokens: tokens.length, matches, payloadBits };
}

function decodeLzEnt(buf) {
  const model = unpackLzModel(buf);
  let p = model.headerBytes;
  const outLen = buf.readUInt32BE(p);
  const rangeLen = buf.readUInt32BE(p + 4);
  p += 8;
  if (outLen === 0) {
    if (rangeLen !== 0 || p !== buf.length) throw new Error('empty lz tail');
    return '';
  }
  const range = buf.subarray(p, p + rangeLen);
  p += rangeLen;
  if (p !== buf.length) throw new Error('lz ent tail');
  const dec = new Decoder(range);
  const out = Buffer.alloc(outLen);
  let o = 0;
  const flagTotal = model.flagCum[2];
  const litTotal = model.litCum[256];
  const lenTotal = model.lenCum[256];
  const distTotal = model.distCum[255];
  while (o < outLen) {
    const flag = dec.decode(model.flagCum, flagTotal);
    if (flag === 0) {
      out[o++] = dec.decode(model.litCum, litTotal);
    } else if (flag === 1) {
      const len = dec.decode(model.lenCum, lenTotal) + 3;
      const dist = dec.decode(model.distCum, distTotal) + 1;
      if (dist < 1 || dist > o || o + len > outLen) throw new Error('lz ent copy');
      for (let k = 0; k < len; k++) out[o] = out[o - dist], o++;
    } else throw new Error('flag ' + flag);
  }
  return out.toString('utf8');
}

if (process.argv[2] === 'ari') {
  const chapters = JSON.parse(fs.readFileSync(path.join(dataDir, 'chapters.json'), 'utf8'));
  const train = chapters.slice(0, TRAIN_N).map((c) => c.text).join('\n');
  const test = chapters.slice(TRAIN_N).map((c) => c.text).join('\n');
  const counts = trainCounts(train);
  const samples = ['', 'a', 'A', 'Babička měla syna.', 'qwx „“', test.slice(0, 500)];
  for (const s of samples) assertRoundtrip('ari', s, decodeAri(encodeAri(counts, s)));
  console.log('vzorky drží');
  const chars = [...test];
  const points = [100, 400, 480, 1600, 6400, 25600, 70000, chars.length];
  const rows = [];
  for (const n of points) {
    const slice = chars.slice(0, n).join('');
    const buf = encodeAri(counts, slice);
    assertRoundtrip('ari-' + n, slice, decodeAri(buf));
    const raw = zlib.deflateRawSync(Buffer.from(slice, 'utf8'), { level: 9 }).length;
    const bpc = buf.length * 8 / (n || 1);
    rows.push({ n, bytes: buf.length, bpc, deflateRaw: raw, deflateBpc: raw * 8 / (n || 1) });
    console.log(`N=${n} ari=${buf.length} (${bpc.toFixed(3)} b/z) raw=${raw} (${(raw * 8 / (n || 1)).toFixed(3)})`);
  }
  fs.writeFileSync(path.join(outDir, 'ari.json'), JSON.stringify({
    note: 'Order-1 arithmetic coder over charset6 symbols. Model is the train bigram counts, shipped in the file. Laplace +1 at decode. First context is space. Roundtrip checked at every row.',
    rows,
  }, null, 2));
} else if (process.argv[2] === 'order1') {
  const md = fs.readFileSync(journalPath, 'utf8');
  parseFrozenLists(md);
  const chapters = JSON.parse(fs.readFileSync(path.join(dataDir, 'chapters.json'), 'utf8'));
  const train = chapters.slice(0, TRAIN_N).map((c) => c.text).join('\n');
  const test = chapters.slice(TRAIN_N).map((c) => c.text).join('\n');
  const chars = [...test];
  const points = [100, 200, 400, 480, 800, 1600, 3200, 6400, 12800, 25600, 50000, 60000, 70000, 80000, 90000, 100000, 200000, chars.length];
  const rows = [];
  for (const n of points) {
    const slice = chars.slice(0, n).join('');
    const row = crossEntropy(train, slice);
    const raw = zlib.deflateRawSync(Buffer.from(slice, 'utf8'), { level: 9 }).length;
    row.deflateRawBytes = raw;
    row.deflateBpc = raw * 8 / row.chars;
    rows.push({ n, ...row });
    console.log(`N=${n} o0=${row.order0Bpc.toFixed(3)} o1=${row.order1Bpc.toFixed(3)} raw=${row.deflateBpc.toFixed(3)} nnz=${row.nonzeroPairs}`);
  }
  fs.writeFileSync(path.join(outDir, 'order1.json'), JSON.stringify({
    note: 'Laplace add-1 over 64 charset symbols, model frozen on Úvod+I+II. Not a round-trip codec: a lower bound for an arithmetic coder with this model, plus the raw 16 bits after each ESC. The 4-byte length header of charset6 is not included.',
    rows,
  }, null, 2));
} else if (process.argv[2] === 'order2') {
  const chapters = JSON.parse(fs.readFileSync(path.join(dataDir, 'chapters.json'), 'utf8'));
  const train = chapters.slice(0, TRAIN_N).map((c) => c.text).join('\n');
  const test = chapters.slice(TRAIN_N).map((c) => c.text).join('\n');
  const order1 = JSON.parse(fs.readFileSync(path.join(outDir, 'order1.json'), 'utf8'));
  const byN = new Map(order1.rows.map((r) => [r.n, r]));
  const model = trainOrder2(train);
  const points = [...byN.keys()].sort((a, b) => a - b);
  const scored = scoreOrder2Prefixes(model, test, points);
  const headerBits = model.nnz * 34;
  const headerBytes = Math.ceil(headerBits / 8);
  let maxAdvantage = -Infinity;
  let maxAt = null;
  const rows = scored.map((row) => {
    const prev = byN.get(row.n);
    const boundBytes = row.order2Bits / 8;
    const advantage = prev.deflateRawBytes - boundBytes;
    if (advantage > maxAdvantage) { maxAdvantage = advantage; maxAt = row.n; }
    return {
      ...row,
      order1Bpc: prev.order1Bpc,
      order0Bpc: prev.order0Bpc,
      deflateRawBytes: prev.deflateRawBytes,
      deflateBpc: prev.deflateBpc,
      boundBytes,
      freeAdvantageBytes: advantage,
    };
  });
  let seen0 = 0;
  let seen1 = 0;
  let seenFew = 0;
  let seenSolid = 0;
  let syms = 0;
  let c2 = 38;
  let c1 = 38;
  let bits1 = 0;
  const o1 = Array.from({ length: 64 }, () => new Uint32Array(64));
  const trainSyms = spellOps(train).map((op) => (op.esc != null ? SYM_ESC : op.sym));
  for (let i = 1; i < trainSyms.length; i++) o1[trainSyms[i - 1]][trainSyms[i]]++;
  const o1Sum = o1.map((row) => row.reduce((a, b) => a + b, 0));
  let p1 = 38;
  for (const ch of [...test]) {
    for (const op of spellOps(ch)) {
      const s = op.esc != null ? SYM_ESC : op.sym;
      const row = model.rowSum[c2 * 64 + c1];
      if (row === 0) seen0++;
      else if (row === 1) seen1++;
      else if (row < 8) seenFew++;
      else seenSolid++;
      syms++;
      const denom = o1Sum[p1] + 64;
      bits1 += -Math.log2((o1[p1][s] + 1) / denom);
      if (op.esc != null) bits1 += 16;
      c2 = c1;
      c1 = s;
      p1 = s;
    }
  }
  const check = {
    symbols: syms,
    order2ContextUnseen: seen0,
    order2ContextOnce: seen1,
    order2Context2to7: seenFew,
    order2Context8plus: seenSolid,
    order1BpcReplay: bits1 / [...test].length,
  };
  console.log('check', JSON.stringify(check));
  const ship = maxAdvantage > headerBytes;
  const payload = {
    note: 'Laplace add-1 order-2 over 64 charset symbols. Model frozen on Úvod+I+II. Initial context is two spaces (symbol 38). Not a file. ESC code points add 16 raw bits. Header estimate is 34 bits per nonzero triple.',
    trainSymbols: model.trainSymbols,
    nonzeroTriples: model.nnz,
    maxCount: model.max,
    headerBytes34: headerBytes,
    maxFreeAdvantageBytes: maxAdvantage,
    maxFreeAdvantageAt: maxAt,
    shipCodec: ship,
    check,
    rows,
  };
  fs.writeFileSync(path.join(outDir, 'order2.json'), JSON.stringify(payload, null, 2));
  console.log(`nnz=${model.nnz} maxCount=${model.max} header34=${headerBytes} B maxAdvantage=${maxAdvantage.toFixed(1)} B at ${maxAt} ship=${ship}`);
  for (const row of rows) {
    console.log(`N=${row.n} o2=${row.order2Bpc.toFixed(3)} o1=${row.order1Bpc.toFixed(3)} raw=${row.deflateBpc.toFixed(3)} adv=${row.freeAdvantageBytes.toFixed(0)}`);
  }
} else if (process.argv[2] === 'lzent') {
  const chapters = JSON.parse(fs.readFileSync(path.join(dataDir, 'chapters.json'), 'utf8'));
  const train = chapters.slice(0, TRAIN_N).map((c) => c.text).join('\n');
  const test = chapters.slice(TRAIN_N).map((c) => c.text).join('\n');
  const model = trainLzModel(train);
  const samples = ['', 'a', 'aaa', 'abcdefabcdef', 'Babička měla syna.', 'qwx „“ —', test.slice(0, 800)];
  for (const s of samples) {
    const packed = encodeLzEnt(s, model).buf;
    assertRoundtrip('lzent', s, decodeLzEnt(packed));
    assertRoundtrip('lz77', s, lz77Decode(lz77Encode(s)));
  }
  console.log(`model lit=${model.nLit} match=${model.nMatch} header=${packLzModel(model).length}`);
  const chars = [...test];
  const points = [100, 400, 480, 1600, 6400, 25600, 70000, chars.length];
  const rows = [];
  for (const n of points) {
    const slice = chars.slice(0, n).join('');
    const ent = encodeLzEnt(slice, model);
    assertRoundtrip('lzent-' + n, slice, decodeLzEnt(ent.buf));
    const old = lz77Encode(slice).length;
    const raw = zlib.deflateRawSync(Buffer.from(slice, 'utf8'), { level: 9 }).length;
    const header = 1534;
    const row = {
      n,
      bytes: ent.buf.length,
      bpc: ent.buf.length * 8 / (n || 1),
      headerBytes: header,
      payloadBytes: ent.buf.length - header,
      payloadBits: ent.payloadBits,
      payloadBpc: ent.payloadBits / (n || 1),
      tokens: ent.tokens,
      matches: ent.matches,
      lz77Bytes: old,
      lz77Bpc: old * 8 / (n || 1),
      deflateRaw: raw,
      deflateBpc: raw * 8 / (n || 1),
    };
    rows.push(row);
    console.log(`N=${n} ent=${row.bytes} (${row.bpc.toFixed(3)}) payload=${row.payloadBpc.toFixed(3)} lz77=${row.lz77Bpc.toFixed(3)} raw=${row.deflateBpc.toFixed(3)} match=${row.matches}/${row.tokens}`);
  }
  fs.writeFileSync(path.join(outDir, 'lzent.json'), JSON.stringify({
    note: 'Same LZ77 tokens as the byte coder (window 255, match 3–258). Order-0 range coder. Counts frozen on Úvod+I+II, Laplace +1 at decode. Header is 1534 bytes of raw uint16 counts. Roundtrip checked at every row.',
    trainLiterals: model.nLit,
    trainMatches: model.nMatch,
    rows,
  }, null, 2));
} else if (process.argv[2] === 'chart') {
  const payload = JSON.parse(fs.readFileSync(path.join(outDir, 'results.json'), 'utf8'));
  const order = JSON.parse(fs.readFileSync(path.join(outDir, 'order1.json'), 'utf8'));
  const byN = new Map(order.rows.map((r) => [r.n, r.order1Bpc]));
  const grid = payload.grid.map((r) => ({ ...r, bpc: { ...r.bpc, order1: byN.get(r.n) } }));
  fs.writeFileSync(path.join(outDir, 'chart.svg'), svgChart(grid));
  console.log('chart');
} else {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
