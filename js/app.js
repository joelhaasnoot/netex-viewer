(function () {
  const NX = window.NX;
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => [...(el || document).querySelectorAll(s)];

  const SAMPLES = [
    'input/NeTEx_WSF_WSF_20261006_20261006.xml',
    'input/NeTEx_ARR_NL_20261129_20261129_1404.xml.gz',
    'input/NeTEx_DOVA_epiap_2026-09-05.xml.gz',
  ];

  const MODES = {
    bus: { label: 'Bus', color: '#1b5fd0' },
    coach: { label: 'Coach', color: '#5b4bc4' },
    tram: { label: 'Tram', color: '#c2410c' },
    metro: { label: 'Metro', color: '#b91c1c' },
    rail: { label: 'Rail', color: '#a16207' },
    water: { label: 'Ferry', color: '#0e7490' },
    ferry: { label: 'Ferry', color: '#0e7490' },
    taxi: { label: 'Taxi', color: '#4d7c0f' },
    cableway: { label: 'Cableway', color: '#6d28d9' },
    funicular: { label: 'Funicular', color: '#6d28d9' },
    air: { label: 'Air', color: '#475569' },
  };
  const modeLabel = (t) => (MODES[t] || {}).label || t || 'Unknown';

  // Leaflet's canvas renderer can redraw after its map was removed (quick navigation); skip that.
  if (window.L && L.Canvas) {
    const redraw = L.Canvas.prototype._redraw;
    L.Canvas.prototype._redraw = function () {
      if (!this._ctx || !this._map) {
        return;
      }
      redraw.call(this);
    };
  }

  const state = {
    m: null,
    sources: [],
    docs: [],
    date: '',
    maps: [],
    abort: null,
    // Elements view: open/closed tree branches by path, and where the list was scrolled.
    treeOpen: new Map(),
    elScroll: 0,
  };

  // ---------- helpers ----------

  function esc(v) {
    return String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  const enc = encodeURIComponent;
  const fmtN = (n) => Number(n).toLocaleString('en-US');
  const T = NX.fmtTime;
  const shortId = (id) => String(id || '').split(':').slice(3).join(':') || id;

  function fmtDate(iso) {
    const d = new Date(iso + 'T12:00:00Z');
    return isNaN(d) ? iso : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }
  function fmtShort(iso) {
    const d = new Date(iso + 'T12:00:00Z');
    return isNaN(d) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }
  function fmtBytes(b) {
    if (b > 1e9) {
      return (b / 1e9).toFixed(2) + ' GB';
    }
    if (b > 1e6) {
      return (b / 1e6).toFixed(1) + ' MB';
    }
    return Math.max(1, Math.round(b / 1e3)) + ' kB';
  }

  function parseHash() {
    const h = location.hash.replace(/^#\/?/, '');
    const qi = h.indexOf('?');
    const pathPart = qi >= 0 ? h.slice(0, qi) : h;
    const qs = qi >= 0 ? h.slice(qi + 1) : '';
    const parts = pathPart.split('/').map((p) => {
      try {
        return decodeURIComponent(p);
      } catch (e) {
        return p;
      }
    });
    return { parts, q: new URLSearchParams(qs) };
  }

  function setQuery(updates) {
    const { parts, q } = parseHash();
    for (const [k, v] of Object.entries(updates)) {
      if (v === null || v === undefined || v === '') {
        q.delete(k);
      } else {
        q.set(k, v);
      }
    }
    const qs = q.toString();
    const next = '#/' + parts.map(enc).join('/') + (qs ? '?' + qs : '');
    if (next !== location.hash) {
      location.hash = next;
    }
  }

  function destroyMaps() {
    for (const map of state.maps) {
      try {
        map.stop();
        map.remove();
      } catch (e) {
        // A map removed mid-animation can throw; it is gone either way.
      }
    }
    state.maps = [];
  }

  function isDark() {
    const forced = document.documentElement.getAttribute('data-theme');
    if (forced) {
      return forced === 'dark';
    }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function makeMap(el) {
    const map = L.map(el, { preferCanvas: true, zoomControl: true });
    map.setView([52.2, 5.3], 8);
    if (L.maplibreGL && window.maplibregl) {
      L.maplibreGL({
        style: 'https://tiles.openfreemap.org/styles/' + (isDark() ? 'dark' : 'positron'),
        attribution:
          '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
      }).addTo(map);
    } else {
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        className: 'base-tiles',
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(map);
      if (isDark()) {
        el.classList.add('dark-tiles');
      }
    }
    state.maps.push(map);
    return map;
  }

  function lineColor(l) {
    if (l && /^[0-9a-fA-F]{6}$/.test(l.color || '')) {
      return '#' + l.color;
    }
    return (MODES[l && l.mode] || { color: '#555' }).color;
  }
  function lineText(l) {
    if (l && /^[0-9a-fA-F]{6}$/.test(l.textColor || '')) {
      return '#' + l.textColor;
    }
    return '#fff';
  }

  function lineBadge(l, big, link) {
    if (!l) {
      return '<span class="line-badge" style="background:#888">?</span>';
    }
    const style = 'background:' + lineColor(l) + ';color:' + lineText(l);
    const cls = 'line-badge' + (big ? ' lg' : '');
    const label = esc(l.pub || l.lpn || shortId(l.id));
    const title = esc(modeLabel(l.mode) + ' ' + (l.pub || '') + ': ' + l.name);
    if (link === false) {
      return '<span class="' + cls + '" style="' + style + '" title="' + title + '">' + label + '</span>';
    }
    return '<a class="' + cls + '" style="' + style + '" title="' + title + '" href="#/line/' + enc(l.id) + '">' + label + '</a>';
  }

  function lineSort(a, b) {
    const ma = Object.keys(MODES).indexOf(a.mode);
    const mb = Object.keys(MODES).indexOf(b.mode);
    if (ma !== mb) {
      return ma - mb;
    }
    const na = parseInt(a.pub, 10);
    const nb = parseInt(b.pub, 10);
    if (!isNaN(na) && !isNaN(nb) && na !== nb) {
      return na - nb;
    }
    return String(a.pub || a.name).localeCompare(String(b.pub || b.name)) || String(a.id).localeCompare(String(b.id));
  }

  function pointName(m, ref) {
    const p = NX.point(m, ref);
    return p ? p.name || p.code : shortId(ref);
  }

  function pointLink(m, ref) {
    const p = NX.point(m, ref);
    if (!p) {
      return '<span class="muted">' + esc(shortId(ref)) + '</span>';
    }
    return '<a href="#/stop/' + enc(ref) + '">' + esc(p.name || p.code) + '</a>';
  }

  function destText(m, id) {
    const d = m.dests.get(id);
    return d ? d.front || d.name : '';
  }

  // Destination at point k of a pattern; without a DestinationDisplay (Belgian, Italian data) the last stop.
  function passDest(m, p, k) {
    const t = destText(m, p.pts[k].dest || p.dest);
    if (t) {
      return t;
    }
    const last = p.pts.length ? NX.point(m, p.pts[p.pts.length - 1].ref) : null;
    return last ? last.name : '';
  }

  // Link to the raw XML of any element by id; the element name is taken from the id (NL:XXX:Element:...).
  function elementOf(id, fallback) {
    const parts = String(id || '').split(':');
    return parts.length >= 4 ? parts[2] : fallback || '';
  }
  function xmlLink(id, label, name) {
    if (!id) {
      return '';
    }
    const el = name || elementOf(id);
    return '<a class="xml-link" href="#/xml/' + enc(el) + '/' + enc(id) + '" title="Show the XML of ' + esc(id) + '">' + (label || 'XML') + '</a>';
  }

  function bindRowLinks(el) {
    $$('tr[data-href]', el).forEach((tr) =>
      tr.addEventListener('click', (e) => {
        if (e.target.closest('a,button,input')) {
          return;
        }
        location.hash = tr.getAttribute('data-href');
      })
    );
  }

  function bindSearch(input, fn) {
    if (!input) {
      return;
    }
    let to = null;
    input.addEventListener('input', () => {
      clearTimeout(to);
      to = setTimeout(() => fn(input.value), 250);
    });
    if (input.value) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }

  function stat(label, value, hint) {
    return `<div class="stat"><div class="label">${esc(label)}</div><div class="value">${value}</div>${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`;
  }

  function pager(total, page, size) {
    const pages = Math.max(1, Math.ceil(total / size));
    return `<div class="pager">
      <button class="btn" data-page="${page - 1}" ${page <= 0 ? 'disabled' : ''}>Previous</button>
      <span>${fmtN(Math.min(total, page * size + 1))}–${fmtN(Math.min(total, (page + 1) * size))} of ${fmtN(total)}</span>
      <button class="btn" data-page="${page + 1}" ${page >= pages - 1 ? 'disabled' : ''}>Next</button>
    </div>`;
  }
  function bindPager(el) {
    $$('[data-page]', el).forEach((b) => b.addEventListener('click', () => setQuery({ page: b.getAttribute('data-page') })));
  }

  // ---------- tooltip ----------

  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-tip]');
    const tip = $('#tooltip');
    if (!el) {
      tip.hidden = true;
      return;
    }
    tip.textContent = el.getAttribute('data-tip');
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const w = Math.min(320, tip.offsetWidth);
    tip.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px';
    tip.style.top = r.bottom + 6 + 'px';
  });

  // ---------- loading ----------

  async function load(sources) {
    $('#error').hidden = true;
    const list = $('#loadlist');
    list.hidden = false;
    list.innerHTML = '<div class="muted">Opening files…</div>';
    const t0 = performance.now();
    try {
      const remote = sources.filter((s) => s.url);
      if (remote.length) {
        list.innerHTML = remote
          .map((s, i) => `<div class="loadrow" id="dl-${i}">
            <div class="loadname">${esc(s.name)} <span class="muted small">${esc(s.url.startsWith('http') ? new URL(s.url).host : '')}</span></div>
            <div class="bar"><div class="fill" style="width:0"></div></div>
            <div class="loadinfo muted small">waiting</div>
          </div>`)
          .join('');
        remote.forEach((s, i) => {
          const row = $('#dl-' + i);
          const t = performance.now();
          s.onDownload = (got, total) => {
            $('.fill', row).style.width = total ? ((got / total) * 100).toFixed(1) + '%' : '0';
            const secs = Math.max((performance.now() - t) / 1000, 0.001);
            $('.loadinfo', row).textContent = `Downloading ${fmtBytes(got)}${total ? ' of ' + fmtBytes(total) : ''} · ${(got / 1e6 / secs).toFixed(1)} MB/s`;
          };
        });
      }
      const docs = [];
      for (const s of sources) {
        docs.push(...(await NX.expand(s)));
      }
      if (!docs.length) {
        throw new Error('No XML files found. Expected .xml, .xml.gz or a .zip containing them.');
      }
      list.innerHTML = docs
        .map((d, i) => `<div class="loadrow" id="ld-${i}">
          <div class="loadname">${esc(d.name)} <span class="muted">${esc(fmtBytes(d.size))}</span></div>
          <div class="bar"><div class="fill" style="width:0"></div></div>
          <div class="loadinfo muted small">waiting</div>
        </div>`)
        .join('') + '<div class="loadrow" id="ld-build" hidden><div class="loadname">Building indexes…</div></div>';
      const c = new NX.Collector();
      for (let i = 0; i < docs.length; i++) {
        const d = docs[i];
        const row = $('#ld-' + i);
        const t = performance.now();
        let elements = 0;
        c.startDoc(d.name);
        const before = c.J.id.length;
        const r = await NX.scanDoc(d, c, {
          onProgress: (read, xml) => {
            const frac = d.size ? Math.min(1, read / d.size) : 0;
            $('.fill', row).style.width = (frac * 100).toFixed(1) + '%';
            const secs = (performance.now() - t) / 1000;
            elements = 0;
            $('.loadinfo', row).textContent = `${fmtBytes(xml)} XML read · ${fmtN(c.J.id.length - before)} journeys · ${(xml / 1e6 / Math.max(secs, 0.001)).toFixed(0)} MB/s`;
          },
        });
        d.xmlBytes = r.xmlBytes;
        d.ms = Math.round(performance.now() - t);
        d.journeys = c.J.id.length - before;
        $('.fill', row).style.width = '100%';
        $('.loadinfo', row).textContent = `${fmtBytes(r.xmlBytes)} XML · ${fmtN(d.journeys)} journeys · ${(d.ms / 1000).toFixed(1)} s`;
        void elements;
      }
      $('#ld-build').hidden = false;
      await new Promise((r) => setTimeout(r, 20));
      const m = NX.build(c, docs);
      m.loadMs = Math.round(performance.now() - t0);
      state.m = m;
      state.sources = sources;
      state.docs = docs;
      start();
    } catch (e) {
      console.error(e);
      list.hidden = true;
      const err = $('#error');
      err.hidden = false;
      const msg = e && e.message ? e.message : String(e);
      const failed = sources.filter((s) => s.url && msg.includes(s.url));
      err.innerHTML = esc('Could not read the files: ' + msg) +
        (failed.length ? ' You can download ' + failed.map((s) => `<a href="${esc(s.url)}">${esc(s.name)}</a>`).join(', ') + ' yourself and drop it here.' : '');
    }
  }

  function defaultDate(m) {
    const today = Math.floor(Date.now() / 86400000);
    if (today >= m.first && today <= m.last && m.dayCounts[today - m.d0] > 0) {
      return NX.dayIso(today);
    }
    // First day with service from today on, else the first day with service.
    for (let d = Math.max(today, m.first); d <= m.last; d++) {
      if (m.dayCounts[d - m.d0] > 0) {
        return NX.dayIso(d);
      }
    }
    for (let d = m.first; d <= m.last; d++) {
      if (m.dayCounts[d - m.d0] > 0) {
        return NX.dayIso(d);
      }
    }
    return NX.dayIso(m.first);
  }

  function start() {
    const m = state.m;
    state.date = defaultDate(m);
    $('#landing').hidden = true;
    $('#view').hidden = false;
    $('#nav').hidden = false;
    $('#topbar-right').hidden = false;
    // Stop places only (e.g. the CHB (EPIAP) export): no timetable tabs or date.
    const tt = m.nJ > 0;
    $$('[data-nav="lines"], [data-nav="calendar"]').forEach((a) => (a.hidden = !tt));
    $('.date-pick').hidden = !tt;
    const di = $('#date');
    di.value = state.date;
    di.min = NX.dayIso(m.first);
    di.max = NX.dayIso(m.last);
    $('#dataset').textContent = state.docs.map((d) => d.name.split(' › ').pop()).join(', ');
    $('#dataset').title = state.docs.map((d) => d.name).join('\n');
    const errs = m.issues.filter((i) => i.severity === 'error').length;
    $('#issue-count').textContent = errs ? String(errs) : '';
    if (!location.hash || location.hash === '#' || location.hash === '#/') {
      location.hash = '#/overview';
    }
    render();
  }

  function initLanding() {
    const drop = $('#drop');
    const input = $('#file');
    input.addEventListener('change', () => {
      if (input.files.length) {
        load([...input.files]);
      }
    });
    ['dragenter', 'dragover'].forEach((ev) =>
      drop.addEventListener(ev, (e) => {
        e.preventDefault();
        drop.classList.add('over');
      })
    );
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      const files = [...(e.dataTransfer.files || [])];
      if (files.length) {
        load(files);
      }
    });
    $('#unload').addEventListener('click', () => {
      location.href = location.pathname;
    });
    $('#date').addEventListener('change', (e) => {
      if (e.target.value) {
        state.date = e.target.value;
        render();
      }
    });

    initNdov();
    if (isLocal()) {
      findSamples().then((ok) => {
        if (!ok.length) {
          return;
        }
        $('#samples').hidden = false;
        $('#sample-list').innerHTML = ok.map((s) => '<button class="btn" data-sample="' + esc(s) + '">' + esc(s.split('/').pop()) + '</button>').join('') +
          (ok.length > 1 ? '<button class="btn" data-sample="' + esc(ok.join(',')) + '">All together</button>' : '');
        $$('[data-sample]').forEach((b) => b.addEventListener('click', () => loadUrls(b.getAttribute('data-sample').split(','))));
      });
    }
    const src = new URLSearchParams(location.search).get('src');
    if (src) {
      loadUrls(src.split(','));
    }
  }

  // Files in input/: read the folder listing (python's http.server makes one), else try the SAMPLES list.
  async function findSamples() {
    try {
      const res = await fetch('input/');
      if (res.ok && /html/.test(res.headers.get('content-type') || '')) {
        const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
        const names = [...doc.querySelectorAll('a[href]')]
          .map((a) => decodeURIComponent(a.getAttribute('href')))
          .filter((h) => !h.includes('/') && /\.(xml|xml\.gz|gz|zip)$/i.test(h))
          // The CHB's own exports are not NeTEx.
          .filter((h) => !/ExportCHB/i.test(h))
          .sort();
        if (names.length) {
          return names.map((h) => 'input/' + h);
        }
      }
    } catch (e) {
      // No listing; fall back to the fixed list.
    }
    const found = await Promise.all(SAMPLES.map((s) => fetch(s, { method: 'HEAD' }).then((r) => (r.ok ? s : null)).catch(() => null)));
    return found.filter(Boolean);
  }

  function loadUrls(urls) {
    load(urls.map((u) => ({ name: decodeURIComponent(u.split('/').pop()), url: u })));
  }

  // ---------- NDOV Loket ----------

  const NDOV_BASE = 'https://data.ndovloket.nl/netex/';
  // Carrier part of the NDOV file names (NeTEx_<OP>_<SUB>_…), named as on ndovloket.nl.
  const CARRIERS = {
    ARR_NL: 'Arriva Nederland',
    CXX_AML: 'Connexxion Amstelland-Meerlanden',
    CXX_GD: 'Connexxion Groningen Drenthe',
    CXX_GOOI: 'Connexxion Gooi en Vechtstreek',
    'CXX_HLM-IJM': 'Connexxion Haarlem-IJmond',
    CXX_HWGO: 'Connexxion HWGO',
    CXX_NHN: 'Connexxion Noord-Holland Noord',
    CXX_PARKSHUT: 'Connexxion Parkshuttle',
    CXX_SAN: 'Connexxion Arnhem Nijmegen',
    CXX_SRE: 'Hermes (SRE)',
    CXX_UBI: 'Connexxion Utrecht Binnen',
    CXX_VZ: 'Connexxion Veluwe Zuid',
    CXX_ZLD: 'Connexxion Zeeland',
    'EBS_HGL-STR': 'EBS Haaglanden Streek',
    EBS_IJV: 'EBS IJssel-Vecht',
    EBS_VPR: 'EBS Voorne-Putten en Rozenburg',
    EBS_ZW: 'EBS Zaanstreek-Waterland',
    GVB_GVB: 'GVB',
    HTM_Bus: 'HTM Bus',
    HTM_Rail: 'HTM Tram',
    KEOLIS_KEOLIS: 'Keolis Nederland',
    QBUZZ_DMG: 'Qbuzz DMG',
    QBUZZ_FY: 'Qbuzz Fryslân',
    QBUZZ_GD: 'Qbuzz Groningen Drenthe',
    'QBUZZ_U-OV': 'U-OV (Qbuzz Utrecht)',
    QBUZZ_WATERBUS: 'Waterbus',
    QBUZZ_ZHN: 'Qbuzz Zuid-Holland Noord',
    RET_ALL: 'RET',
    ZTM_ALL: 'ZTM',
    DOEKSEN_DOEKSEN: 'Rederij Doeksen',
    TESO_TESO: 'TESO',
    WPD_WPD: 'Wagenborg Passagiersdiensten',
    WSF_WSF: 'Westerschelde Ferry',
    MOJO_MOJO: 'Mojo Events',
    PNB_Bravoflex: 'PNB Bravoflex',
    DOVA_epiap: 'CHB (EPIAP) stop places',
  };
  const FOLDERS = {
    arr: 'Arriva',
    cxx: 'Connexxion',
    delijn: 'De Lijn',
    doeksen: 'Doeksen',
    ebs: 'EBS',
    enum: 'Codespaces, authorities',
    epiap: 'CHB (EPIAP) stops',
    gvb: 'GVB',
    htm: 'HTM',
    keolis: 'Keolis',
    mojo: 'Mojo',
    pnb: 'PNB',
    qbuzz: 'Qbuzz',
    ret: 'RET',
    teso: 'TESO',
    test: 'Test',
    wpd: 'Wagenborg',
    wsf: 'Westerschelde Ferry',
    ztm: 'ZTM',
  };
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  function isLocal() {
    return /^(localhost|127\.0\.0\.1|\[::1\]|.*\.localhost)$/.test(location.hostname);
  }

  // A different base (e.g. a local CORS proxy) can be set with ?ndovbase= when developing.
  function ndovBase() {
    const o = isLocal() && new URLSearchParams(location.search).get('ndovbase');
    if (o) {
      return o.endsWith('/') ? o : o + '/';
    }
    return NDOV_BASE;
  }

  function carrierOf(file) {
    const mm = /^NeTEx_([^_]+)_([^_.]+)/.exec(file);
    if (!mm) {
      return { key: file, label: file };
    }
    const key = mm[1] + '_' + mm[2];
    return { key, label: CARRIERS[key] || mm[1] + ' ' + mm[2] };
  }

  // "02-Dec-2026 17:15" → ms (the server's local time, read as UTC; only used for ordering).
  function listDate(s) {
    const mm = /(\d+)-([A-Za-z]{3})-(\d{4})\s+(\d+):(\d+)/.exec(s || '');
    if (!mm) {
      return 0;
    }
    return Date.UTC(+mm[3], MONTHS.indexOf(mm[2].toLowerCase()), +mm[1], +mm[4], +mm[5]);
  }

  // Read one directory listing of the NDOV data server.
  const ndovCache = new Map();
  function ndovList(path) {
    if (ndovCache.has(path)) {
      return ndovCache.get(path);
    }
    const p = (async () => {
      let res;
      try {
        res = await fetch(ndovBase() + path);
      } catch (e) {
        throw new Error('blocked or unreachable');
      }
      if (!res.ok) {
        throw new Error('HTTP ' + res.status);
      }
      const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
      const out = [];
      for (const a of doc.querySelectorAll('table a[href]')) {
        const href = a.getAttribute('href');
        if (!href || href.startsWith('.') || href.startsWith('?') || href.startsWith('/') || href.includes(':')) {
          continue;
        }
        const tr = a.closest('tr');
        const dateEl = tr && tr.querySelector('.date');
        const sizeEl = tr && tr.querySelector('td.size');
        const date = dateEl ? dateEl.textContent.trim() : '';
        const size = sizeEl ? sizeEl.textContent.trim() : '';
        out.push({
          name: decodeURIComponent(href.replace(/\/$/, '')),
          href,
          dir: href.endsWith('/'),
          date,
          t: listDate(date),
          size: size === '-' ? '' : size,
        });
      }
      return out;
    })();
    ndovCache.set(path, p);
    p.catch(() => ndovCache.delete(path));
    return p;
  }

  const ndov = { path: '', sel: new Set(), older: false, epiap: true };

  function ndovFail(el, e) {
    el.innerHTML = `<div class="muted small">Could not read the file list from ${esc(new URL(ndovBase()).host)} (${esc(e.message)}). The server has to allow this page to read it (a CORS header). Until then, <a href="${esc(ndovBase() + ndov.path)}">download a file there</a> and drop it above.</div>`;
  }

  async function initNdov() {
    const box = $('#ndov-folders');
    let list;
    try {
      list = await ndovList('');
    } catch (e) {
      ndovFail(box, e);
      return;
    }
    const dirs = list.filter((f) => f.dir);
    box.innerHTML = dirs
      .map((f) => `<button class="chip" data-ndov="${esc(f.href)}" title="${esc(f.name + '/ · ' + f.date)}">${esc(FOLDERS[f.name] || f.name.toUpperCase())}</button>`)
      .join('');
    $$('[data-ndov]', box).forEach((b) => b.addEventListener('click', () => ndovOpen(b.getAttribute('data-ndov'))));
    let last = '';
    try {
      last = localStorage.getItem('netex-viewer.ndov') || '';
    } catch (e) {
      last = '';
    }
    if (last && dirs.some((f) => last.startsWith(f.href))) {
      ndovOpen(last);
    }
  }

  async function ndovOpen(path) {
    ndov.path = path;
    try {
      localStorage.setItem('netex-viewer.ndov', path);
    } catch (e) {
      // Storage may be unavailable; the folder is just not remembered.
    }
    const top = path.split('/')[0] + '/';
    $$('[data-ndov]', $('#ndov-folders')).forEach((b) => b.classList.toggle('on', b.getAttribute('data-ndov') === top));
    const el = $('#ndov-files');
    el.innerHTML = '<div class="muted small">Reading ' + esc(path) + '…</div>';
    let list;
    try {
      list = await ndovList(path);
    } catch (e) {
      ndovFail(el, e);
      return;
    }
    if (ndov.path !== path) {
      return;
    }
    ndovRender(list);
  }

  function ndovRender(list) {
    const el = $('#ndov-files');
    const path = ndov.path;
    const base = ndovBase();
    const parts = path.split('/').filter(Boolean);
    const crumbs = parts.length > 1
      ? '<div class="crumbs small">' + parts.map((p, i) => `<a href="#" data-ndov-go="${esc(parts.slice(0, i + 1).join('/') + '/')}">${esc(p)}</a>`).join(' › ') + '</div>'
      : '';
    const dirs = list.filter((f) => f.dir);
    const files = list.filter((f) => !f.dir && /\.(xml|gz|zip)$/i.test(f.name));
    const groups = new Map();
    for (const f of files) {
      const c = carrierOf(f.name);
      if (!groups.has(c.key)) {
        groups.set(c.key, { label: c.label, files: [] });
      }
      groups.get(c.key).files.push(f);
    }
    const gs = [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
    gs.forEach((g) => g.files.sort((a, b) => b.t - a.t || b.name.localeCompare(a.name)));
    const older = gs.reduce((n, g) => n + g.files.length - 1, 0);
    const rows = [];
    for (const g of gs) {
      g.files.forEach((f, i) => {
        if (i > 0 && !ndov.older) {
          return;
        }
        const url = base + path + f.href;
        rows.push(`<tr class="clickable${i > 0 ? ' older' : ''}${ndov.sel.has(url) ? ' sel' : ''}" data-url="${esc(url)}">
          <td><input type="checkbox" ${ndov.sel.has(url) ? 'checked' : ''} aria-label="Select ${esc(f.name)}"></td>
          <td class="carrier">${i === 0 ? esc(g.label) : ''}</td>
          <td class="name"><a href="${esc(url)}" title="Download">${esc(f.name)}</a></td>
          <td>${esc(f.date)}</td>
          <td class="num">${esc(f.size)}</td>
        </tr>`);
      });
    }
    el.innerHTML = crumbs +
      (dirs.length ? '<div class="chips">' + dirs.map((d) => `<button class="chip" data-ndov-go="${esc(path + d.href)}">${esc(d.name)}/</button>`).join('') + '</div>' : '') +
      (files.length
        ? `<div class="table-wrap" style="margin-top:8px"><table class="data">
            <thead><tr><th></th><th>Carrier</th><th>File</th><th>Modified</th><th class="num">Size</th></tr></thead>
            <tbody>${rows.join('')}</tbody></table></div>`
        : dirs.length ? '' : '<div class="empty-note">No files in this folder.</div>') +
      `<div class="ndov-actions">
        ${older ? `<label><input type="checkbox" id="ndov-older" ${ndov.older ? 'checked' : ''}> Older versions (${fmtN(older)})</label>` : ''}
        ${path.startsWith('epiap') ? '' : `<label title="Resolves the QuayRefs of the timetable"><input type="checkbox" id="ndov-epiap" ${ndov.epiap ? 'checked' : ''}> Add the latest CHB (EPIAP) stop places</label>`}
        <span class="spacer"></span>
        <button class="btn primary" id="ndov-load" ${ndov.sel.size ? '' : 'disabled'}>${ndov.sel.size ? 'Load ' + ndov.sel.size + (ndov.sel.size === 1 ? ' file' : ' files') : 'Select files to load'}</button>
      </div>`;
    $$('[data-ndov-go]', el).forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      ndovOpen(a.getAttribute('data-ndov-go'));
    }));
    $$('tr[data-url]', el).forEach((tr) => tr.addEventListener('click', (e) => {
      if (e.target.closest('a')) {
        return;
      }
      const url = tr.getAttribute('data-url');
      if (ndov.sel.has(url)) {
        ndov.sel.delete(url);
      } else {
        ndov.sel.add(url);
      }
      ndovRender(list);
    }));
    const o = $('#ndov-older', el);
    if (o) {
      o.addEventListener('change', () => {
        ndov.older = o.checked;
        ndovRender(list);
      });
    }
    const ep = $('#ndov-epiap', el);
    if (ep) {
      ep.addEventListener('change', () => (ndov.epiap = ep.checked));
    }
    $('#ndov-load', el).addEventListener('click', ndovLoad);
  }

  async function ndovLoad() {
    const urls = [...ndov.sel];
    if (ndov.epiap && !urls.some((u) => /\/epiap\//.test(u))) {
      try {
        const latest = (await ndovList('epiap/')).filter((f) => !f.dir).sort((a, b) => b.t - a.t)[0];
        if (latest) {
          urls.push(ndovBase() + 'epiap/' + latest.href);
        }
      } catch (e) {
        // Load the timetable without stop places; the stop pages say what is missing.
      }
    }
    // Make the page link to these files, so it can be shared or reloaded.
    const q = new URLSearchParams(location.search);
    q.set('src', urls.join(','));
    history.replaceState(null, '', location.pathname + '?' + q.toString());
    loadUrls(urls);
  }

  // ---------- router ----------

  const routes = {
    overview: viewOverview,
    lines: viewLines,
    line: viewLine,
    journey: viewJourney,
    stops: viewStops,
    stop: viewStop,
    stopplace: viewStopPlace,
    calendar: viewCalendar,
    map: viewMap,
    elements: viewElements,
    xml: viewXml,
    issues: viewIssues,
  };

  let lastRouteKey = '';
  function render() {
    if (!state.m) {
      return;
    }
    if (state.abort) {
      state.abort.abort();
      state.abort = null;
    }
    const { parts, q } = parseHash();
    const name = parts[0] || 'overview';
    const fn = routes[name] || viewOverview;
    $$('[data-nav]').forEach((a) => {
      const n = a.getAttribute('data-nav');
      a.classList.toggle('active', n === name || (n === 'lines' && (name === 'line' || name === 'journey')) || (n === 'stops' && (name === 'stop' || name === 'stopplace')) || (n === 'elements' && name === 'xml'));
    });
    destroyMaps();
    const view = $('#view');
    const routeKey = parts.join('/');
    const keepScroll = routeKey === lastRouteKey;
    const y = window.scrollY;
    view.innerHTML = '';
    try {
      fn(view, parts.slice(1), q);
    } catch (e) {
      console.error(e);
      view.innerHTML = '<div class="error">This view failed: ' + esc(e.message) + '</div>';
    }
    window.scrollTo(0, keepScroll ? y : 0);
    lastRouteKey = routeKey;
  }
  window.addEventListener('hashchange', render);

  // ---------- overview ----------

  function viewOverview(el) {
    const m = state.m;
    const J = m.J;
    let dead = 0;
    for (let i = 0; i < m.nJ; i++) {
      if (J.kind[i]) {
        dead++;
      }
    }
    const byMode = new Map();
    for (const l of m.lines.values()) {
      byMode.set(l.mode, (byMode.get(l.mode) || 0) + 1);
    }
    const counts = { error: 0, warn: 0, info: 0 };
    m.issues.forEach((i) => counts[i.severity]++);
    const ops = [...m.operators.values()];
    const auths = [...m.authorities.values()];
    const linesPerOp = new Map();
    for (const l of m.lines.values()) {
      linesPerOp.set(l.op, (linesPerOp.get(l.op) || 0) + 1);
    }
    const onDay = m.dayCounts[NX.dayNum(state.date) - m.d0] || 0;
    const hasTT = m.nJ > 0;

    el.innerHTML = `
      <div class="page-head"><h1>Overview</h1><span class="sub">${esc([...new Set(m.pub.participants.filter(Boolean))].join(', '))}${m.pub.timestamps[0] ? ' · published ' + esc(m.pub.timestamps[0].replace('T', ' ').slice(0, 16)) : ''}</span></div>
      <div class="stats">
        ${hasTT ? stat('Period', esc(fmtShort(NX.dayIso(m.first))) + ' – ' + esc(fmtShort(NX.dayIso(m.last))), fmtN(m.last - m.first + 1) + ' days') : ''}
        ${hasTT ? stat('Lines', fmtN(m.lines.size), [...byMode.entries()].map(([k, v]) => v + ' ' + modeLabel(k).toLowerCase()).join(', ')) : ''}
        ${hasTT ? stat('Service journeys', fmtN(m.nJ - dead), fmtN(onDay) + ' on ' + fmtShort(state.date)) : ''}
        ${dead ? stat('Dead runs', fmtN(dead)) : ''}
        ${hasTT ? stat('Journey patterns', fmtN(m.patterns.size)) : ''}
        ${m.ssps.size ? stat('Stop points', fmtN(m.ssps.size), m.tps.size ? fmtN(m.tps.size) + ' timing points' : '') : ''}
        ${m.stopPlaces.size ? stat('Stop places', fmtN(m.stopPlaces.size), fmtN(m.quays.size) + ' quays') : ''}
        ${m.blocks.size ? stat('Blocks', fmtN(m.blocks.size)) : ''}
        ${m.issues.length ? stat('Reading issues', `<a href="#/issues">${counts.error + counts.warn + counts.info}</a>`, counts.error ? counts.error + ' affect passing times' : '') : ''}
      </div>
      <div class="grid grid-2">
        <div class="stack">
          <div class="card">
            <h2>Files</h2>
            <div class="table-wrap"><table class="data">
              <thead><tr><th>File</th><th class="num">Size</th><th class="num">XML</th><th class="num">Journeys</th><th class="num">Read in</th></tr></thead>
              <tbody>${m.docs.map((d) => `<tr><td class="wrap">${esc(d.name)}</td><td class="num">${esc(fmtBytes(d.size))}</td><td class="num">${esc(fmtBytes(d.xmlBytes || 0))}</td><td class="num">${fmtN(d.journeys || 0)}</td><td class="num">${((d.ms || 0) / 1000).toFixed(1)} s</td></tr>`).join('')}</tbody>
            </table></div>
            <p class="muted small">Loaded in ${(m.loadMs / 1000).toFixed(1)} s, of which ${(m.buildMs / 1000).toFixed(1)} s building indexes.</p>
          </div>
          <div class="card">
            <h2>Frames</h2>
            <div class="table-wrap mid"><table class="data">
              <thead><tr><th>Frame</th><th>Type</th><th>Valid</th><th>Id</th></tr></thead>
              <tbody>${m.frames.map((f) => `<tr><td>${esc(f.type)}</td><td class="mono">${esc((f.typeRef || '').split(':').pop())}</td><td class="muted">${esc(f.from)}${f.to ? ' – ' + esc(f.to) : ''}</td><td class="mono small">${esc(f.id)}</td></tr>`).join('')}</tbody>
            </table></div>
          </div>
        </div>
        <div class="stack">
          ${ops.length || auths.length ? `<div class="card">
            <h2>Organisations</h2>
            <div class="table-wrap mid"><table class="data">
              <thead><tr><th>Name</th><th>Kind</th><th class="num">Lines</th><th>Id</th></tr></thead>
              <tbody>${ops.concat(auths).map((o) => `<tr><td>${esc(o.name)}${o.legal && o.legal !== o.name ? ` <span class="muted small">${esc(o.legal)}</span>` : ''}</td><td class="muted">${esc(o.kind)}</td><td class="num">${o.kind === 'Operator' ? fmtN(linesPerOp.get(o.id) || 0) : ''}</td><td class="mono small">${xmlLink(o.id, esc(o.id), o.kind)}</td></tr>`).join('')}</tbody>
            </table></div>
          </div>` : ''}
          ${hasTT ? `<div class="card">
            <h2>Lines by mode</h2>
            ${[...byMode.keys()].map((mode) => `<h3 class="sub-h">${esc(modeLabel(mode))}</h3><div class="badges">${[...m.lines.values()].filter((l) => l.mode === mode).sort(lineSort).map((l) => lineBadge(l)).join('')}</div>`).join('')}
          </div>` : ''}
          <div class="card">
            <h2>Element counts</h2>
            <div class="table-list cols">${[...m.counts.entries()].filter(([k]) => /^[A-Z]/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 24).map(([k, v]) => `<a href="#/elements?e=${enc(k)}"><span>${esc(k)}</span><span class="n">${fmtN(v)}</span></a>`).join('')}</div>
            <p class="small"><a href="#/elements">All elements →</a></p>
          </div>
        </div>
      </div>`;
  }

  // ---------- reading issues ----------

  function issueRow(i) {
    return `<details class="issue">
      <summary><span class="tag ${i.severity}">${i.severity}</span><span>${esc(i.title)}</span>${i.count > 1 || i.examples.length ? `<span class="count">${fmtN(i.count)}</span>` : ''}</summary>
      ${i.examples.length ? `<div class="examples">${i.examples.map((x) => `<div>${linkIds(x)}</div>`).join('')}${i.count > i.examples.length ? `<div>… and ${fmtN(i.count - i.examples.length)} more</div>` : ''}</div>` : ''}
    </details>`;
  }

  // Turn NeTEx ids in a text into links to their XML.
  function linkIds(text) {
    return esc(text).replace(/\b([A-Z]{2,}:[A-Za-z0-9_-]+:[A-Za-z]+:[^\s,;→]+)/g, (id) => {
      const raw = id.replace(/&amp;/g, '&');
      return '<a href="#/xml/' + enc(elementOf(raw)) + '/' + enc(raw) + '">' + id + '</a>';
    });
  }

  function viewIssues(el) {
    const m = state.m;
    el.innerHTML = `
      <div class="page-head"><h1>Reading issues</h1><span class="sub">Problems that change what the viewer can show, such as references to elements that are not in the loaded files. The data is not validated against the NeTEx-NL profile.</span></div>
      ${m.issues.map(issueRow).join('') || '<div class="empty-note">No problems reading the files.</div>'}`;
  }

  // ---------- lines ----------

  function journeysOnByLine(m) {
    const key = state.date;
    if (m._onByLine && m._onByLine.date === key) {
      return m._onByLine.map;
    }
    const map = new Map();
    for (const i of NX.journeysOn(m, state.date)) {
      const l = m.J.lineId[i];
      map.set(l, (map.get(l) || 0) + 1);
    }
    m._onByLine = { date: key, map };
    return map;
  }

  function viewLines(el, _, q) {
    const m = state.m;
    const mode = q.get('mode') || '';
    const filter = (q.get('q') || '').toLowerCase();
    const active = journeysOnByLine(m);
    const modes = [...new Set([...m.lines.values()].map((l) => l.mode))];
    const lines = [...m.lines.values()]
      .filter((l) => !mode || l.mode === mode)
      .filter((l) => !filter || (l.pub + ' ' + l.lpn + ' ' + l.name + ' ' + l.id).toLowerCase().includes(filter))
      .sort(lineSort);

    el.innerHTML = `
      <div class="page-head"><h1>Lines</h1><span class="sub">${fmtN(lines.length)} of ${fmtN(m.lines.size)}</span></div>
      <div class="controls">
        <input class="search" id="q" placeholder="Filter by number, name or id" value="${esc(q.get('q') || '')}">
        <div class="chips">
          <button class="chip ${!mode ? 'on' : ''}" data-mode="">All</button>
          ${modes.map((t) => `<button class="chip ${mode === t ? 'on' : ''}" data-mode="${esc(t)}">${esc(modeLabel(t))}</button>`).join('')}
        </div>
      </div>
      <div class="table-wrap tall">
        <table class="data">
          <thead><tr><th>Line</th><th>Name</th><th>Mode</th><th>Operator</th><th class="num">Planning nr</th><th class="num">Patterns</th><th class="num">Journeys</th><th class="num">On ${esc(fmtShort(state.date))}</th></tr></thead>
          <tbody>
            ${lines.map((l) => {
              const today = active.get(l.id) || 0;
              const op = m.operators.get(l.op);
              return `<tr class="clickable" data-href="#/line/${enc(l.id)}">
                <td>${lineBadge(l)}</td>
                <td>${esc(l.name)}</td>
                <td class="muted">${esc(modeLabel(l.mode))}${l.sub ? ' · ' + esc(l.sub) : ''}</td>
                <td class="muted">${esc(op ? op.short || op.name : '')}</td>
                <td class="num mono">${esc(l.lpn)}</td>
                <td class="num">${(m.linePatterns.get(l.id) || []).length}</td>
                <td class="num">${fmtN((m.lineJourneys.get(l.id) || []).length)}</td>
                <td class="num ${today ? '' : 'muted'}">${today ? fmtN(today) : 'not running'}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>`;
    bindRowLinks(el);
    $$('[data-mode]', el).forEach((b) => b.addEventListener('click', () => setQuery({ mode: b.getAttribute('data-mode') })));
    bindSearch($('#q', el), (v) => setQuery({ q: v }));
  }

  // ---------- line ----------

  function patternEnds(m, p) {
    const stops = p.pts.filter((x) => x.stop);
    const a = stops[0] || p.pts[0];
    const b = stops[stops.length - 1] || p.pts[p.pts.length - 1];
    return a && b ? pointName(m, a.ref) + ' → ' + pointName(m, b.ref) : '';
  }

  function viewLine(el, args, q) {
    const m = state.m;
    const l = m.lines.get(args[0]);
    if (!l) {
      el.innerHTML = '<div class="empty-note">Line not found.</div>';
      return;
    }
    const J = m.J;
    const all = m.lineJourneys.get(l.id) || [];
    const onDate = NX.journeysOn(m, state.date, all);
    const onPat = new Map();
    for (const i of onDate) {
      onPat.set(J.pat[i], (onPat.get(J.pat[i]) || 0) + 1);
    }
    const allPat = new Map();
    for (const i of all) {
      allPat.set(J.pat[i], (allPat.get(J.pat[i]) || 0) + 1);
    }
    const showDead = q.get('dead') === '1';
    const patterns = (m.linePatterns.get(l.id) || [])
      .filter((p) => showDead || p.kind === 'service')
      .sort((a, b) => (a.dir || '').localeCompare(b.dir || '') || (allPat.get(b.id) || 0) - (allPat.get(a.id) || 0));
    let pSel = m.patterns.get(q.get('p') || '');
    if (!pSel) {
      const best = [...onPat.entries()].filter(([id]) => (m.patterns.get(id) || {}).kind === 'service').sort((a, b) => b[1] - a[1])[0];
      pSel = (best && m.patterns.get(best[0])) || patterns[0];
    }
    const op = m.operators.get(l.op);
    const auth = m.authorities.get(l.auth);
    const notices = (m.noticesFor.get(l.id) || []).map((n) => m.notices.get(n)).filter(Boolean);
    const deadCount = (m.linePatterns.get(l.id) || []).filter((p) => p.kind === 'dead').length;

    el.innerHTML = `
      <div class="crumbs"><a href="#/lines">Lines</a> /</div>
      <div class="page-head">
        ${lineBadge(l, true, false)}
        <h1>${esc(l.name)}</h1>
        <span class="sub">${esc(modeLabel(l.mode))}${l.sub ? ' · ' + esc(l.sub) : ''}${l.lpn ? ' · planning number ' + esc(l.lpn) : ''} · ${fmtN(all.length)} journeys</span>
        ${xmlLink(l.id, 'XML', l.flexible ? 'FlexibleLine' : 'Line')}
      </div>
      <div class="grid grid-side">
        <div class="stack">
          <div class="card">
            <dl class="kv">
              <dt>Id</dt><dd class="mono small">${esc(l.id)}</dd>
              ${l.desc ? `<dt>Description</dt><dd>${esc(l.desc)}</dd>` : ''}
              <dt>Operator</dt><dd>${esc(op ? op.name : l.op)}</dd>
              ${l.auth ? `<dt>Authority</dt><dd>${esc(auth ? auth.name : l.auth)}</dd>` : ''}
              ${l.service ? `<dt>Type of service</dt><dd>${esc(l.service.split(':').pop())}</dd>` : ''}
              ${l.product ? `<dt>Product</dt><dd>${esc((m.products.get(l.product) || {}).name || l.product.split(':').pop())}</dd>` : ''}
              ${l.branding ? `<dt>Branding</dt><dd>${esc((m.brandings.get(l.branding) || {}).name || l.branding.split(':').pop())}</dd>` : ''}
              ${l.vetag ? `<dt>VETAG line</dt><dd>${esc(l.vetag)}</dd>` : ''}
              ${l.monitored ? `<dt>Monitored</dt><dd>${esc(l.monitored)}</dd>` : ''}
              ${l.wheelchair ? `<dt>Wheelchair</dt><dd>${esc(l.wheelchair)}</dd>` : ''}
              ${notices.length ? `<dt>Notices</dt><dd>${notices.map((n) => esc(n.text)).join('<br>')}</dd>` : ''}
            </dl>
          </div>
          <div class="card">
            <div class="card-head"><h2>Journey patterns</h2><span class="spacer"></span>
              ${deadCount ? `<label class="small muted"><input type="checkbox" id="dead" ${showDead ? 'checked' : ''}> dead runs (${deadCount})</label>` : ''}</div>
            <div class="table-wrap mid"><table class="data">
              <thead><tr><th>Dir</th><th>Pattern</th><th>Destination</th><th>From → to</th><th class="num">Points</th><th class="num">Journeys</th><th class="num">On date</th></tr></thead>
              <tbody>${patterns.map((p) => `<tr class="clickable ${p === pSel ? 'sel' : ''}" data-p="${esc(p.id)}">
                <td class="muted">${esc(p.dir)}</td>
                <td class="mono small">${esc(p.name || shortId(p.id))}${p.kind === 'dead' ? ' <span class="tag">dead run</span>' : ''}</td>
                <td>${esc(destText(m, p.dest))}</td>
                <td class="wrap small">${esc(patternEnds(m, p))}</td>
                <td class="num">${p.pts.length}</td>
                <td class="num">${fmtN(allPat.get(p.id) || 0)}</td>
                <td class="num ${onPat.get(p.id) ? '' : 'muted'}">${fmtN(onPat.get(p.id) || 0)}</td>
              </tr>`).join('')}</tbody>
            </table></div>
          </div>
        </div>
        <div class="card"><div id="line-map" class="map"></div></div>
      </div>
      <div class="card" id="tt-card" style="margin-top:16px"></div>
      <div class="card" id="pstops" style="margin-top:16px"></div>`;

    $$('tr[data-p]', el).forEach((tr) => tr.addEventListener('click', () => setQuery({ p: tr.getAttribute('data-p') })));
    const dead = $('#dead', el);
    if (dead) {
      dead.addEventListener('change', () => setQuery({ dead: dead.checked ? '1' : '' }));
    }

    // Map: all service patterns, selected one on top.
    const map = makeMap($('#line-map', el));
    const bounds = [];
    for (const p of patterns) {
      if (p === pSel) {
        continue;
      }
      const sh = NX.patternShape(m, p);
      if (sh.length > 1) {
        L.polyline(sh, { color: lineColor(l), weight: 3, opacity: 0.35 }).addTo(map);
        bounds.push(...sh);
      }
    }
    if (pSel) {
      const sh = NX.patternShape(m, pSel);
      if (sh.length > 1) {
        L.polyline(sh, { color: lineColor(l), weight: 5, opacity: 0.95 }).addTo(map);
        bounds.push(...sh);
      }
      for (const pt of pSel.pts) {
        const s = NX.point(m, pt.ref);
        if (s && isFinite(s.lat)) {
          L.circleMarker([s.lat, s.lon], { radius: pt.stop ? 5 : 3, color: lineColor(l), weight: 2, fillColor: pt.stop ? '#fff' : lineColor(l), fillOpacity: 1 })
            .bindPopup(`<a href="#/stop/${enc(pt.ref)}"><strong>${esc(s.name)}</strong></a> <span class="muted mono">${esc(s.code)}</span>${pt.stop ? '' : '<div class="muted">timing point</div>'}`)
            .addTo(map);
          bounds.push([s.lat, s.lon]);
        }
      }
    }
    if (bounds.length) {
      map.fitBounds(bounds, { padding: [20, 20], animate: false });
    }

    renderTimetable($('#tt-card', el), m, l, pSel, onDate, q);
    renderPatternStops($('#pstops', el), m, pSel);
  }

  function renderPatternStops(card, m, p) {
    if (!p) {
      card.hidden = true;
      return;
    }
    const dest = destText(m, p.dest);
    card.innerHTML = `
      <div class="card-head"><h2>Points of pattern <code>${esc(p.name || shortId(p.id))}</code></h2><span class="muted">${esc(p.dir)}${dest ? ' · to ' + esc(dest) : ''}</span><span class="spacer"></span>${p.fromCalls ? '<span class="muted small">made from the journeys\' calls</span>' : xmlLink(p.id, 'XML', p.kind === 'dead' ? 'DeadRunJourneyPattern' : 'ServiceJourneyPattern')}</div>
      <div class="table-wrap mid"><table class="data">
        <thead><tr><th class="num">#</th><th>Point</th><th>Code</th><th>Kind</th><th>Boarding</th><th>Wait point</th><th>Onward timing link</th><th class="num">Distance</th><th>Quay</th></tr></thead>
        <tbody>${p.pts.map((pt, k) => {
          const s = NX.point(m, pt.ref);
          const link = m.tlinks.get(pt.link);
          const psa = m.psa.get(pt.ref);
          return `<tr>
            <td class="num">${k + 1}</td>
            <td>${pointLink(m, pt.ref)}</td>
            <td class="mono">${esc(s ? s.code : '')}</td>
            <td class="muted">${pt.stop ? 'stop' : 'timing point'}</td>
            <td class="muted">${pt.stop ? (pt.b ? 'in' : '') + (pt.b && pt.a ? ' · ' : '') + (pt.a ? 'out' : '') : ''}</td>
            <td>${pt.wait ? 'yes' : ''}</td>
            <td class="mono small">${pt.link ? xmlLink(pt.link, esc(shortId(pt.link)), 'TimingLink') : ''}</td>
            <td class="num">${link && link.dist ? fmtN(link.dist) + ' m' : ''}</td>
            <td class="mono small">${psa && psa.quay ? (m.quays.has(psa.quay) ? `<a href="#/stopplace/${enc(m.quays.get(psa.quay).stopPlace)}">${esc(shortId(psa.quay))}</a>` : esc(shortId(psa.quay))) : ''}</td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>`;
  }

  function renderTimetable(card, m, l, p, onDate, q) {
    if (!p) {
      card.innerHTML = '<h2>Timetable</h2><div class="empty-note">This line has no journey patterns.</div>';
      return;
    }
    const J = m.J;
    const showTiming = q.get('tp') === '1';
    const journeys = onDate.filter((i) => J.pat[i] === p.id).sort((a, b) => J.dep[a] - J.dep[b]);
    const other = onDate.length - journeys.length;
    const rows = p.pts.map((pt, k) => ({ pt, k })).filter((r) => showTiming || r.pt.stop);
    const MAX = 250;
    const cols = journeys.slice(0, MAX);
    const passes = cols.map((i) => NX.passes(m, i));
    const hasTiming = p.pts.some((x) => !x.stop);
    const head = `<div class="card-head">
        <h2>Timetable</h2>
        <span class="muted">pattern <code>${esc(p.name || shortId(p.id))}</code> · ${esc(fmtDate(state.date))} · ${fmtN(journeys.length)} journeys</span>
        <span class="spacer"></span>
        ${other ? `<span class="muted small">${fmtN(other)} more journeys on this date use other patterns</span>` : ''}
        ${hasTiming ? `<label class="small muted"><input type="checkbox" id="tp" ${showTiming ? 'checked' : ''}> timing points</label>` : ''}
      </div>`;
    if (!journeys.length) {
      card.innerHTML = head + '<div class="empty-note">No journeys for this pattern on this date. Pick another date or pattern.</div>';
    } else {
      card.innerHTML = head + `
        <div class="table-wrap tall"><table class="data tt">
          <thead><tr><th class="stopcol">Point</th>${cols.map((i) => `<th class="jcol"><a href="#/journey/${enc(J.id[i])}" title="${esc(J.id[i])}">${esc(J.jn[i] || shortId(J.id[i]))}</a></th>`).join('')}</tr></thead>
          <tbody>${rows.map((r) => `<tr class="${r.pt.stop ? '' : 'timingrow'}">
            <td class="stopcol">${pointLink(m, r.pt.ref)}</td>
            ${passes.map((ps) => {
              const x = ps[r.k];
              const t = x ? (x.dep !== null ? x.dep : x.arr) : null;
              if (t === null || t === undefined) {
                return '<td class="empty">·</td>';
              }
              const tip = x.arr !== null && x.dep !== null && x.arr !== x.dep ? `arr ${T(x.arr)} · dep ${T(x.dep)}` : '';
              return `<td class="${r.pt.stop ? '' : 'muted'}" ${tip ? `data-tip="${tip}"` : ''}>${T(t)}${tip ? '<sup>w</sup>' : ''}</td>`;
            }).join('')}
          </tr>`).join('')}</tbody>
        </table></div>
        ${journeys.length > MAX ? `<p class="muted small">Showing the first ${MAX} of ${fmtN(journeys.length)} journeys.</p>` : ''}
        <p class="muted small">Times are departures; <sup>w</sup> marks a wait time (hover for arrival and departure).</p>`;
    }
    const tp = $('#tp', card);
    if (tp) {
      tp.addEventListener('change', () => setQuery({ tp: tp.checked ? '1' : '' }));
    }
  }

  // ---------- journey ----------

  function viewJourney(el, args) {
    const m = state.m;
    const J = m.J;
    const i = m.jIndex.get(args[0]);
    if (i === undefined) {
      el.innerHTML = '<div class="empty-note">Journey not found.</div>';
      return;
    }
    const l = m.lines.get(J.lineId[i]);
    const p = m.patterns.get(J.pat[i]);
    const passes = NX.passes(m, i);
    const cal = m.cals[J.cal[i]];
    const days = NX.journeyDays(m, i);
    const runs = NX.runsOn(m, i, state.date);
    const blk = m.blocks.get(m.jBlock.get(J.id[i]));
    const vt = m.vehicleTypes.get(J.vt[i] || (blk && blk.vt));
    const tdt = m.tdts.get(J.tdt[i]);
    const tmpl = J.pt[i] ? null : NX.template(m, J.pat[i], J.tdt[i]);
    const dest = destText(m, p && p.dest);
    const end = NX.journeyEnd(m, i);
    const elName = J.kind[i] ? 'DeadRun' : 'ServiceJourney';
    const notices = (m.noticesFor.get(J.id[i]) || []).map((n) => m.notices.get(n)).filter(Boolean);
    let prevT = null;

    el.innerHTML = `
      <div class="crumbs"><a href="#/lines">Lines</a> / ${l ? `<a href="#/line/${enc(l.id)}?p=${enc(J.pat[i])}">${esc(l.pub || l.name)}</a> /` : ''}</div>
      <div class="page-head">
        ${lineBadge(l, true)}
        <h1>${J.kind[i] ? 'Dead run' : 'Journey'} ${esc(J.jn[i] || shortId(J.id[i]))}</h1>
        <span class="sub">${dest ? 'to ' + esc(dest) + ' · ' : ''}${T(J.dep[i])}${end >= 0 ? ' – ' + T(end) : ''}</span>
        ${runs ? `<span class="tag ok">runs on ${esc(fmtShort(state.date))}</span>` : `<span class="tag">not on ${esc(fmtShort(state.date))}</span>`}
        ${xmlLink(J.id[i], 'XML', elName)}
      </div>
      <div class="grid grid-side">
        <div class="stack">
          <div class="card">
            <dl class="kv">
              <dt>Id</dt><dd class="mono small">${esc(J.id[i])}</dd>
              ${J.name[i] ? `<dt>Name</dt><dd>${esc(J.name[i])}</dd>` : ''}
              ${J.kind[i] ? `<dt>Dead run type</dt><dd>${esc(J.kind[i])}</dd>` : ''}
              <dt>Departure</dt><dd>${T(J.dep[i])}${J.dep[i] >= 86400 ? ' <span class="muted">(next day)</span>' : ''}</dd>
              <dt>Pattern</dt><dd class="mono small">${p ? `<a href="#/line/${enc(J.lineId[i])}?p=${enc(p.id)}${p.kind === 'dead' ? '&dead=1' : ''}">${esc(p.name || shortId(p.id))}</a> ${esc(p.dir)}` : esc(J.pat[i])}</dd>
              <dt>Passing times</dt><dd>${J.pt[i] ? (p && p.fromCalls ? 'from calls' : 'from passingTimes') : `TimeDemandType ${xmlLink(J.tdt[i], esc(shortId(J.tdt[i])), 'TimeDemandType')}${tdt ? ` · ${tdt.run.size} run times, ${tdt.wait.size} wait times` : ' <span class="tag error">missing</span>'}`}${tmpl && tmpl.missing.length ? ` <span class="tag error">${tmpl.missing.length} run times missing</span>` : ''}</dd>
              <dt>Validity</dt><dd>${cal.acs.map((a) => xmlLink(a, esc(shortId(a)), 'AvailabilityCondition')).join(', ') || '<span class="muted">none</span>'}</dd>
              ${cal.ops ? `<dt>Dated journeys</dt><dd>${fmtN(cal.ops.length)} DatedServiceJourneys on OperatingDays</dd>` : ''}
              ${cal.dts.length ? `<dt>Day types</dt><dd>${cal.dts.map((d) => { const dt = m.dayTypes.get(d); return xmlLink(d, esc(dt ? dt.name || dt.short || shortId(d) : shortId(d)), 'DayType') + (dt && dt.props ? ` <span class="muted small">${esc(dt.props)}</span>` : ''); }).join('<br>')}</dd>` : ''}
              <dt>Operating days</dt><dd>${fmtN(days.length)}${days.length ? ' · ' + esc(fmtShort(days[0])) + ' – ' + esc(fmtShort(days[days.length - 1])) : ''}</dd>
              ${blk ? `<dt>Block</dt><dd>${xmlLink(blk.id, esc(blk.code), 'Block')} · ${T(blk.start)}–${T(blk.end)} · ${blk.journeys.length} journeys</dd>` : ''}
              ${vt ? `<dt>Vehicle type</dt><dd>${esc(vt.name)}${vt.seats ? ' · ' + esc(vt.seats) + ' seats' : ''}</dd>` : ''}
              ${notices.length ? `<dt>Notices</dt><dd>${notices.map((n) => esc(n.text)).join('<br>')}</dd>` : ''}
            </dl>
          </div>
          ${blk ? blockCard(m, blk, i) : ''}
          <div class="card"><h2>Operating days</h2>${miniCalendar(days)}</div>
        </div>
        <div class="stack">
          <div class="card">
            <h2>Passing times</h2>
            <div class="table-wrap tall"><table class="data">
              <thead><tr><th class="num">#</th><th>Point</th><th>Code</th><th class="num">Arrival</th><th class="num">Departure</th><th class="num">Run</th><th class="num">Wait</th></tr></thead>
              <tbody>${passes.map((x) => {
                const s = NX.point(m, x.pt.ref);
                const t = x.arr !== null ? x.arr : x.dep;
                const run = prevT !== null && t !== null ? t - prevT : null;
                if (x.dep !== null || x.arr !== null) {
                  prevT = x.dep !== null ? x.dep : x.arr;
                }
                const wait = x.arr !== null && x.dep !== null ? x.dep - x.arr : 0;
                return `<tr class="${x.pt.stop ? '' : 'muted-row'}">
                  <td class="num">${x.k + 1}</td>
                  <td>${pointLink(m, x.pt.ref)}${x.pt.stop ? '' : ' <span class="muted small">timing point</span>'}${x.pt.stop && !x.pt.b ? ' <span class="tag">alight only</span>' : ''}${x.pt.stop && !x.pt.a ? ' <span class="tag">board only</span>' : ''}</td>
                  <td class="mono">${esc(s ? s.code : '')}</td>
                  <td class="num mono">${T(x.arr)}</td>
                  <td class="num mono">${T(x.dep)}</td>
                  <td class="num muted">${run !== null ? NX.fmtDur(run) : ''}</td>
                  <td class="num muted">${wait ? NX.fmtDur(wait) : ''}</td>
                </tr>`;
              }).join('')}</tbody>
            </table></div>
          </div>
          <div class="card"><div id="j-map" class="map"></div></div>
        </div>
      </div>`;

    if (p) {
      const map = makeMap($('#j-map', el));
      const sh = NX.patternShape(m, p);
      const b = [];
      if (sh.length > 1) {
        L.polyline(sh, { color: lineColor(l), weight: 4 }).addTo(map);
        b.push(...sh);
      }
      for (const x of passes) {
        const s = NX.point(m, x.pt.ref);
        if (s && isFinite(s.lat) && x.pt.stop) {
          L.circleMarker([s.lat, s.lon], { radius: 5, color: lineColor(l), weight: 2, fillColor: '#fff', fillOpacity: 1 })
            .bindPopup(`<a href="#/stop/${enc(x.pt.ref)}"><strong>${esc(s.name)}</strong></a><div class="mono">${T(x.arr)} ${T(x.dep)}</div>`)
            .addTo(map);
          b.push([s.lat, s.lon]);
        }
      }
      if (b.length) {
        map.fitBounds(b, { padding: [20, 20], animate: false });
      }
    }
  }

  function blockCard(m, blk, cur) {
    const J = m.J;
    return `<div class="card">
      <h2>Block ${esc(blk.code)}</h2>
      <div class="table-wrap mid"><table class="data">
        <thead><tr><th>Journey</th><th>Line</th><th class="num">Departure</th><th class="num">Arrival</th></tr></thead>
        <tbody>${blk.journeys.map((r) => {
          const i = m.jIndex.get(r);
          if (i === undefined) {
            return `<tr><td class="mono small muted" colspan="4">${esc(r)} (not found)</td></tr>`;
          }
          const l = m.lines.get(J.lineId[i]);
          return `<tr class="clickable ${i === cur ? 'sel' : ''}" data-href="#/journey/${enc(r)}">
            <td>${J.kind[i] ? '<span class="tag">' + esc(J.kind[i]) + '</span>' : esc(J.jn[i])}</td>
            <td>${l ? lineBadge(l) : ''}</td>
            <td class="num mono">${T(J.dep[i])}</td>
            <td class="num mono">${T(NX.journeyEnd(m, i))}</td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>
    </div>`;
  }

  // ---------- calendar ----------

  function monthsBetween(d0, d1) {
    const out = [];
    const a = new Date(d0 * 86400000);
    let y = a.getUTCFullYear();
    let mo = a.getUTCMonth();
    const b = new Date(d1 * 86400000);
    while (y < b.getUTCFullYear() || (y === b.getUTCFullYear() && mo <= b.getUTCMonth())) {
      out.push([y, mo]);
      mo++;
      if (mo > 11) {
        mo = 0;
        y++;
      }
    }
    return out;
  }

  function monthGrid(y, mo, cell) {
    const first = Math.round(Date.UTC(y, mo, 1) / 86400000);
    const daysIn = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
    const lead = NX.dayDow(first) - 1;
    const name = new Date(Date.UTC(y, mo, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    let html = `<div class="month"><h3>${esc(name)}</h3><div class="month-grid">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => `<div class="dow">${d}</div>`).join('')}`;
    for (let k = 0; k < lead; k++) {
      html += '<div></div>';
    }
    for (let k = 0; k < daysIn; k++) {
      html += cell(first + k, k + 1);
    }
    return html + '</div></div>';
  }

  function miniCalendar(days) {
    if (!days.length) {
      return '<div class="empty-note">Runs on no day.</div>';
    }
    const set = new Set(days);
    const d0 = NX.dayNum(days[0]);
    const d1 = NX.dayNum(days[days.length - 1]);
    const months = monthsBetween(d0, d1);
    if (months.length > 14) {
      return `<p class="muted">${fmtN(days.length)} days between ${esc(fmtShort(days[0]))} and ${esc(fmtShort(days[days.length - 1]))}.</p>`;
    }
    return '<div class="months">' + months.map(([y, mo]) => monthGrid(y, mo, (d, n) => {
      const iso = NX.dayIso(d);
      return `<div class="day ${set.has(iso) ? 'h4' : 'none'} ${iso === state.date ? 'sel' : ''}" ${set.has(iso) ? `data-date="${iso}"` : ''} title="${iso}">${n}</div>`;
    })).join('') + '</div>';
  }

  document.addEventListener('click', (e) => {
    const d = e.target.closest('[data-date]');
    if (d && state.m) {
      state.date = d.getAttribute('data-date');
      $('#date').value = state.date;
      render();
    }
  });

  function viewCalendar(el) {
    const m = state.m;
    const counts = m.dayCounts;
    let max = 0;
    for (let d = m.first; d <= m.last; d++) {
      max = Math.max(max, counts[d - m.d0]);
    }
    const level = (v) => (!v ? 0 : v > max * 0.75 ? 4 : v > max * 0.5 ? 3 : v > max * 0.25 ? 2 : 1);
    const months = monthsBetween(m.first, m.last);
    const acs = [...m.acs.values()].sort((a, b) => (a.from || '').localeCompare(b.from || ''));
    const used = new Map();
    for (const cal of m.cals) {
      for (const a of cal.acs) {
        used.set(a, (used.get(a) || 0) + cal.n);
      }
    }
    el.innerHTML = `
      <div class="page-head"><h1>Calendar</h1><span class="sub">Service journeys per day, from the AvailabilityConditions (or DayTypes). Click a day to select it.</span></div>
      <div class="card">
        <div class="legend">fewer <span class="day h1"></span><span class="day h2"></span><span class="day h3"></span><span class="day h4"></span> more · max ${fmtN(max)} journeys per day</div>
        <div class="months" style="margin-top:12px">${months.map(([y, mo]) => monthGrid(y, mo, (d, n) => {
          const v = d >= m.d0 && d <= m.d1 ? counts[d - m.d0] : 0;
          const iso = NX.dayIso(d);
          return `<div class="day h${level(v)} ${v ? '' : 'none'} ${iso === state.date ? 'sel' : ''}" ${v ? `data-date="${iso}"` : ''} title="${esc(fmtDate(iso))}: ${fmtN(v)} journeys">${n}</div>`;
        })).join('')}</div>
      </div>
      <div class="grid grid-2" style="margin-top:16px">
        <div class="card">
          <h2>Availability conditions <span class="muted small">${fmtN(acs.length)}</span></h2>
          <div class="table-wrap mid"><table class="data">
            <thead><tr><th>Id</th><th>From</th><th>To</th><th class="num">Days</th><th class="num">Journeys</th></tr></thead>
            <tbody>${acs.slice(0, 2000).map((a) => `<tr><td class="mono small">${xmlLink(a.id, esc(shortId(a.id)), 'AvailabilityCondition')}${a.avail ? '' : ' <span class="tag">not available</span>'}</td><td>${esc(a.from)}</td><td>${esc(a.to)}</td><td class="num">${(a.bits.match(/1/g) || []).length}</td><td class="num">${fmtN(used.get(a.id) || 0)}</td></tr>`).join('')}</tbody>
          </table></div>
        </div>
        <div class="card">
          <h2>Day types <span class="muted small">${fmtN(m.dayTypes.size)}</span></h2>
          <div class="table-wrap mid"><table class="data">
            <thead><tr><th>Day type</th><th>Properties</th><th class="num">Assigned days</th></tr></thead>
            <tbody>${[...m.dayTypes.values()].slice(0, 2000).map((d) => `<tr><td>${xmlLink(d.id, esc(d.name || d.short || shortId(d.id)), 'DayType')} <span class="muted mono small">${esc(shortId(d.id))}</span></td><td class="muted small">${esc(d.props)}</td><td class="num">${fmtN((m.dtAssigned.get(d.id) || []).length)}</td></tr>`).join('')}</tbody>
          </table></div>
        </div>
      </div>`;
  }

  // ---------- stops ----------

  function viewStops(el, _, q) {
    const m = state.m;
    const kind = q.get('kind') || (m.ssps.size ? 'ssp' : 'sp');
    const filter = (q.get('q') || '').toLowerCase();
    const page = +q.get('page') || 0;
    const size = 200;
    let rows = [];
    let head = '';
    if (kind === 'sp') {
      rows = [...m.stopPlaces.values()].filter((s) => !filter || (s.name + ' ' + s.code + ' ' + s.id).toLowerCase().includes(filter)).sort((a, b) => a.name.localeCompare(b.name));
      head = '<tr><th>Stop place</th><th>Code</th><th>Mode</th><th class="num">Quays</th><th>Id</th></tr>';
    } else {
      const src = kind === 'tp' ? m.tps : m.ssps;
      rows = [...src.values()].filter((s) => !filter || (s.name + ' ' + s.code + ' ' + s.id).toLowerCase().includes(filter)).sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
      head = '<tr><th>Name</th><th>Code</th><th>Stop area</th><th>Quay</th><th>Id</th></tr>';
    }
    const slice = rows.slice(page * size, (page + 1) * size);
    el.innerHTML = `
      <div class="page-head"><h1>Stops</h1><span class="sub">${fmtN(rows.length)} shown</span></div>
      <div class="controls">
        <input class="search" id="q" placeholder="Filter by name, code or id" value="${esc(q.get('q') || '')}">
        <div class="chips">
          ${m.ssps.size ? `<button class="chip ${kind === 'ssp' ? 'on' : ''}" data-kind="ssp">Scheduled stop points ${fmtN(m.ssps.size)}</button>` : ''}
          ${m.tps.size ? `<button class="chip ${kind === 'tp' ? 'on' : ''}" data-kind="tp">Timing points ${fmtN(m.tps.size)}</button>` : ''}
          ${m.stopPlaces.size ? `<button class="chip ${kind === 'sp' ? 'on' : ''}" data-kind="sp">Stop places ${fmtN(m.stopPlaces.size)}</button>` : ''}
        </div>
      </div>
      <div class="table-wrap tall"><table class="data">
        <thead>${head}</thead>
        <tbody>${slice.map((s) => {
          if (kind === 'sp') {
            return `<tr class="clickable" data-href="#/stopplace/${enc(s.id)}"><td>${esc(s.name)}</td><td class="mono">${esc(s.code)}</td><td class="muted">${esc(s.mode)}</td><td class="num">${s.quays.length}</td><td class="mono small muted">${esc(s.id)}</td></tr>`;
          }
          const area = m.areas.get(s.area);
          const psa = m.psa.get(s.id);
          return `<tr class="clickable" data-href="#/stop/${enc(s.id)}"><td>${esc(s.name)}</td><td class="mono">${esc(s.code)}</td><td class="muted">${esc(area ? area.name : '')}</td><td class="mono small">${esc(psa ? shortId(psa.quay) : '')}</td><td class="mono small muted">${esc(s.id)}</td></tr>`;
        }).join('')}</tbody>
      </table></div>
      ${rows.length > size ? pager(rows.length, page, size) : ''}`;
    bindRowLinks(el);
    bindPager(el);
    $$('[data-kind]', el).forEach((b) => b.addEventListener('click', () => setQuery({ kind: b.getAttribute('data-kind'), page: '' })));
    bindSearch($('#q', el), (v) => setQuery({ q: v, page: '' }));
  }

  function departuresAt(m, ref) {
    const idx = NX.stopIndex(m).get(ref) || [];
    const J = m.J;
    const out = [];
    const k0 = NX.dayNum(state.date) - m.d0;
    for (const { pat, k } of idx) {
      const p = m.patterns.get(pat);
      for (const i of m.patJourneys.get(pat) || []) {
        if (J.kind[i] || m.cals[J.cal[i]].bm[k0] !== 1) {
          continue;
        }
        const x = NX.passes(m, i)[k];
        if (!x) {
          continue;
        }
        out.push({ i, p, k, arr: x.arr, dep: x.dep, last: k === p.pts.length - 1 });
      }
    }
    out.sort((a, b) => (a.dep !== null ? a.dep : a.arr) - (b.dep !== null ? b.dep : b.arr));
    return out;
  }

  function viewStop(el, args) {
    const m = state.m;
    const s = NX.point(m, args[0]);
    if (!s) {
      el.innerHTML = '<div class="empty-note">Stop not found.</div>';
      return;
    }
    const area = m.areas.get(s.area);
    const psa = m.psa.get(s.id);
    const quay = psa && m.quays.get(psa.quay);
    const sp = quay && m.stopPlaces.get(quay.stopPlace);
    const deps = departuresAt(m, s.id);
    const J = m.J;
    const lines = new Map();
    for (const { pat } of NX.stopIndex(m).get(s.id) || []) {
      const l = m.lines.get(m.patLine.get(pat));
      if (l) {
        lines.set(l.id, l);
      }
    }
    const zones = s.zones || [];
    el.innerHTML = `
      <div class="crumbs"><a href="#/stops${s.kind === 'T' ? '?kind=tp' : ''}">Stops</a> /</div>
      <div class="page-head"><h1>${esc(s.name)}</h1><span class="sub mono">${esc(s.code)}</span>${s.kind === 'T' ? '<span class="tag">timing point</span>' : ''} ${xmlLink(s.id, 'XML', s.kind === 'T' ? 'TimingPoint' : 'ScheduledStopPoint')}</div>
      <div class="grid grid-side">
        <div class="stack">
          <div class="card">
            <dl class="kv">
              <dt>Id</dt><dd class="mono small">${esc(s.id)}</dd>
              ${area ? `<dt>Stop area</dt><dd>${esc(area.name)} <span class="muted mono">${esc(area.code)}</span>${area.town ? ' · ' + esc(area.town) : ''}</dd>` : ''}
              ${psa ? `<dt>Quay</dt><dd class="mono small">${quay ? `<a href="#/stopplace/${enc(quay.stopPlace)}">${esc(psa.quay)}</a>` : esc(psa.quay) + (m.quays.size ? ' <span class="muted">(not in the loaded stop places files)</span>' : ' <span class="muted">(no stop places loaded: add the national stop places export, such as the CHB (EPIAP) export <code>NeTEx_DOVA_epiap_*.xml.gz</code> in the Netherlands)</span>')}</dd>` : ''}
              ${sp ? `<dt>Stop place</dt><dd><a href="#/stopplace/${enc(sp.id)}">${esc(sp.name)}</a> <span class="muted">${esc(quay.type)}</span></dd>` : ''}
              ${zones.length ? `<dt>Tariff zones</dt><dd class="mono small">${zones.map((z) => esc(shortId(z))).join(', ')}</dd>` : ''}
              <dt>Coordinates</dt><dd class="mono small">${isFinite(s.lat) ? s.lat.toFixed(6) + ', ' + s.lon.toFixed(6) : '<span class="tag warn">none</span>'}</dd>
              ${s.kind === 'S' ? `<dt>Boarding</dt><dd>${s.b ? 'in' : ''}${s.b && s.a ? ' · ' : ''}${s.a ? 'out' : ''}</dd>` : ''}
              <dt>Lines</dt><dd><div class="badges">${[...lines.values()].sort(lineSort).map((l) => lineBadge(l)).join('')}</div></dd>
            </dl>
          </div>
          <div class="card"><div id="s-map" class="map"></div></div>
        </div>
        <div class="card">
          <h2>Passing on ${esc(fmtDate(state.date))} <span class="muted small">${fmtN(deps.length)}</span></h2>
          <div class="table-wrap tall"><table class="data">
            <thead><tr><th class="num">Time</th><th>Line</th><th>Destination</th><th>Journey</th></tr></thead>
            <tbody>${deps.slice(0, 1500).map((d) => {
              const l = m.lines.get(J.lineId[d.i]);
              const t = d.dep !== null ? d.dep : d.arr;
              return `<tr class="clickable" data-href="#/journey/${enc(J.id[d.i])}">
                <td class="num mono">${T(t)}${d.last ? ' <span class="muted small">arr</span>' : ''}</td>
                <td>${lineBadge(l)}</td>
                <td>${esc(passDest(m, d.p, d.k))}</td>
                <td class="mono small">${esc(J.jn[d.i])}</td>
              </tr>`;
            }).join('') || '<tr><td colspan="4" class="muted">No journeys on this date.</td></tr>'}</tbody>
          </table></div>
        </div>
      </div>`;
    bindRowLinks(el);
    if (isFinite(s.lat)) {
      const map = makeMap($('#s-map', el));
      map.setView([s.lat, s.lon], 16);
      L.circleMarker([s.lat, s.lon], { radius: 8, color: '#1b5fd0', weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(map);
      if (quay && isFinite(quay.lat)) {
        L.circleMarker([quay.lat, quay.lon], { radius: 5, color: '#0f7b6c', weight: 2, fillOpacity: 0.6 }).bindPopup('Quay ' + esc(quay.id)).addTo(map);
      }
      if (area) {
        for (const o of m.ssps.values()) {
          if (o.area === s.area && o.id !== s.id && isFinite(o.lat)) {
            L.circleMarker([o.lat, o.lon], { radius: 5, color: '#888', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindPopup(`<a href="#/stop/${enc(o.id)}">${esc(o.name)}</a> <span class="mono">${esc(o.code)}</span>`).addTo(map);
          }
        }
      }
    } else {
      $('#s-map', el).outerHTML = '<div class="empty-note">No coordinates.</div>';
    }
  }

  function viewStopPlace(el, args) {
    const m = state.m;
    const sp = m.stopPlaces.get(args[0]);
    if (!sp) {
      el.innerHTML = '<div class="empty-note">Stop place not found.</div>';
      return;
    }
    // Scheduled stop points assigned to the quays of this stop place.
    const byQuay = new Map();
    for (const [ssp, a] of m.psa) {
      if (a.quay && sp.quays.includes(a.quay)) {
        if (!byQuay.has(a.quay)) {
          byQuay.set(a.quay, []);
        }
        byQuay.get(a.quay).push(ssp);
      }
    }
    // Journeys passing any of those stop points on the selected date.
    const J = m.J;
    const deps = [];
    if (m.nJ) {
      for (const [qid, list] of byQuay) {
        for (const ssp of list) {
          for (const d of departuresAt(m, ssp)) {
            d.quay = qid;
            deps.push(d);
          }
        }
      }
      deps.sort((a, b) => (a.dep !== null ? a.dep : a.arr) - (b.dep !== null ? b.dep : b.arr));
    }
    const quayLabel = (qid) => {
      const qu = m.quays.get(qid) || {};
      return qu.pub || qu.code || shortId(qid);
    };
    el.innerHTML = `
      <div class="crumbs"><a href="#/stops?kind=sp">Stops</a> /</div>
      <div class="page-head"><h1>${esc(sp.name)}</h1><span class="sub mono">${esc(sp.code)}</span><span class="tag">${esc(sp.mode)}</span> ${xmlLink(sp.id, 'XML', 'StopPlace')}</div>
      <div class="grid grid-side">
        <div class="stack">
          <div class="card">
            <h2>Quays</h2>
            <div class="table-wrap mid"><table class="data">
              <thead><tr><th>Quay</th><th>Code</th><th>Type</th><th>Stop points</th></tr></thead>
              <tbody>${sp.quays.map((qid) => {
                const qu = m.quays.get(qid) || {};
                const list = byQuay.get(qid) || [];
                // Some exports (enRoute) have one stop point per quay and pattern; list only a few.
                const pts = list.length > 4 ? `<span class="muted">${fmtN(list.length)} stop points</span>` : list.map((x) => pointLink(m, x)).join(', ');
                return `<tr><td class="mono small">${xmlLink(qid, esc(shortId(qid)), 'Quay')}${qu.pub ? ' ' + esc(qu.pub) : ''}</td><td class="mono">${esc(qu.code)}</td><td class="muted">${esc(qu.type)}</td><td class="wrap">${pts}</td></tr>`;
              }).join('')}</tbody>
            </table></div>
          </div>
          <div class="card"><div id="sp-map" class="map"></div></div>
        </div>
        ${m.nJ ? `<div class="card">
          <h2>Passing on ${esc(fmtDate(state.date))} <span class="muted small">${fmtN(deps.length)}</span></h2>
          <div class="table-wrap tall"><table class="data">
            <thead><tr><th class="num">Time</th><th>Line</th><th>Destination</th><th>Quay</th><th>Journey</th></tr></thead>
            <tbody>${deps.slice(0, 1500).map((d) => {
              const l = m.lines.get(J.lineId[d.i]);
              const t = d.dep !== null ? d.dep : d.arr;
              return `<tr class="clickable" data-href="#/journey/${enc(J.id[d.i])}">
                <td class="num mono">${T(t)}${d.last ? ' <span class="muted small">arr</span>' : ''}</td>
                <td>${lineBadge(l)}</td>
                <td>${esc(passDest(m, d.p, d.k))}</td>
                <td class="mono small">${esc(quayLabel(d.quay))}</td>
                <td class="mono small">${esc(J.jn[d.i])}</td>
              </tr>`;
            }).join('') || '<tr><td colspan="5" class="muted">No journeys on this date.</td></tr>'}</tbody>
          </table></div>
        </div>` : ''}
      </div>`;
    bindRowLinks(el);
    const map = makeMap($('#sp-map', el));
    const b = [];
    for (const qid of sp.quays) {
      const qu = m.quays.get(qid);
      if (qu && isFinite(qu.lat)) {
        L.circleMarker([qu.lat, qu.lon], { radius: 6, color: '#0f7b6c', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindPopup(esc(qid) + '<div>' + esc(qu.type) + '</div>').addTo(map);
        b.push([qu.lat, qu.lon]);
      }
    }
    if (isFinite(sp.lat)) {
      b.push([sp.lat, sp.lon]);
    }
    if (b.length) {
      map.fitBounds(b, { padding: [40, 40], maxZoom: 18, animate: false });
    }
  }

  // ---------- network map ----------

  function viewMap(el, _, q) {
    const m = state.m;
    const shapes = q.get('shapes') === '1';
    const what = q.get('show') || (m.ssps.size ? 'ssp' : 'sp');
    el.innerHTML = `
      <div class="controls">
        <div class="chips">
          ${m.ssps.size ? `<button class="chip ${what === 'ssp' ? 'on' : ''}" data-show="ssp">Stop points</button>` : ''}
          ${m.stopPlaces.size ? `<button class="chip ${what === 'sp' ? 'on' : ''}" data-show="sp">Stop places</button>` : ''}
        </div>
        ${m.rlinks.size || m.patterns.size ? `<label><input type="checkbox" id="shapes" ${shapes ? 'checked' : ''}> draw route links (${fmtN(m.rlinks.size)})</label>` : ''}
        <span class="muted small">Shapes follow RouteLink geometry; points are drawn on a canvas.</span>
      </div>
      <div id="net-map" class="map tall"></div>`;
    $$('[data-show]', el).forEach((b) => b.addEventListener('click', () => setQuery({ show: b.getAttribute('data-show') })));
    const sh = $('#shapes', el);
    if (sh) {
      sh.addEventListener('change', () => setQuery({ shapes: sh.checked ? '1' : '' }));
    }
    const map = makeMap($('#net-map', el));
    const renderer = L.canvas({ padding: 0.3 });
    const b = [];
    if (shapes) {
      for (const l of m.rlinks.values()) {
        if (l.shape && l.shape.length > 3) {
          const pts = [];
          for (let k = 0; k + 1 < l.shape.length; k += 2) {
            pts.push([l.shape[k], l.shape[k + 1]]);
          }
          L.polyline(pts, { renderer, color: '#1b5fd0', weight: 1.5, opacity: 0.5, interactive: false }).addTo(map);
        }
      }
    }
    if (what === 'sp') {
      for (const s of m.stopPlaces.values()) {
        if (isFinite(s.lat)) {
          L.circleMarker([s.lat, s.lon], { renderer, radius: 3, color: '#0f7b6c', weight: 1, fillOpacity: 0.7 })
            .bindPopup(() => `<a href="#/stopplace/${enc(s.id)}"><strong>${esc(s.name)}</strong></a><div class="muted">${esc(s.mode)} · ${s.quays.length} quays</div>`)
            .addTo(map);
          b.push([s.lat, s.lon]);
        }
      }
    } else {
      for (const s of m.ssps.values()) {
        if (isFinite(s.lat)) {
          L.circleMarker([s.lat, s.lon], { renderer, radius: 3, color: '#1b5fd0', weight: 1, fillColor: '#fff', fillOpacity: 1 })
            .bindPopup(() => `<a href="#/stop/${enc(s.id)}"><strong>${esc(s.name)}</strong></a> <span class="mono muted">${esc(s.code)}</span>`)
            .addTo(map);
          b.push([s.lat, s.lon]);
        }
      }
    }
    if (b.length) {
      let s0 = Infinity;
      let s1 = -Infinity;
      let w0 = Infinity;
      let w1 = -Infinity;
      for (const [la, lo] of b) {
        s0 = Math.min(s0, la);
        s1 = Math.max(s1, la);
        w0 = Math.min(w0, lo);
        w1 = Math.max(w1, lo);
      }
      map.fitBounds([[s0, w0], [s1, w1]], { padding: [20, 20], animate: false });
    }
  }

  // ---------- raw XML ----------

  function highlightXml(xml) {
    // De-indent: the first line starts at the element; later lines keep their file indentation.
    const lines = xml.split('\n');
    let min = Infinity;
    for (const ln of lines.slice(1)) {
      if (ln.trim()) {
        min = Math.min(min, ln.match(/^\s*/)[0].length);
      }
    }
    const text = lines.map((ln, k) => (k === 0 || !isFinite(min) ? ln : ln.slice(Math.max(0, min - 2)))).join('\n');
    return esc(text)
      .replace(/(&lt;\/?)([\w:.-]+)/g, '$1<span class="x-tag">$2</span>')
      .replace(/([\w:.-]+)=&quot;([^&]*?)&quot;/g, (all, k, v) => {
        let val = v;
        if (k === 'ref' || k === 'id') {
          const raw = v.replace(/&amp;/g, '&');
          if (k === 'ref') {
            val = `<a href="#/xml/${enc(elementOf(raw))}/${enc(raw)}">${v}</a>`;
          }
        }
        return `<span class="x-attr">${k}</span>=&quot;<span class="x-val">${val}</span>&quot;`;
      });
  }

  function viewerLink(m, name, id) {
    if ((name === 'Line' || name === 'FlexibleLine') && m.lines.has(id)) {
      return '#/line/' + enc(id);
    }
    if ((name === 'ServiceJourney' || name === 'DeadRun') && m.jIndex.has(id)) {
      return '#/journey/' + enc(id);
    }
    if ((name === 'ScheduledStopPoint' || name === 'TimingPoint') && NX.point(m, id)) {
      return '#/stop/' + enc(id);
    }
    if (name === 'StopPlace' && m.stopPlaces.has(id)) {
      return '#/stopplace/' + enc(id);
    }
    if (name === 'Quay' && m.quays.has(id)) {
      return '#/stopplace/' + enc(m.quays.get(id).stopPlace);
    }
    if ((name === 'ServiceJourneyPattern' || name === 'DeadRunJourneyPattern') && m.patterns.has(id)) {
      const p = m.patterns.get(id);
      return '#/line/' + enc(p.lineId) + '?p=' + enc(id) + (p.kind === 'dead' ? '&dead=1' : '');
    }
    return '';
  }

  // Stream the files again and show matching elements.
  function streamSearch(target, opts, onDone) {
    const ctl = new AbortController();
    state.abort = ctl;
    const t0 = performance.now();
    const total = state.docs.reduce((a, d) => a + (d.size || 0), 0);
    let before = 0;
    let lastDoc = null;
    target.innerHTML = `<div class="progress-inline"><div class="spinner"></div><span class="ptext">Streaming the files…</span><button class="btn" id="cancel">Cancel</button></div>`;
    $('#cancel', target).addEventListener('click', () => ctl.abort());
    NX.findRaw(state.docs, Object.assign({}, opts, {
      signal: ctl.signal,
      onProgress: (doc, read, xml, n) => {
        if (lastDoc !== doc) {
          if (lastDoc) {
            before += lastDoc.size || 0;
          }
          lastDoc = doc;
        }
        const pt = $('.ptext', target);
        if (pt) {
          pt.textContent = `Streaming ${doc.name.split(' › ').pop()} · ${Math.round(((before + read) / Math.max(1, total)) * 100)}% · ${fmtBytes(xml)} XML · ${n} found`;
        }
      },
    })).then((r) => {
      if (state.abort === ctl) {
        state.abort = null;
      }
      onDone(r, ctl.signal.aborted, Math.round(performance.now() - t0));
    }).catch((e) => {
      target.innerHTML = '<div class="error">' + esc(e.message) + '</div>';
    });
  }

  function viewXml(el, args) {
    const m = state.m;
    const name = args[0];
    const id = args.slice(1).join('/');
    const link = viewerLink(m, name, id);
    el.innerHTML = `
      <div class="crumbs"><a href="#/elements?e=${enc(name)}">Elements</a> / ${esc(name)} /</div>
      <div class="page-head"><h1>${esc(name)}</h1><span class="sub mono small">${esc(id)}</span>${link ? `<a class="btn" href="${link}">Open in viewer</a>` : ''}</div>
      <div class="card" id="xml-out"></div>`;
    const out = $('#xml-out', el);
    streamSearch(out, { name, id, limit: 1 }, (r, aborted, ms) => {
      if (!r.found.length) {
        out.innerHTML = `<div class="empty-note">${aborted ? 'Cancelled.' : `No <code>${esc(name)}</code> with this id was found (${(ms / 1000).toFixed(1)} s). The element name is guessed from the id; it may be a different element type.`}</div>`;
        return;
      }
      const f = r.found[0];
      out.innerHTML = `<div class="card-head"><span class="muted small">${esc(f.doc)} · found in ${(ms / 1000).toFixed(1)} s</span><span class="spacer"></span><button class="btn" id="copy">Copy</button></div><pre class="xml">${highlightXml(f.xml)}</pre>`;
      $('#copy', out).addEventListener('click', () => navigator.clipboard && navigator.clipboard.writeText(f.xml));
    });
  }

  // Element nesting as found in the files. With a filter, only branches leading to a matching name are
  // shown (a match keeps its whole subtree). Branches open by default down to the frames, and always on
  // the way to the selected element or a match; otherwise the reader's last open/close wins.
  function elementTree(root, sel, filter, href) {
    const DEFAULT_DEPTH = 4;
    const selMemo = new Map();
    const hasSel = (n) => {
      if (selMemo.has(n)) {
        return selMemo.get(n);
      }
      let h = false;
      if (n.k) {
        for (const c of n.k.values()) {
          if (c.n === sel || hasSel(c)) {
            h = true;
          }
        }
      }
      selMemo.set(n, h);
      return h;
    };
    const walk = (n, depth, path, inMatch) => {
      if (!n.k) {
        return '';
      }
      let out = '';
      for (const c of n.k.values()) {
        const p = path + '/' + c.n;
        const self = !filter || c.n.toLowerCase().includes(filter);
        const kids = walk(c, depth + 1, p, inMatch || self);
        if (!inMatch && !self && !kids) {
          continue;
        }
        const row = `<span class="caret"></span><a href="${href(c.n)}" title="${esc(c.n)}">${esc(c.n)}</a><span class="n">${fmtN(c.c)}</span>`;
        const cls = c.n === sel ? ' active' : '';
        if (!kids) {
          out += `<div class="tree-row${cls}">${row}</div>`;
          continue;
        }
        const leadsToMatch = filter && !inMatch && !self;
        const stored = state.treeOpen.get(p);
        const open = leadsToMatch || (sel && hasSel(c)) || (stored !== undefined ? stored : !filter && depth < DEFAULT_DEPTH);
        out += `<details data-p="${esc(p)}"${open ? ' open' : ''}><summary class="tree-row${cls}">${row}</summary><div class="tree-kids">${kids}</div></details>`;
      }
      return out;
    };
    return walk(root, 0, '', false);
  }

  function viewElements(el, _, q) {
    const m = state.m;
    const sel = q.get('e') || '';
    const text = q.get('t') || '';
    const filter = (q.get('q') || '').toLowerCase();
    let mode = q.get('v');
    if (mode !== 'tree' && mode !== 'list') {
      try {
        mode = localStorage.getItem('netex-viewer.elements') === 'tree' ? 'tree' : 'list';
      } catch (e) {
        mode = 'list';
      }
    }
    const href = (k) => '#/elements?e=' + enc(k) + (filter ? '&q=' + enc(filter) : '') + (q.get('v') ? '&v=' + mode : '');
    let listHtml;
    if (mode === 'tree') {
      listHtml = `<div class="tree el-list" id="el-list">${elementTree(m.tree, sel, filter, href) || '<div class="muted small">No match.</div>'}</div>`;
    } else {
      const items = [...m.counts.entries()].filter(([k]) => !filter || k.toLowerCase().includes(filter)).sort((a, b) => b[1] - a[1]);
      listHtml = `<div class="table-list el-list" id="el-list">${items.map(([k, v]) => `<a href="${href(k)}" class="${k === sel ? 'active' : ''}"><span>${esc(k)}</span><span class="n">${fmtN(v)}</span></a>`).join('')}</div>`;
    }
    el.innerHTML = `
      <div class="page-head"><h1>Elements</h1><span class="sub">${fmtN(m.counts.size)} element names. Pick one to stream the files and show examples.</span></div>
      <div class="tables-layout">
        <div>
          <div class="el-tools">
            <input class="search" id="q" placeholder="Filter" value="${esc(q.get('q') || '')}">
            <div class="seg" role="group" aria-label="Element list layout">
              <button type="button" data-v="list" class="${mode === 'list' ? 'on' : ''}" title="Element names by count">List</button>
              <button type="button" data-v="tree" class="${mode === 'tree' ? 'on' : ''}" title="Elements nested as they occur in the files">Tree</button>
            </div>
          </div>
          ${listHtml}
        </div>
        <div>
          ${sel ? `<div class="card">
            <div class="card-head"><h2>${esc(sel)}</h2><span class="muted">${fmtN(m.counts.get(sel) || 0)} in the files</span></div>
            <form class="controls" id="find">
              <input class="search" id="t" placeholder="Only elements containing this text (id, code, name…)" value="${esc(text)}">
              <button class="btn primary" type="submit">Find</button>
            </form>
            <div id="el-out"></div>
          </div>` : '<div class="empty-note">Select an element on the left.</div>'}
        </div>
      </div>`;
    bindSearch($('#q', el), (v) => setQuery({ q: v }));
    $$('[data-v]', el).forEach((b) => b.addEventListener('click', () => {
      const v = b.getAttribute('data-v');
      try {
        localStorage.setItem('netex-viewer.elements', v);
      } catch (e) {
        // Storage may be unavailable; the layout is just not remembered.
      }
      state.elScroll = 0;
      setQuery({ v });
    }));
    const list = $('#el-list', el);
    list.scrollTop = state.elScroll;
    const act = $('.active', list);
    if (act) {
      const lr = list.getBoundingClientRect();
      const ar = act.getBoundingClientRect();
      if (ar.top < lr.top || ar.bottom > lr.bottom) {
        list.scrollTop += ar.top - lr.top - lr.height / 3;
      }
    }
    list.addEventListener('scroll', () => {
      state.elScroll = list.scrollTop;
    });
    // toggle does not bubble; listen in the capture phase.
    list.addEventListener('toggle', (e) => {
      if (e.target.dataset && e.target.dataset.p) {
        state.treeOpen.set(e.target.dataset.p, e.target.open);
      }
    }, true);
    if (!sel) {
      return;
    }
    $('#find', el).addEventListener('submit', (e) => {
      e.preventDefault();
      setQuery({ t: $('#t', el).value });
    });
    const out = $('#el-out', el);
    streamSearch(out, { name: sel, text, limit: 20 }, (r, aborted, ms) => {
      out.innerHTML = `<p class="muted small">${r.found.length} shown${aborted ? ' (cancelled)' : ''}, ${fmtN(r.scanned)} scanned in ${(ms / 1000).toFixed(1)} s.</p>` +
        r.found.map((f) => {
          const idm = /\bid="([^"]+)"/.exec(f.xml.slice(0, 400));
          const link = idm ? viewerLink(m, sel, idm[1]) : '';
          return `<div class="xml-item">${idm ? `<div class="card-head"><span class="mono small">${esc(idm[1])}</span><span class="spacer"></span>${link ? `<a class="small" href="${link}">Open in viewer</a>` : ''}</div>` : ''}<pre class="xml">${highlightXml(f.xml)}</pre></div>`;
        }).join('');
    });
  }

  initLanding();
})();
