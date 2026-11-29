// Carry-safe 32-bit range coder (LZMA shiftLow shape). Roundtrip or it does not count.

const TOP = 0x1000000n;
const MASK32 = 0xffffffffn;

export class Encoder {
  constructor() {
    this.low = 0n;
    this.range = MASK32;
    this.cache = 0;
    this.cacheSize = 1;
    this.out = [];
  }

  encode(start, size, total) {
    if (size <= 0 || start < 0 || start + size > total) throw new Error('bad interval');
    this.range /= BigInt(total);
    if (this.range === 0n) throw new Error('range collapsed');
    this.low += this.range * BigInt(start);
    this.range *= BigInt(size);
    while (this.range < TOP) {
      this.range <<= 8n;
      this.shiftLow();
    }
  }

  shiftLow() {
    const top = this.low >> 32n;
    if (this.low < 0xff000000n || top !== 0n) {
      let temp = this.cache;
      do {
        this.out.push((temp + Number(top)) & 255);
        temp = 0xff;
      } while (--this.cacheSize !== 0);
      this.cache = Number((this.low >> 24n) & 0xffn);
    }
    this.cacheSize++;
    this.low = (this.low & 0xffffffn) << 8n;
  }

  finish() {
    for (let i = 0; i < 5; i++) this.shiftLow();
    return Buffer.from(this.out);
  }
}

export class Decoder {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
    this.range = MASK32;
    this.code = 0n;
    for (let i = 0; i < 5; i++) this.code = (this.code << 8n) | BigInt(this.byte());
  }

  byte() {
    if (this.pos >= this.buf.length) return 0;
    return this.buf[this.pos++];
  }

  normalize() {
    while (this.range < TOP) {
      this.code = ((this.code << 8n) | BigInt(this.byte())) & 0xffffffffffn;
      this.range <<= 8n;
    }
  }

  decode(cum, total) {
    this.range /= BigInt(total);
    if (this.range === 0n) throw new Error('dec range collapsed');
    const freq = this.code / this.range;
    const target = Number(freq);
    let lo = 0;
    let hi = cum.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= target) lo = mid;
      else hi = mid;
    }
    const sym = lo;
    const start = cum[sym];
    const size = cum[sym + 1] - start;
    this.code -= this.range * BigInt(start);
    this.range *= BigInt(size);
    this.normalize();
    return sym;
  }
}

export function cumFromCounts(counts) {
  const cum = [0];
  for (const c of counts) cum.push(cum[cum.length - 1] + c);
  return cum;
}

function selfTest() {
  const totals = [2, 3, 7, 64, 1000];
  for (const total of totals) {
    for (let n = 0; n < 40; n++) {
      const counts = Array.from({ length: total }, () => 1 + ((n * 3 + 1) % 5));
      // shrink alphabet for speed when total is 1000
      const alphabet = total === 1000 ? 30 : total;
      const use = counts.slice(0, alphabet);
      const cum = cumFromCounts(use);
      const sum = cum[cum.length - 1];
      const symbols = Array.from({ length: 200 }, (_, i) => (i * 17 + n) % alphabet);
      const enc = new Encoder();
      for (const s of symbols) enc.encode(cum[s], cum[s + 1] - cum[s], sum);
      const buf = enc.finish();
      const dec = new Decoder(buf);
      for (let i = 0; i < symbols.length; i++) {
        const got = dec.decode(cum, sum);
        if (got !== symbols[i]) throw new Error(`fail total=${total} n=${n} i=${i} got=${got} want=${symbols[i]}`);
      }
    }
  }
  console.log('range self-test ok');
}

const invoked = process.argv[1] && process.argv[1].replaceAll('\\', '/').endsWith('/range.mjs');
if (invoked) selfTest();
