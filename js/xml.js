// Streaming XML scanning and input handling for NeTEx files.
// Works on byte chunks (Uint8Array); never holds a whole document in memory.
(function (root) {
  const NX = root.NX || (root.NX = {});

  const LT = 60;
  const GT = 62;
  const SLASH = 47;
  const QMARK = 63;
  const BANG = 33;
  const DASH = 45;
  const LBRACKET = 91;
  const DQUOTE = 34;
  const SQUOTE = 39;

  const utf8 = new TextDecoder('utf-8');

  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  NX.decodeEntities = function (s) {
    if (s.indexOf('&') < 0) {
      return s;
    }
    return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
      if (ENT[e]) {
        return ENT[e];
      }
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return String.fromCodePoint(cp);
    });
  };

  function indexOfSeq(buf, seq, from) {
    const first = seq[0];
    let i = from;
    for (;;) {
      i = buf.indexOf(first, i);
      if (i < 0 || i + seq.length > buf.length) {
        return -1;
      }
      let ok = true;
      for (let k = 1; k < seq.length; k++) {
        if (buf[i + k] !== seq[k]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        return i;
      }
      i++;
    }
  }
  const SEQ_COMMENT_END = [45, 45, 62];
  const SEQ_CDATA_END = [93, 93, 62];
  const SEQ_PI_END = [63, 62];

  function isWs(b) {
    return b === 32 || b === 10 || b === 13 || b === 9;
  }

  // Scanner: feed chunks with push(); calls handler.open(name, sc, attrStart, attrEnd, selfClosing, lt, gt),
  // handler.close(name, sc, lt, gt) and, when handler.wantText is true, handler.text(str).
  // Element names are local names (namespace prefix removed).
  class Scanner {
    constructor(handler) {
      this.h = handler;
      this.carry = null;
      this.buf = null;
      this.base = 0; // absolute offset of buf[0]
      this.cap = null; // raw capture pieces
      this.capStart = -1;
      this.names = new Map();
      this.stopped = false;
    }

    push(chunk) {
      let buf = chunk;
      if (this.carry) {
        buf = new Uint8Array(this.carry.length + chunk.length);
        buf.set(this.carry);
        buf.set(chunk, this.carry.length);
        this.carry = null;
      }
      this.buf = buf;
      const used = this.scan(buf);
      if (this.cap && this.capStart >= 0) {
        this.keep(buf, this.capStart, used);
        this.capStart = 0;
      }
      this.base += used;
      if (used < buf.length) {
        this.carry = buf.slice(used);
      }
      this.buf = null;
    }

    // Start copying raw bytes from position lt of the current buffer, keeping at most max bytes.
    // A whole frame or PublicationDelivery can be larger than the longest string a browser can hold
    // (about 512 MB in Chrome, "Invalid string length"), so only its start is kept.
    startCapture(lt, max) {
      this.cap = [];
      this.capStart = lt;
      this.capLen = 0;
      this.capTotal = 0;
      this.capMax = max || Infinity;
    }

    keep(buf, s, e) {
      this.capTotal += e - s;
      const room = this.capMax - this.capLen;
      if (room > 0) {
        const piece = buf.slice(s, Math.min(e, s + room));
        this.cap.push(piece);
        this.capLen += piece.length;
      }
    }

    // Stop copying at position end (exclusive) of the current buffer. Returns the captured text, the
    // element's full size in bytes, and whether the text was cut short.
    endCapture(end) {
      this.keep(this.buf, this.capStart, end);
      let all = new Uint8Array(this.capLen);
      let o = 0;
      for (const p of this.cap) {
        all.set(p, o);
        o += p.length;
      }
      const truncated = this.capTotal > this.capLen;
      if (truncated) {
        // End at a line break rather than in the middle of a tag or character.
        const nl = all.lastIndexOf(10);
        if (nl > all.length / 2) {
          all = all.subarray(0, nl);
        }
      }
      const bytes = this.capTotal;
      this.cap = null;
      this.capStart = -1;
      return { xml: utf8.decode(all), bytes, truncated };
    }

    name(buf, s, e) {
      // Local name, cached by a small hash to avoid decoding the same names millions of times.
      let p = s;
      for (let k = s; k < e; k++) {
        if (buf[k] === 58) {
          p = k + 1;
        }
      }
      let hsh = e - p;
      for (let k = p; k < e; k++) {
        hsh = (hsh * 31 + buf[k]) | 0;
      }
      const hit = this.names.get(hsh);
      if (hit !== undefined) {
        const b = hit.b;
        if (b.length === e - p) {
          let same = true;
          for (let k = 0; k < b.length; k++) {
            if (b[k] !== buf[p + k]) {
              same = false;
              break;
            }
          }
          if (same) {
            return hit.s;
          }
        }
        return utf8.decode(buf.subarray(p, e));
      }
      const str = utf8.decode(buf.subarray(p, e));
      this.names.set(hsh, { b: buf.slice(p, e), s: str });
      return str;
    }

    // Parse the attributes between s and e of the current buffer into an object (local names).
    attrs(s, e) {
      const buf = this.buf;
      const out = {};
      let i = s;
      while (i < e) {
        while (i < e && isWs(buf[i])) {
          i++;
        }
        if (i >= e) {
          break;
        }
        const ns = i;
        while (i < e && buf[i] !== 61 && !isWs(buf[i])) {
          i++;
        }
        const nameStr = this.name(buf, ns, i);
        while (i < e && buf[i] !== DQUOTE && buf[i] !== SQUOTE) {
          i++;
        }
        const q = buf[i];
        const vs = i + 1;
        let ve = buf.indexOf(q, vs);
        if (ve < 0 || ve > e) {
          ve = e;
        }
        out[nameStr] = NX.decodeEntities(utf8.decode(buf.subarray(vs, ve)));
        i = ve + 1;
      }
      return out;
    }

    scan(buf) {
      const h = this.h;
      const n = buf.length;
      let i = 0;
      while (i < n && !this.stopped) {
        const lt = buf.indexOf(LT, i);
        if (lt < 0) {
          return i;
        }
        if (lt > i && h.wantText) {
          let k = i;
          while (k < lt && isWs(buf[k])) {
            k++;
          }
          if (k < lt) {
            h.text(NX.decodeEntities(utf8.decode(buf.subarray(i, lt))));
          }
        }
        if (lt + 1 >= n) {
          return lt;
        }
        const c = buf[lt + 1];
        if (c === BANG) {
          if (buf[lt + 2] === DASH && buf[lt + 3] === DASH) {
            const end = indexOfSeq(buf, SEQ_COMMENT_END, lt + 4);
            if (end < 0) {
              return lt;
            }
            i = end + 3;
            continue;
          }
          if (buf[lt + 2] === LBRACKET) {
            const end = indexOfSeq(buf, SEQ_CDATA_END, lt + 9);
            if (end < 0) {
              return lt;
            }
            if (h.wantText) {
              h.text(utf8.decode(buf.subarray(lt + 9, end)));
            }
            i = end + 3;
            continue;
          }
          const gt = buf.indexOf(GT, lt);
          if (gt < 0) {
            return lt;
          }
          i = gt + 1;
          continue;
        }
        if (c === QMARK) {
          const end = indexOfSeq(buf, SEQ_PI_END, lt + 2);
          if (end < 0) {
            return lt;
          }
          i = end + 2;
          continue;
        }
        // Find the end of the tag; '>' may appear inside quoted attribute values.
        let gt = buf.indexOf(GT, lt + 1);
        if (gt < 0) {
          return lt;
        }
        let hasQuote = false;
        for (let k = lt + 1; k < gt; k++) {
          if (buf[k] === DQUOTE || buf[k] === SQUOTE) {
            hasQuote = true;
            break;
          }
        }
        if (hasQuote) {
          let j = lt + 1;
          let quote = 0;
          for (; j < n; j++) {
            const b = buf[j];
            if (quote) {
              if (b === quote) {
                quote = 0;
              }
            } else if (b === DQUOTE || b === SQUOTE) {
              quote = b;
            } else if (b === GT) {
              break;
            }
          }
          if (j >= n) {
            return lt;
          }
          gt = j;
        }
        if (c === SLASH) {
          let e = lt + 2;
          while (e < gt && !isWs(buf[e])) {
            e++;
          }
          h.close(this.name(buf, lt + 2, e), this, lt, gt);
        } else {
          let e = lt + 1;
          while (e < gt && !isWs(buf[e]) && buf[e] !== SLASH) {
            e++;
          }
          const self = buf[gt - 1] === SLASH;
          const nm = this.name(buf, lt + 1, e);
          h.open(nm, this, e, self ? gt - 1 : gt, self, lt, gt);
          if (self && !this.stopped) {
            h.close(nm, this, lt, gt);
          }
        }
        i = gt + 1;
      }
      return i;
    }
  }
  NX.Scanner = Scanner;

  // ---------- inputs ----------

  function lower(name) {
    return String(name || '').toLowerCase();
  }
  const isXmlName = (n) => /\.xml(\.gz)?$/.test(lower(n)) || /\.gz$/.test(lower(n));

  // Count bytes flowing through (the compressed side, for progress).
  function counter(onBytes) {
    return new TransformStream({
      transform(chunk, ctl) {
        onBytes(chunk.length);
        ctl.enqueue(chunk);
      },
    });
  }

  function gunzip(stream) {
    return stream.pipeThrough(new DecompressionStream('gzip'));
  }

  async function readBlob(blob, start, end) {
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
  }

  // Read a zip's central directory with Blob.slice (random access), no full read.
  async function zipEntries(blob) {
    const size = blob.size;
    const tailLen = Math.min(size, 65557);
    const tail = await readBlob(blob, size - tailLen, size);
    const dv = new DataView(tail.buffer);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) {
      throw new Error('Not a zip file (no end of central directory).');
    }
    let count = dv.getUint16(eocd + 10, true);
    let cdSize = dv.getUint32(eocd + 12, true);
    let cdOff = dv.getUint32(eocd + 16, true);
    if (cdOff === 0xffffffff || count === 0xffff) {
      // Zip64: locator sits just before the EOCD.
      const loc = eocd - 20;
      if (loc >= 0 && dv.getUint32(loc, true) === 0x07064b50) {
        const z64off = Number(dv.getBigUint64(loc + 8, true));
        const z = await readBlob(blob, z64off, z64off + 56);
        const zv = new DataView(z.buffer);
        count = Number(zv.getBigUint64(32, true));
        cdSize = Number(zv.getBigUint64(40, true));
        cdOff = Number(zv.getBigUint64(48, true));
      }
    }
    const cd = await readBlob(blob, cdOff, cdOff + cdSize);
    const cv = new DataView(cd.buffer);
    const out = [];
    let p = 0;
    for (let k = 0; k < count && p + 46 <= cd.length; k++) {
      if (cv.getUint32(p, true) !== 0x02014b50) {
        break;
      }
      const method = cv.getUint16(p + 10, true);
      let comp = cv.getUint32(p + 20, true);
      let uncomp = cv.getUint32(p + 24, true);
      const nl = cv.getUint16(p + 28, true);
      const xl = cv.getUint16(p + 30, true);
      const cl = cv.getUint16(p + 32, true);
      let local = cv.getUint32(p + 42, true);
      const name = utf8.decode(cd.subarray(p + 46, p + 46 + nl));
      // Zip64 extra field.
      let x = p + 46 + nl;
      const xe = x + xl;
      while (x + 4 <= xe) {
        const id = cv.getUint16(x, true);
        const len = cv.getUint16(x + 2, true);
        if (id === 1) {
          let q = x + 4;
          if (uncomp === 0xffffffff) {
            uncomp = Number(cv.getBigUint64(q, true));
            q += 8;
          }
          if (comp === 0xffffffff) {
            comp = Number(cv.getBigUint64(q, true));
            q += 8;
          }
          if (local === 0xffffffff) {
            local = Number(cv.getBigUint64(q, true));
          }
        }
        x += 4 + len;
      }
      out.push({ name, method, comp, uncomp, local });
      p += 46 + nl + xl + cl;
    }
    return out;
  }

  async function zipEntryStream(blob, e, onBytes) {
    const h = await readBlob(blob, e.local, e.local + 30);
    const hv = new DataView(h.buffer);
    const start = e.local + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
    let raw = blob.slice(start, start + e.comp).stream();
    if (onBytes) {
      raw = raw.pipeThrough(counter(onBytes));
    }
    if (e.method === 0) {
      return raw;
    }
    if (e.method === 8) {
      return raw.pipeThrough(new DecompressionStream('deflate-raw'));
    }
    throw new Error('Unsupported zip compression method ' + e.method + ' for ' + e.name);
  }

  // Expand a source (File/Blob with a name, or {name, url}) into XML documents:
  // [{name, size, open(onBytes) -> ReadableStream of XML bytes}]
  NX.expand = async function (src) {
    let blob = src.blob || src;
    const name = src.name || 'input';
    if (src.url) {
      const res = await fetch(src.url);
      if (!res.ok) {
        throw new Error('Could not fetch ' + src.url + ' (' + res.status + ')');
      }
      blob = await res.blob();
    }
    const n = lower(name);
    if (n.endsWith('.zip')) {
      const out = [];
      for (const e of await zipEntries(blob)) {
        const en = lower(e.name);
        if (en.endsWith('/') || en.includes('__macosx/')) {
          continue;
        }
        if (en.endsWith('.zip')) {
          const inner = await new Response(await zipEntryStream(blob, e)).blob();
          const sub = await NX.expand({ name: e.name, blob: inner });
          sub.forEach((s) => (s.name = name + ' › ' + s.name));
          out.push(...sub);
          continue;
        }
        if (!isXmlName(en)) {
          continue;
        }
        out.push({
          name: name + ' › ' + e.name,
          size: e.comp,
          xmlSize: en.endsWith('.gz') ? 0 : e.uncomp,
          open: async (onBytes) => {
            const s = await zipEntryStream(blob, e, onBytes);
            return en.endsWith('.gz') ? gunzip(s) : s;
          },
        });
      }
      return out;
    }
    return [
      {
        name,
        size: blob.size,
        xmlSize: n.endsWith('.gz') ? 0 : blob.size,
        open: async (onBytes) => {
          let s = blob.stream().pipeThrough(counter(onBytes));
          // Detect gzip by magic bytes rather than trusting the name.
          const head = await readBlob(blob, 0, 2);
          if (head[0] === 0x1f && head[1] === 0x8b) {
            s = gunzip(s);
          }
          return s;
        },
      },
    ];
  };

  // Let the page repaint between chunks. setTimeout is throttled to ~1 s in background tabs, so use a
  // MessageChannel task instead, and do not yield at all while the page is hidden.
  const channel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
  const waiting = [];
  if (channel) {
    channel.port1.onmessage = () => {
      const r = waiting.shift();
      if (r) {
        r();
      }
    };
    // In Node an open port keeps the process alive.
    if (channel.port1.unref) {
      channel.port1.unref();
    }
  }
  const yieldUI = () => {
    if (typeof document !== 'undefined' && document.hidden) {
      return Promise.resolve();
    }
    if (!channel) {
      return new Promise((r) => setTimeout(r, 0));
    }
    return new Promise((r) => {
      waiting.push(r);
      channel.port2.postMessage(0);
    });
  };

  // Stream one document through a handler. onProgress(compressedBytesRead, xmlBytes) is called periodically.
  NX.scanDoc = async function (doc, handler, opts) {
    opts = opts || {};
    let read = 0;
    let xmlBytes = 0;
    const stream = await doc.open((b) => (read += b));
    const sc = new Scanner(handler);
    handler.scanner = sc;
    const reader = stream.getReader();
    let last = performance.now();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        xmlBytes += value.length;
        sc.push(value);
        if (sc.stopped || (opts.signal && opts.signal.aborted)) {
          await reader.cancel().catch(() => {});
          break;
        }
        const now = performance.now();
        if (now - last > 80) {
          last = now;
          if (opts.onProgress) {
            opts.onProgress(read, xmlBytes);
          }
          await yieldUI();
        }
      }
    } finally {
      reader.releaseLock();
    }
    if (opts.onProgress) {
      opts.onProgress(read, xmlBytes);
    }
    return { xmlBytes, stopped: sc.stopped };
  };

  // Re-stream documents and return the raw XML of elements matching name (and optionally id / text).
  NX.findRaw = async function (docs, opts) {
    const want = opts.name;
    const id = opts.id || '';
    const needle = (opts.text || '').toLowerCase();
    const limit = opts.limit || 1;
    const found = [];
    let total = 0;
    for (const doc of docs) {
      let depth = 0;
      let capturing = false;
      const h = {
        wantText: false,
        open(name, sc, as, ae, self, lt) {
          if (capturing) {
            if (name === want) {
              depth++;
            }
            return;
          }
          if (name !== want) {
            return;
          }
          if (id) {
            const a = sc.attrs(as, ae);
            if (a.id !== id) {
              return;
            }
          }
          capturing = true;
          depth = 1;
          sc.startCapture(lt, opts.maxBytes);
          if (self) {
            depth = 1; // close follows immediately
          }
        },
        close(name, sc, lt, gt) {
          if (!capturing || name !== want) {
            return;
          }
          depth--;
          if (depth > 0) {
            return;
          }
          capturing = false;
          const c = sc.endCapture(gt + 1);
          total++;
          if (!needle || c.xml.toLowerCase().includes(needle)) {
            found.push({ doc: doc.name, xml: c.xml, bytes: c.bytes, truncated: c.truncated });
            if (found.length >= limit) {
              sc.stopped = true;
            }
          }
        },
      };
      await NX.scanDoc(doc, h, { signal: opts.signal, onProgress: opts.onProgress && ((r, x) => opts.onProgress(doc, r, x, found.length)) });
      if (found.length >= limit || (opts.signal && opts.signal.aborted)) {
        break;
      }
    }
    return { found, scanned: total };
  };
})(typeof window !== 'undefined' ? window : globalThis);
