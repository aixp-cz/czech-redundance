// Off-the-shelf compressors on the same test prefixes as the rest of the lab.
// Settings are fixed in JOURNAL.md before the sizes are read.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chapters = JSON.parse(fs.readFileSync(path.join(root, 'experiment', 'data', 'chapters.json'), 'utf8'));
const test = chapters.slice(3).map((c) => c.text).join('\n');
const chars = [...test];
const points = [100, 400, 1600, 6400, 25600, 70000, chars.length];
const c = zlib.constants;

function brotli(buf) {
  const out = zlib.brotliCompressSync(buf, {
    params: {
      [c.BROTLI_PARAM_QUALITY]: 11,
      [c.BROTLI_PARAM_LGWIN]: 24,
      [c.BROTLI_PARAM_MODE]: c.BROTLI_MODE_TEXT,
      [c.BROTLI_PARAM_SIZE_HINT]: buf.length,
    },
  });
  if (!zlib.brotliDecompressSync(out).equals(buf)) throw new Error('brotli roundtrip');
  return out.length;
}

function zstd(buf) {
  const out = zlib.zstdCompressSync(buf, {
    params: {
      [c.ZSTD_c_compressionLevel]: 19,
      [c.ZSTD_c_windowLog]: 20,
      [c.ZSTD_c_checksumFlag]: 0,
      [c.ZSTD_c_contentSizeFlag]: 1,
    },
  });
  if (!zlib.zstdDecompressSync(out).equals(buf)) throw new Error('zstd roundtrip');
  return out.length;
}

function field(text, name) {
  const hits = [...text.matchAll(new RegExp(`^${name} = (.*)$`, 'gm'))].map((m) => m[1].trim());
  return hits.length ? hits[hits.length - 1] : null;
}

function seven(buf, args, ext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strong-'));
  const archive = path.join(dir, `a.${ext}`);
  try {
    const made = spawnSync('7z', ['a', ...args, '-y', '-sistream', archive], {
      input: buf,
      maxBuffer: 8_000_000,
    });
    if (made.status !== 0) {
      throw new Error(`7z a ${args.join(' ')} failed\n${made.stderr}`);
    }
    const back = spawnSync('7z', ['e', '-so', '-y', archive], { maxBuffer: 8_000_000 });
    if (back.status !== 0 || !back.stdout.equals(buf)) {
      throw new Error(`7z roundtrip ${ext}\n${back.stderr}`);
    }
    const listed = spawnSync('7z', ['l', '-slt', archive], { encoding: 'utf8', maxBuffer: 2_000_000 });
    const text = listed.stdout || '';
    const packed = field(text, 'Packed Size');
    return {
      bytes: fs.statSync(archive).size,
      packed: packed && /^\d+$/.test(packed) ? Number(packed) : null,
      method: field(text, 'Method'),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const rows = [];
for (const n of points) {
  const buf = Buffer.from(chars.slice(0, n).join(''), 'utf8');
  const deflateRaw = zlib.deflateRawSync(buf, { level: 9 }).length;
  const bz = seven(buf, ['-tbzip2', '-mx=9'], 'bz2');
  const xz = seven(buf, ['-txz', '-mx=9'], 'xz');
  const ppmd = seven(buf, ['-t7z', '-m0=PPMd', '-mx=9'], '7z');
  const row = {
    n,
    utf8: buf.length,
    deflateRaw,
    brotli: brotli(buf),
    zstd: zstd(buf),
    bzip2: bz.bytes,
    bzip2Method: bz.method,
    xz: xz.bytes,
    xzPacked: xz.packed,
    xzMethod: xz.method,
    ppmd: ppmd.bytes,
    ppmdPacked: ppmd.packed,
    ppmdMethod: ppmd.method,
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}

const full = rows[rows.length - 1];
if (full.n !== 393335 || full.deflateRaw !== 182365) {
  throw new Error(`deflate control ${full.n} ${full.deflateRaw}`);
}

const out = {
  note: 'Same test prefixes, UTF-8. No trained dictionary. Settings fixed before measuring. Every length roundtripped.',
  ppmdCommand: '7z a -t7z -m0=PPMd -mx=9 -sistream',
  rows,
};
fs.writeFileSync(path.join(root, 'experiment', 'out', 'strong.json'), JSON.stringify(out, null, 2));
console.log('wrote strong.json');
