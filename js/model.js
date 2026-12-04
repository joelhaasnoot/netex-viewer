// NeTEx collector (streaming handler) and model building.
// Small entities are captured as mini-trees while streaming, turned into compact records and dropped.
(function (root) {
  const NX = root.NX || (root.NX = {});

  // ---------- small utilities ----------

  NX.rdToWgs = function (x, y) {
    const dX = (x - 155000) * 1e-5;
    const dY = (y - 463000) * 1e-5;
    const lat =
      52.1551744 +
      (3235.65389 * dY - 32.58297 * dX * dX - 0.2475 * dY * dY - 0.84978 * dX * dX * dY -
        0.0655 * dY ** 3 - 0.01709 * dX * dX * dY * dY - 0.00738 * dX + 0.0053 * dX ** 4 -
        0.00039 * dX * dX * dY ** 3 + 0.00033 * dX ** 4 * dY - 0.00012 * dX * dY) / 3600;
    const lon =
      5.38720621 +
      (5260.52916 * dX + 105.94684 * dX * dY + 2.45656 * dX * dY * dY - 0.81885 * dX ** 3 +
        0.05594 * dX * dY ** 3 - 0.05607 * dX ** 3 * dY + 0.01199 * dY - 0.00256 * dX ** 3 * dY * dY +
        0.00128 * dX * dY ** 4 + 0.00022 * dY * dY - 0.00022 * dX * dX + 0.00026 * dX ** 5) / 3600;
    return [lat, lon];
  };

  // Coordinate pair from a gml:pos-style "a b": RD (EPSG:28992) when large, else WGS84 (lat lon or lon lat).
  function toLatLon(a, b) {
    if (!isFinite(a) || !isFinite(b)) {
      return null;
    }
    if (Math.abs(a) > 360 || Math.abs(b) > 360) {
      return NX.rdToWgs(a, b);
    }
    // NL: latitude ~50-54, longitude ~3-8.
    return a > b ? [a, b] : [b, a];
  }

  NX.parseTime = function (s) {
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s || '');
    return m ? +m[1] * 3600 + +m[2] * 60 + (m[3] ? +m[3] : 0) : -1;
  };

  NX.fmtTime = function (t) {
    if (t === null || t === undefined || t < 0 || !isFinite(t)) {
      return '';
    }
    const h = Math.floor(t / 3600);
    const mi = Math.floor((t % 3600) / 60);
    const se = t % 60;
    return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0') + (se ? ':' + String(se).padStart(2, '0') : '');
  };

  // ISO 8601 duration (PT7M, PT1380S, P1DT2H) to seconds.
  NX.parseDur = function (s) {
    const m = /^(-)?P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec((s || '').trim());
    if (!m) {
      return NaN;
    }
    const v = (+m[2] || 0) * 86400 + (+m[3] || 0) * 3600 + (+m[4] || 0) * 60 + (+m[5] || 0);
    return m[1] ? -v : Math.round(v);
  };

  NX.fmtDur = function (sec) {
    if (!isFinite(sec)) {
      return '';
    }
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s ? m + 'm' + String(s).padStart(2, '0') + 's' : m + ' min';
  };

  // Dates as day numbers (days since 1970-01-01, UTC).
  NX.dayNum = function (iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    return m ? Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : NaN;
  };
  NX.dayIso = function (n) {
    return new Date(n * 86400000).toISOString().slice(0, 10);
  };
  // ISO weekday 1 = Monday .. 7 = Sunday.
  NX.dayDow = function (n) {
    return ((n + 3) % 7 + 7) % 7 + 1;
  };
  const DOW = { Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6, Sunday: 7 };
  const DOW_GROUPS = {
    Weekdays: [1, 2, 3, 4, 5],
    Weekend: [6, 7],
    Everyday: [1, 2, 3, 4, 5, 6, 7],
  };

  // ---------- mini-tree helpers ----------

  function kid(n, name) {
    if (n && n.c) {
      for (const c of n.c) {
        if (c.n === name) {
          return c;
        }
      }
    }
    return null;
  }
  function kids(n, name) {
    return n && n.c ? n.c.filter((c) => c.n === name) : [];
  }
  // Calendar date of a NeTEx date or dateTime. A dateTime with a zone, such as 2026-11-29T23:00:00Z
  // (midnight in Brussels), is rounded to the nearest day, since the local time zone is not known here.
  function dateOf(s) {
    if (s.length > 10 && /(Z|[+-]\d\d:?\d\d)$/.test(s)) {
      const t = Date.parse(s);
      if (isFinite(t)) {
        return new Date(t + 43200000).toISOString().slice(0, 10);
      }
    }
    return s.slice(0, 10);
  }
  function path(n, p) {
    let cur = n;
    for (const part of p.split('/')) {
      cur = kid(cur, part);
      if (!cur) {
        return null;
      }
    }
    return cur;
  }
  function txt(n, p) {
    const k = p ? path(n, p) : n;
    return k ? k.t.trim() : '';
  }
  function ref(n, p) {
    const k = path(n, p);
    return k && k.a ? k.a.ref || '' : '';
  }
  function refs(n, p, name) {
    const k = p ? path(n, p) : n;
    if (!k || !k.c) {
      return [];
    }
    return k.c.filter((c) => !name || c.n === name).map((c) => (c.a && c.a.ref) || '').filter(Boolean);
  }
  function attr(n, a) {
    return n && n.a ? n.a[a] || '' : '';
  }
  function privCode(n, type) {
    const pcs = kid(n, 'privateCodes');
    if (pcs) {
      for (const pc of pcs.c || []) {
        if (!type || attr(pc, 'type') === type) {
          return pc.t.trim();
        }
      }
    }
    const single = kid(n, 'PrivateCode');
    if (single && (!type || attr(single, 'type') === type)) {
      return single.t.trim();
    }
    const kl = kid(n, 'keyList');
    if (kl) {
      for (const kv of kl.c || []) {
        if (txt(kv, 'Key') === type) {
          return txt(kv, 'Value');
        }
      }
    }
    return '';
  }
  function keyValues(n) {
    const kl = kid(n, 'keyList');
    const out = {};
    if (kl) {
      for (const kv of kl.c || []) {
        out[txt(kv, 'Key')] = txt(kv, 'Value');
      }
    }
    return out;
  }
  function location(n) {
    const loc = kid(n, 'Location') || path(n, 'Centroid/Location');
    if (!loc) {
      return null;
    }
    const lon = txt(loc, 'Longitude');
    const lat = txt(loc, 'Latitude');
    if (lon && lat) {
      return [+lat, +lon];
    }
    const pos = kid(loc, 'pos');
    if (pos) {
      const p = pos.t.trim().split(/\s+/).map(Number);
      return toLatLon(p[0], p[1]);
    }
    return null;
  }
  function lineString(n) {
    const ls = kid(n, 'LineString');
    if (!ls) {
      return null;
    }
    let nums = [];
    const pl = kid(ls, 'posList');
    if (pl) {
      nums = pl.t.trim().split(/\s+/).map(Number);
    } else {
      for (const p of kids(ls, 'pos')) {
        const v = p.t.trim().split(/\s+/).map(Number);
        nums.push(v[0], v[1]);
      }
    }
    const out = new Float32Array(nums.length - (nums.length % 2));
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const ll = toLatLon(nums[i], nums[i + 1]);
      out[i] = ll ? ll[0] : NaN;
      out[i + 1] = ll ? ll[1] : NaN;
    }
    return out;
  }
  const bool = (s, dflt) => (s === '' ? dflt : s === 'true' || s === '1');

  // Elements captured as small trees when found outside another captured element.
  const CAPTURE = new Set([
    'ServiceJourney', 'DeadRun', 'TemplateServiceJourney',
    'ServiceJourneyPattern', 'DeadRunJourneyPattern', 'JourneyPattern',
    'TimeDemandType',
    'ScheduledStopPoint', 'TimingPoint', 'StopArea', 'PassengerStopAssignment',
    'TimingLink', 'RouteLink', 'RoutePoint', 'Route',
    'Line', 'FlexibleLine', 'Network', 'GroupOfLines',
    'DestinationDisplay',
    'Operator', 'Authority',
    'AvailabilityCondition',
    'DayType', 'DayTypeAssignment', 'UicOperatingPeriod', 'OperatingPeriod', 'OperatingDay',
    'DatedServiceJourney',
    'Block',
    'Notice', 'NoticeAssignment',
    'VehicleType',
    'StopPlace',
    'TypeOfProductCategory', 'Branding',
    'ServiceJourneyInterchange',
    'TypeOfFrameRef', 'ValidBetween',
    'PublicationTimestamp', 'ParticipantRef',
  ]);

  // ---------- collector ----------

  class Collector {
    constructor() {
      this.wantText = false;
      this.counts = new Map();
      this.stack = [];
      // Element nesting as found in the files: one node per distinct path, with its count.
      this.tree = { n: '', c: 0, k: null };
      this.tstack = [this.tree];
      this.node = null; // current captured node
      this.nodes = []; // captured node stack
      this.doc = null;
      this.frames = [];
      this.frameStack = [];
      this.pub = { timestamps: [], participants: [] };

      this.lines = new Map();
      this.networks = new Map();
      this.operators = new Map();
      this.authorities = new Map();
      this.dests = new Map();
      this.ssps = new Map();
      this.tps = new Map();
      this.areas = new Map();
      this.psa = new Map(); // ssp -> quay ref
      this.psaDup = [];
      this.tlinks = new Map();
      this.rlinks = new Map();
      this.rpoints = new Map();
      this.routes = new Map();
      this.patterns = new Map();
      this.tdts = new Map();
      this.acs = new Map();
      this.dayTypes = new Map();
      this.dtas = [];
      this.opPeriods = new Map();
      this.opDays = new Map();
      this.dsjs = []; // DatedServiceJourney: { sj, day, run }
      this.blocks = new Map();
      this.notices = new Map();
      this.noticeAsg = [];
      this.vehicleTypes = new Map();
      this.stopPlaces = new Map();
      this.quays = new Map();
      this.products = new Map();
      this.brandings = new Map();
      this.interchanges = 0;
      this.dupIds = [];

      // Journeys, columnar.
      this.J = { id: [], jn: [], dep: [], pat: [], tdt: [], cal: [], line: [], kind: [], vt: [], pt: [], name: [], doc: [] };
      this.calKeys = new Map();
      this.calList = [];
      this.docIndex = -1;
      // One shared copy of each repeated reference. Some exports (enRoute, Belgium) use ids of several
      // hundred characters, and every passing time would otherwise hold its own copy.
      this.strs = new Map();
    }

    str(x) {
      const v = this.strs.get(x);
      if (v !== undefined) {
        return v;
      }
      this.strs.set(x, x);
      return x;
    }

    startDoc(name) {
      this.doc = name;
      this.docIndex++;
      this.stack.length = 0;
      this.tstack.length = 1;
      this.frameStack.length = 0;
    }

    open(name, sc, as, ae, self) {
      this.counts.set(name, (this.counts.get(name) || 0) + 1);
      const tp = this.tstack[this.tstack.length - 1];
      let tn = tp.k ? tp.k.get(name) : undefined;
      if (!tn) {
        tn = { n: name, c: 0, k: null };
        (tp.k || (tp.k = new Map())).set(name, tn);
      }
      tn.c++;
      this.tstack.push(tn);
      const parent = this.stack.length ? this.stack[this.stack.length - 1] : '';
      this.stack.push(name);
      if (this.node) {
        const n = { n: name, a: as < ae ? sc.attrs(as, ae) : null, t: '', c: null };
        (this.node.c || (this.node.c = [])).push(n);
        this.nodes.push(this.node);
        this.node = n;
        return;
      }
      if (name.endsWith('Frame') && (parent === 'frames' || parent === 'dataObjects')) {
        const a = sc.attrs(as, ae);
        const f = { type: name, id: a.id || '', version: a.version || '', doc: this.doc, typeRef: '', from: '', to: '', parent: this.frameStack.length ? this.frameStack[this.frameStack.length - 1] : null };
        this.frames.push(f);
        this.frameStack.push(f);
        return;
      }
      if (CAPTURE.has(name)) {
        this.node = { n: name, a: as < ae ? sc.attrs(as, ae) : null, t: '', c: null, parent };
        this.nodes.length = 0;
        this.wantText = true;
      }
    }

    text(s) {
      if (this.node) {
        this.node.t += s;
      }
    }

    close(name) {
      this.stack.pop();
      if (this.tstack.length > 1) {
        this.tstack.pop();
      }
      if (this.node) {
        if (this.nodes.length) {
          this.node = this.nodes.pop();
          return;
        }
        const n = this.node;
        this.node = null;
        this.wantText = false;
        this.take(n);
        return;
      }
      if (name.endsWith('Frame') && this.frameStack.length && this.frameStack[this.frameStack.length - 1].type === name) {
        this.frameStack.pop();
      }
    }

    put(map, id, rec, kind) {
      if (!id) {
        return;
      }
      if (map.has(id)) {
        this.dupIds.push(kind + ' ' + id);
      }
      map.set(id, rec);
    }

    take(n) {
      const id = this.str(attr(n, 'id'));
      const frame = this.frameStack.length ? this.frameStack[this.frameStack.length - 1] : null;
      switch (n.n) {
        case 'TypeOfFrameRef':
          if (frame) {
            frame.typeRef = attr(n, 'ref');
          }
          break;
        case 'ValidBetween':
          if (frame) {
            frame.from = dateOf(txt(n, 'FromDate'));
            frame.to = dateOf(txt(n, 'ToDate'));
          }
          break;
        case 'PublicationTimestamp':
          this.pub.timestamps.push(n.t.trim());
          break;
        case 'ParticipantRef':
          this.pub.participants.push(n.t.trim());
          break;
        case 'ServiceJourney':
        case 'DeadRun':
        case 'TemplateServiceJourney':
          this.takeJourney(n, id);
          break;
        case 'ServiceJourneyPattern':
        case 'DeadRunJourneyPattern':
        case 'JourneyPattern': {
          const pts = [];
          for (const p of (kid(n, 'pointsInSequence') || {}).c || []) {
            const isStop = p.n === 'StopPointInJourneyPattern';
            pts.push({
              id: this.str(attr(p, 'id')),
              ref: this.str(isStop ? ref(p, 'ScheduledStopPointRef') : ref(p, 'TimingPointRef') || ref(p, 'ScheduledStopPointRef')),
              stop: isStop,
              link: this.str(ref(p, 'OnwardTimingLinkRef')),
              wait: bool(txt(p, 'IsWaitPoint'), false),
              b: bool(txt(p, 'ForBoarding'), true),
              a: bool(txt(p, 'ForAlighting'), true),
              dest: ref(p, 'DestinationDisplayRef'),
              order: +attr(p, 'order') || 0,
            });
          }
          if (pts.some((p) => p.order)) {
            pts.sort((x, y) => x.order - y.order);
          }
          this.put(this.patterns, id, {
            id,
            kind: n.n === 'DeadRunJourneyPattern' ? 'dead' : 'service',
            name: txt(n, 'Name'),
            route: ref(n, 'RouteRef'),
            // EPIP (e.g. Italy) puts the line in a RouteView instead of a Route.
            line: ref(n, 'LineRef') || ref(n, 'RouteView/LineRef') || ref(n, 'RouteView/FlexibleLineRef'),
            dir: txt(n, 'DirectionType'),
            dest: ref(n, 'DestinationDisplayRef'),
            pts,
          }, n.n);
          break;
        }
        case 'TimeDemandType': {
          const run = new Map();
          for (const r of (kid(n, 'runTimes') || {}).c || []) {
            run.set(ref(r, 'TimingLinkRef'), NX.parseDur(txt(r, 'RunTime')));
          }
          const wait = new Map();
          for (const w of (kid(n, 'waitTimes') || {}).c || []) {
            const pr = ref(w, 'ScheduledStopPointRef') || ref(w, 'TimingPointRef') || ref(w, 'PointRef');
            wait.set(pr, NX.parseDur(txt(w, 'WaitTime')));
          }
          this.put(this.tdts, id, { id, run, wait }, 'TimeDemandType');
          break;
        }
        case 'ScheduledStopPoint':
        case 'TimingPoint': {
          const ll = location(n);
          const rec = {
            id,
            kind: n.n === 'TimingPoint' ? 'T' : 'S',
            code: privCode(n, 'UserStopCode') || privCode(n) || attr(n, 'id').split(':').pop(),
            name: txt(n, 'Name'),
            lat: ll ? ll[0] : NaN,
            lon: ll ? ll[1] : NaN,
            area: ref(n, 'stopAreas/StopAreaRef'),
            zones: refs(n, 'tariffZones'),
            b: bool(txt(n, 'ForBoarding'), true),
            a: bool(txt(n, 'ForAlighting'), true),
            projTo: ref(n, 'projections/PointProjection/ProjectToPointRef'),
          };
          this.put(n.n === 'TimingPoint' ? this.tps : this.ssps, id, rec, n.n);
          break;
        }
        case 'StopArea':
          this.put(this.areas, id, { id, code: privCode(n, 'UserStopAreaCode') || privCode(n), name: txt(n, 'Name'), town: txt(n, 'TopographicPlaceView/Name') }, 'StopArea');
          break;
        case 'PassengerStopAssignment': {
          const ssp = this.str(ref(n, 'ScheduledStopPointRef'));
          if (this.psa.has(ssp)) {
            this.psaDup.push(ssp);
          }
          this.psa.set(ssp, { quay: this.str(ref(n, 'QuayRef')), stopPlace: this.str(ref(n, 'StopPlaceRef')) });
          break;
        }
        case 'TimingLink':
          this.put(this.tlinks, id, { id, from: ref(n, 'FromPointRef'), to: ref(n, 'ToPointRef'), dist: +txt(n, 'Distance') || 0, shape: lineString(n) }, 'TimingLink');
          break;
        case 'RouteLink':
          this.put(this.rlinks, id, { id, from: ref(n, 'FromPointRef'), to: ref(n, 'ToPointRef'), dist: +txt(n, 'Distance') || 0, shape: lineString(n) }, 'RouteLink');
          break;
        case 'RoutePoint': {
          // Only route points with a position are of use; enRoute exports have one per pattern stop.
          const ll = location(n);
          if (ll) {
            this.put(this.rpoints, id, [ll[0], ll[1]], 'RoutePoint');
          }
          break;
        }
        case 'Route': {
          const pts = ((kid(n, 'pointsInSequence') || {}).c || []).map((p) => ({ rp: ref(p, 'RoutePointRef'), link: ref(p, 'OnwardRouteLinkRef'), order: +attr(p, 'order') || 0 }));
          if (pts.some((p) => p.order)) {
            pts.sort((x, y) => x.order - y.order);
          }
          this.put(this.routes, id, { id, line: ref(n, 'LineRef') || ref(n, 'FlexibleLineRef'), dir: txt(n, 'DirectionType'), dist: +txt(n, 'Distance') || 0, pts }, 'Route');
          break;
        }
        case 'Line':
        case 'FlexibleLine': {
          const pres = kid(n, 'Presentation');
          this.put(this.lines, id, {
            id,
            flexible: n.n === 'FlexibleLine',
            lpn: privCode(n, 'LinePlanningNumber'),
            name: txt(n, 'Name'),
            // Belgian (enRoute) lines carry their number only as ShortName.
            pub: txt(n, 'PublicCode') || txt(n, 'ShortName'),
            desc: txt(n, 'Description'),
            mode: txt(n, 'TransportMode'),
            sub: (path(n, 'TransportSubmode') && path(n, 'TransportSubmode').c && path(n, 'TransportSubmode').c[0].t.trim()) || '',
            op: ref(n, 'OperatorRef') || ref(n, 'additionalOperators/OperatorRef'),
            auth: ref(n, 'AuthorityRef'),
            network: ref(n, 'RepresentedByGroupRef') || ref(n, 'NetworkRef'),
            color: pres ? txt(pres, 'Colour') : '',
            textColor: pres ? txt(pres, 'TextColour') : '',
            monitored: txt(n, 'Monitored'),
            service: ref(n, 'TypeOfServiceRef'),
            product: ref(n, 'TypeOfProductCategoryRef'),
            branding: ref(n, 'BrandingRef'),
            vetag: (kids(n, 'ExternalLineRef').find((x) => attr(x, 'type') === 'VeTagLineNumber') || {}).a?.ref || '',
            wheelchair: txt(n, 'AccessibilityAssessment/MobilityImpairedAccess'),
            doc: this.doc,
          }, n.n);
          break;
        }
        case 'Network':
        case 'GroupOfLines':
          this.put(this.networks, id, { id, name: txt(n, 'Name'), kind: n.n }, n.n);
          break;
        case 'DestinationDisplay':
          this.put(this.dests, id, {
            id,
            code: privCode(n, 'DestinationCode'),
            name: txt(n, 'Name'),
            front: txt(n, 'FrontText'),
            side: txt(n, 'SideText'),
            vias: ((kid(n, 'vias') || {}).c || []).map((v) => ref(v, 'DestinationDisplayRef') || txt(v, 'Name')).filter(Boolean),
          }, 'DestinationDisplay');
          break;
        case 'Operator':
        case 'Authority':
          this.put(n.n === 'Operator' ? this.operators : this.authorities, id, {
            id,
            kind: n.n,
            name: txt(n, 'Name'),
            short: txt(n, 'ShortName'),
            legal: txt(n, 'LegalName'),
            desc: txt(n, 'Description'),
            url: txt(n, 'ContactDetails/Url') || txt(n, 'CustomerServiceContactDetails/Url'),
          }, n.n);
          break;
        case 'AvailabilityCondition':
          this.takeAc(n);
          break;
        case 'DayType': {
          const dow = new Set();
          const props = [];
          for (const p of kids(kid(n, 'properties'), 'PropertyOfDay')) {
            for (const d of txt(p, 'DaysOfWeek').split(/\s+/).filter(Boolean)) {
              if (DOW[d]) {
                dow.add(DOW[d]);
              } else if (DOW_GROUPS[d]) {
                DOW_GROUPS[d].forEach((x) => dow.add(x));
              }
            }
            const h = txt(p, 'HolidayTypes');
            const s = txt(p, 'Seasons');
            props.push([txt(p, 'DaysOfWeek'), h, s].filter(Boolean).join(' · '));
          }
          this.put(this.dayTypes, id, { id, name: txt(n, 'Name'), short: txt(n, 'ShortName'), dow: dow.size ? [...dow].sort() : null, props: props.join('; ') }, 'DayType');
          break;
        }
        case 'DayTypeAssignment':
          // Large exports (NMBS) have over a million of these; share the repeated strings.
          this.dtas.push({
            dt: this.str(ref(n, 'DayTypeRef')),
            date: this.str(dateOf(txt(n, 'Date'))),
            period: this.str(ref(n, 'OperatingPeriodRef') || ref(n, 'UicOperatingPeriodRef')),
            day: this.str(ref(n, 'OperatingDayRef')),
            avail: bool(txt(n, 'isAvailable') || txt(n, 'IsAvailable'), true),
          });
          break;
        case 'UicOperatingPeriod':
        case 'OperatingPeriod':
          this.put(this.opPeriods, id, {
            id,
            from: dateOf(txt(n, 'FromDate')),
            to: dateOf(txt(n, 'ToDate')),
            fromDay: ref(n, 'FromOperatingDayRef'),
            toDay: ref(n, 'ToOperatingDayRef'),
            bits: txt(n, 'ValidDayBits').replace(/\s+/g, ''),
          }, n.n);
          break;
        case 'OperatingDay':
          this.put(this.opDays, id, { id, date: dateOf(txt(n, 'CalendarDate')) }, 'OperatingDay');
          break;
        case 'DatedServiceJourney': {
          // Nordic profile: one per journey and day. A cancelled or replaced one does not run that day.
          const alt = txt(n, 'ServiceAlteration');
          this.dsjs.push({
            sj: this.str(ref(n, 'ServiceJourneyRef')),
            day: this.str(ref(n, 'OperatingDayRef')),
            run: alt !== 'cancellation' && alt !== 'replaced',
          });
          break;
        }
        case 'Block':
          this.put(this.blocks, id, {
            id,
            code: privCode(n, 'BlockCode') || txt(n, 'Name'),
            start: NX.parseTime(txt(n, 'StartTime')) + (+txt(n, 'StartTimeDayOffset') || 0) * 86400,
            end: NX.parseTime(txt(n, 'EndTime')) + (+txt(n, 'EndTimeDayOffset') || 0) * 86400,
            vt: ref(n, 'VehicleTypeRef'),
            journeys: refs(n, 'journeys'),
          }, 'Block');
          break;
        case 'Notice':
          this.put(this.notices, id, { id, text: txt(n, 'Text'), code: txt(n, 'PublicCode') }, 'Notice');
          break;
        case 'NoticeAssignment':
          this.noticeAsg.push({ notice: ref(n, 'NoticeRef'), obj: ref(n, 'NoticedObjectRef'), cls: attr(path(n, 'NoticedObjectRef'), 'nameOfRefClass') });
          break;
        case 'VehicleType':
          this.put(this.vehicleTypes, id, {
            id,
            name: txt(n, 'Name') || txt(n, 'Description'),
            mode: txt(n, 'TransportMode'),
            fuel: txt(n, 'FuelType'),
            seats: txt(n, 'capacities/PassengerCapacity/SeatingCapacity'),
            total: txt(n, 'capacities/PassengerCapacity/TotalCapacity'),
            lowFloor: txt(n, 'LowFloor'),
          }, 'VehicleType');
          break;
        case 'StopPlace': {
          const ll = location(n);
          const sp = {
            id,
            code: privCode(n, 'StopPlaceCode') || privCode(n),
            name: txt(n, 'Name'),
            lat: ll ? ll[0] : NaN,
            lon: ll ? ll[1] : NaN,
            mode: txt(n, 'TransportMode'),
            type: txt(n, 'StopPlaceType'),
            town: txt(n, 'TopographicPlaceRef') || '',
            quays: [],
          };
          for (const q of kids(kid(n, 'quays'), 'Quay')) {
            const qll = location(q);
            const qid = attr(q, 'id');
            sp.quays.push(qid);
            this.put(this.quays, qid, {
              id: qid,
              code: privCode(q, 'QuayCode') || privCode(q),
              name: txt(q, 'Name'),
              pub: txt(q, 'PublicCode'),
              lat: qll ? qll[0] : NaN,
              lon: qll ? qll[1] : NaN,
              type: txt(q, 'QuayType'),
              stopPlace: id,
              wheelchair: txt(q, 'AccessibilityAssessment/MobilityImpairedAccess'),
            }, 'Quay');
          }
          this.put(this.stopPlaces, id, sp, 'StopPlace');
          break;
        }
        case 'TypeOfProductCategory':
          this.put(this.products, id, { id, name: txt(n, 'Name'), short: txt(n, 'ShortName') }, n.n);
          break;
        case 'Branding':
          this.put(this.brandings, id, { id, name: txt(n, 'Name') }, n.n);
          break;
        case 'ServiceJourneyInterchange':
          this.interchanges++;
          break;
        default:
          break;
      }
    }

    takeAc(n) {
      const id = attr(n, 'id');
      if (!id || this.acs.has(id)) {
        return;
      }
      this.acs.set(id, {
        id,
        from: dateOf(txt(n, 'FromDate')),
        to: dateOf(txt(n, 'ToDate')),
        bits: txt(n, 'ValidDayBits').replace(/\s+/g, ''),
        avail: bool(txt(n, 'IsAvailable'), true),
      });
    }

    takeJourney(n, id) {
      const J = this.J;
      const acs = [];
      for (const c of (kid(n, 'validityConditions') || {}).c || []) {
        if (c.n === 'AvailabilityCondition') {
          this.takeAc(c);
          acs.push(attr(c, 'id'));
        } else if (c.a && c.a.ref) {
          acs.push(c.a.ref);
        }
      }
      let pt = null;
      const pts = kid(n, 'passingTimes');
      if (pts && pts.c) {
        pt = pts.c.map((p) => {
          const ao = +txt(p, 'ArrivalDayOffset') || 0;
          const doff = +txt(p, 'DepartureDayOffset') || 0;
          const arr = NX.parseTime(txt(p, 'ArrivalTime'));
          const dep = NX.parseTime(txt(p, 'DepartureTime'));
          return {
            sp: this.str(ref(p, 'StopPointInJourneyPatternRef') || ref(p, 'TimingPointInJourneyPatternRef') || ref(p, 'PointInJourneyPatternRef')),
            arr: arr >= 0 ? arr + ao * 86400 : -1,
            dep: dep >= 0 ? dep + doff * 86400 : -1,
          };
        });
      }
      let pat = ref(n, 'ServiceJourneyPatternRef') || ref(n, 'DeadRunJourneyPatternRef') || ref(n, 'JourneyPatternRef');
      const calls = kid(n, 'calls');
      if (!pat && !pt && calls && calls.c) {
        const r = this.takeCalls(n, calls);
        pat = r.pat;
        pt = r.pt;
      }
      let dep = NX.parseTime(txt(n, 'DepartureTime'));
      if (dep >= 0) {
        dep += (+txt(n, 'DepartureDayOffset') || 0) * 86400;
      } else if (pt && pt.length) {
        // The Nordic profile gives no DepartureTime: take it from the first passing time.
        dep = pt[0].dep >= 0 ? pt[0].dep : pt[0].arr;
      }
      J.id.push(id);
      // The German (DELFI) export has the train or trip number only in the keyList, zero-padded (000540).
      // The Nordic profile has it as a PrivateCode without a type; only a number is taken (SNCF's is a letter).
      const pc = privCode(n);
      J.jn.push(privCode(n, 'JourneyNumber') || txt(n, 'PublicCode') || privCode(n, 'TripNr').replace(/^0+(?=\d)/, '') || (/^\d+$/.test(pc) ? pc : ''));
      J.dep.push(dep >= 0 ? dep : -1);
      J.pat.push(this.str(pat));
      J.tdt.push(this.str(ref(n, 'TimeDemandTypeRef')));
      const dts = refs(n, 'dayTypes');
      const key = acs.join(' ') + '|' + dts.join(' ');
      let k = this.calKeys.get(key);
      if (k === undefined) {
        k = this.calList.length;
        this.calKeys.set(key, k);
        this.calList.push({ key, acs, dts, n: 0 });
      }
      this.calList[k].n++;
      J.cal.push(k);
      J.line.push(ref(n, 'LineRef') || ref(n, 'FlexibleLineRef'));
      J.kind.push(n.n === 'DeadRun' ? txt(n, 'DeadRunType') || 'deadrun' : '');
      J.vt.push(ref(n, 'VehicleTypeRef'));
      J.pt.push(pt);
      J.name.push(txt(n, 'Name'));
      J.doc.push(this.docIndex);
    }

    // The Swiss profile lists a journey's stops as calls, without a journey pattern. Journeys of a line with the
    // same stops, boarding and alighting share a pattern made from their calls; the call times become passing times.
    takeCalls(n, calls) {
      const cs = calls.c.filter((c) => c.n === 'Call');
      if (cs.some((c) => attr(c, 'order'))) {
        cs.sort((x, y) => (+attr(x, 'order') || 0) - (+attr(y, 'order') || 0));
      }
      const time = (x) => {
        if (!x) {
          return -1;
        }
        const t = NX.parseTime(txt(x, 'Time'));
        return t >= 0 ? t + (+txt(x, 'DayOffset') || 0) * 86400 : -1;
      };
      const line = ref(n, 'LineRef') || ref(n, 'FlexibleLineRef');
      const dir = txt(n, 'DirectionType');
      const stops = cs.map((c) => {
        const a = kid(c, 'Arrival');
        const d = kid(c, 'Departure');
        return {
          ref: ref(c, 'ScheduledStopPointRef'),
          a: a ? bool(txt(a, 'ForAlighting'), true) : false,
          b: d ? bool(txt(d, 'ForBoarding'), true) : false,
          dest: ref(c, 'DestinationDisplayRef'),
          arr: time(a),
          dep: time(d),
        };
      });
      const key = line + '|' + dir + '|' + stops.map((s) => s.ref + (s.a ? '' : '-a') + (s.b ? '' : '-b') + (s.dest ? '>' + s.dest : '')).join(' ');
      if (!this.callPatterns) {
        this.callPatterns = new Map();
      }
      let id = this.callPatterns.get(key);
      if (!id) {
        id = this.str((line || 'calls') + '#' + (this.callPatterns.size + 1));
        this.callPatterns.set(key, id);
        this.patterns.set(id, {
          id,
          kind: 'service',
          fromCalls: true,
          name: '',
          route: '',
          line,
          dir,
          dest: (stops.find((s) => s.dest) || {}).dest || '',
          pts: stops.map((s, k) => ({
            id: this.str(id + '/' + (k + 1)),
            ref: this.str(s.ref),
            stop: true,
            link: '',
            wait: false,
            b: s.b,
            a: s.a,
            dest: s.dest,
            order: k + 1,
          })),
        });
      }
      const pts = this.patterns.get(id).pts;
      return { pat: id, pt: stops.map((s, k) => ({ sp: pts[k].id, arr: s.arr, dep: s.dep })) };
    }
  }
  NX.Collector = Collector;

  // ---------- model ----------

  NX.build = function (c, docs) {
    const t0 = performance.now();
    const m = {
      docs,
      counts: c.counts,
      tree: c.tree,
      frames: c.frames,
      pub: c.pub,
      lines: c.lines,
      networks: c.networks,
      operators: c.operators,
      authorities: c.authorities,
      dests: c.dests,
      ssps: c.ssps,
      tps: c.tps,
      areas: c.areas,
      psa: c.psa,
      tlinks: c.tlinks,
      rlinks: c.rlinks,
      rpoints: c.rpoints,
      routes: c.routes,
      patterns: c.patterns,
      tdts: c.tdts,
      acs: c.acs,
      dayTypes: c.dayTypes,
      dtas: c.dtas,
      opPeriods: c.opPeriods,
      opDays: c.opDays,
      dsjs: c.dsjs,
      blocks: c.blocks,
      notices: c.notices,
      vehicleTypes: c.vehicleTypes,
      stopPlaces: c.stopPlaces,
      quays: c.quays,
      products: c.products,
      brandings: c.brandings,
      interchanges: c.interchanges,
      J: c.J,
      calList: c.calList,
    };
    const J = m.J;
    const n = J.id.length;
    m.nJ = n;
    c.strs.clear();

    // Stop points without a name or position (as in the Belgian enRoute exports) take them from their
    // assigned quay or stop place. Some exports put a quay id in StopPlaceRef; read that as the quay.
    for (const [ssp, a] of m.psa) {
      if (!a.quay && a.stopPlace && !m.stopPlaces.has(a.stopPlace) && m.quays.has(a.stopPlace)) {
        a.quay = a.stopPlace;
        a.stopPlace = m.quays.get(a.quay).stopPlace || '';
      }
      const s = m.ssps.get(ssp);
      if (!s) {
        continue;
      }
      const q = m.quays.get(a.quay);
      const sp = m.stopPlaces.get(a.stopPlace || (q ? q.stopPlace : ''));
      if (!s.name) {
        s.name = (q && q.name) || (sp && sp.name) || '';
      }
      if (!isFinite(s.lat)) {
        const from = q && isFinite(q.lat) ? q : sp && isFinite(sp.lat) ? sp : null;
        if (from) {
          s.lat = from.lat;
          s.lon = from.lon;
        }
      }
    }

    // Index journeys by id.
    m.jIndex = new Map();
    for (let i = 0; i < n; i++) {
      m.jIndex.set(J.id[i], i);
    }

    // Line of each pattern and journey.
    m.patLine = new Map();
    for (const p of m.patterns.values()) {
      const r = m.routes.get(p.route);
      p.lineId = p.line || (r ? r.line : '');
      m.patLine.set(p.id, p.lineId);
    }
    J.lineId = new Array(n);
    m.lineJourneys = new Map();
    m.linePatterns = new Map();
    m.patJourneys = new Map();
    for (const l of m.lines.values()) {
      m.lineJourneys.set(l.id, []);
      m.linePatterns.set(l.id, []);
    }
    for (let i = 0; i < n; i++) {
      const lid = J.line[i] || m.patLine.get(J.pat[i]) || '';
      J.lineId[i] = lid;
      if (!m.lineJourneys.has(lid)) {
        m.lineJourneys.set(lid, []);
      }
      m.lineJourneys.get(lid).push(i);
      let pj = m.patJourneys.get(J.pat[i]);
      if (!pj) {
        m.patJourneys.set(J.pat[i], (pj = []));
      }
      pj.push(i);
    }
    for (const p of m.patterns.values()) {
      if (!m.linePatterns.has(p.lineId)) {
        m.linePatterns.set(p.lineId, []);
      }
      m.linePatterns.get(p.lineId).push(p);
    }

    // Block of each journey.
    m.jBlock = new Map();
    for (const b of m.blocks.values()) {
      for (const r of b.journeys) {
        m.jBlock.set(r, b.id);
      }
    }

    // Notices per object.
    m.noticesFor = new Map();
    for (const a of c.noticeAsg) {
      if (!m.noticesFor.has(a.obj)) {
        m.noticesFor.set(a.obj, []);
      }
      m.noticesFor.get(a.obj).push(a.notice);
    }

    buildCalendar(m);
    m.templates = new Map();
    m.stopIndex = null;
    m.issues = buildIssues(m, c);
    m.buildMs = Math.round(performance.now() - t0);
    return m;
  };

  // ---------- calendar ----------
  // A journey runs on day d when an available AvailabilityCondition has bit '1' for d (and no unavailable one does).
  // Without validityConditions the DayTypes decide: a DayType's days are its DayTypeAssignments (dates or operating
  // periods); a DayType without assignments uses its DaysOfWeek over the frame validity.

  function buildCalendar(m) {
    const J = m.J;
    let d0 = Infinity;
    let d1 = -Infinity;
    const extend = (a, b) => {
      if (isFinite(a)) {
        d0 = Math.min(d0, a);
        d1 = Math.max(d1, isFinite(b) ? b : a);
      }
    };
    for (const ac of m.acs.values()) {
      ac.d0 = NX.dayNum(ac.from);
      ac.d1 = NX.dayNum(ac.to);
      if (!isFinite(ac.d1) && isFinite(ac.d0)) {
        ac.d1 = ac.d0 + ac.bits.length - 1;
      }
      extend(ac.d0, ac.d1);
    }
    for (const a of m.dtas) {
      if (a.date) {
        extend(NX.dayNum(a.date), NX.dayNum(a.date));
      }
    }
    for (const p of m.opPeriods.values()) {
      p.d0 = NX.dayNum(p.from || (m.opDays.get(p.fromDay) || {}).date);
      p.d1 = NX.dayNum(p.to || (m.opDays.get(p.toDay) || {}).date);
      extend(p.d0, p.d1);
    }
    for (const x of m.dsjs) {
      const od = m.opDays.get(x.day);
      if (od) {
        extend(NX.dayNum(od.date), NX.dayNum(od.date));
      }
    }
    let f0 = Infinity;
    let f1 = -Infinity;
    for (const f of m.frames) {
      const a = NX.dayNum(f.from);
      const b = NX.dayNum(f.to);
      if (isFinite(a)) {
        f0 = Math.min(f0, a);
      }
      if (isFinite(b)) {
        f1 = Math.max(f1, b);
      }
    }
    if (!isFinite(d0)) {
      d0 = f0;
      d1 = f1;
    }
    if (!isFinite(d0)) {
      d0 = d1 = Math.floor(Date.now() / 86400000);
    }
    // Open-ended validity (a FromDate without ToDate, as in stop place exports).
    if (!isFinite(d1) || d1 < d0) {
      d1 = d0;
    }
    if (d1 - d0 > 1500) {
      d1 = d0 + 1500;
      m.clipped = true;
    }
    m.d0 = d0;
    m.d1 = d1;
    const len = d1 - d0 + 1;
    m.frameD0 = isFinite(f0) ? f0 : d0;
    m.frameD1 = isFinite(f1) ? f1 : d1;

    // Days per DayType.
    const dtDays = new Map();
    const assigned = new Map();
    for (const a of m.dtas) {
      if (!assigned.has(a.dt)) {
        assigned.set(a.dt, []);
      }
      assigned.get(a.dt).push(a);
    }
    m.dtAssigned = assigned;
    function daysOfDayType(id) {
      if (dtDays.has(id)) {
        return dtDays.get(id);
      }
      const bm = new Uint8Array(len);
      const dt = m.dayTypes.get(id);
      const asg = assigned.get(id);
      if (asg && asg.length) {
        for (const a of asg) {
          const val = a.avail ? 1 : 0;
          if (a.date) {
            const k = NX.dayNum(a.date) - d0;
            if (k >= 0 && k < len) {
              bm[k] = val;
            }
          } else if (a.period && m.opPeriods.has(a.period)) {
            const p = m.opPeriods.get(a.period);
            for (let d = p.d0; d <= p.d1; d++) {
              const k = d - d0;
              const bit = p.bits ? p.bits[d - p.d0] === '1' : true;
              if (bit && k >= 0 && k < len && (!dt || !dt.dow || dt.dow.includes(NX.dayDow(d)))) {
                bm[k] = val;
              }
            }
          } else if (a.day && m.opDays.has(a.day)) {
            const k = NX.dayNum(m.opDays.get(a.day).date) - d0;
            if (k >= 0 && k < len) {
              bm[k] = val;
            }
          }
        }
      } else if (dt && dt.dow) {
        for (let d = Math.max(d0, m.frameD0); d <= Math.min(d1, m.frameD1); d++) {
          if (dt.dow.includes(NX.dayDow(d))) {
            bm[d - d0] = 1;
          }
        }
      }
      dtDays.set(id, bm);
      return bm;
    }
    m.daysOfDayType = daysOfDayType;

    // Calendar keys shared by journeys with the same conditions (interned while collecting).
    const cals = m.calList;
    J.cal = Int32Array.from(J.cal);

    // Nordic profile: a journey without validityConditions or dayTypes runs on the OperatingDays of its
    // DatedServiceJourneys. Journeys with the same days share a calendar.
    if (m.dsjs.length) {
      const bySj = new Map();
      for (const x of m.dsjs) {
        if (!bySj.has(x.sj)) {
          bySj.set(x.sj, { run: new Set(), all: 0 });
        }
        const e = bySj.get(x.sj);
        e.all++;
        if (x.run) {
          e.run.add(x.day);
        }
      }
      const keys = new Map();
      for (let i = 0; i < J.id.length; i++) {
        const e = bySj.get(J.id[i]);
        const old = cals[J.cal[i]];
        if (!e || old.acs.length || old.dts.length) {
          continue;
        }
        const ops = [...e.run].sort();
        const key = 'dated|' + ops.join(' ');
        let k = keys.get(key);
        if (k === undefined) {
          k = cals.length;
          keys.set(key, k);
          cals.push({ key, acs: [], dts: [], ops, n: 0 });
        }
        old.n--;
        cals[k].n++;
        cals[k].dated = (cals[k].dated || 0) + e.all;
        J.cal[i] = k;
      }
    }
    for (const cal of cals) {
      const bm = new Uint8Array(len);
      if (cal.acs.length) {
        cal.source = 'ac';
        for (const pass of [true, false]) {
          for (const id of cal.acs) {
            const ac = m.acs.get(id);
            if (!ac || ac.avail !== pass || !isFinite(ac.d0)) {
              continue;
            }
            for (let k = 0; k < ac.bits.length; k++) {
              const d = ac.d0 + k - d0;
              if (d >= 0 && d < len && ac.bits[k] === '1') {
                bm[d] = pass ? 1 : 0;
              }
            }
          }
        }
      } else if (cal.dts.length) {
        cal.source = 'daytype';
        for (const id of cal.dts) {
          const l = daysOfDayType(id);
          for (let k = 0; k < len; k++) {
            bm[k] |= l[k];
          }
        }
      } else if (cal.ops) {
        cal.source = 'dated';
        for (const id of cal.ops) {
          const od = m.opDays.get(id);
          const k = od ? NX.dayNum(od.date) - d0 : -1;
          if (k >= 0 && k < len) {
            bm[k] = 1;
          }
        }
      } else {
        cal.source = 'none';
      }
      cal.bm = bm;
      let days = 0;
      for (let k = 0; k < len; k++) {
        days += bm[k];
      }
      cal.days = days;
    }
    m.cals = cals;

    // Journeys per day (service journeys only).
    m.dayCounts = new Int32Array(len);
    m.dayDead = new Int32Array(len);
    const svc = new Int32Array(cals.length);
    const dead = new Int32Array(cals.length);
    for (let i = 0; i < J.id.length; i++) {
      if (J.kind[i]) {
        dead[J.cal[i]]++;
      } else {
        svc[J.cal[i]]++;
      }
    }
    for (let k = 0; k < cals.length; k++) {
      const bm = cals[k].bm;
      if (!svc[k] && !dead[k]) {
        continue;
      }
      for (let d = 0; d < len; d++) {
        if (bm[d]) {
          m.dayCounts[d] += svc[k];
          m.dayDead[d] += dead[k];
        }
      }
    }
    // Days with service (the calendar view and default date use these).
    m.first = -1;
    m.last = -1;
    for (let d = 0; d < len; d++) {
      if (m.dayCounts[d] || m.dayDead[d]) {
        if (m.first < 0) {
          m.first = d0 + d;
        }
        m.last = d0 + d;
      }
    }
    if (m.first < 0) {
      m.first = m.frameD0;
      m.last = m.frameD1;
    }
  }

  NX.runsOn = function (m, i, iso) {
    const k = NX.dayNum(iso) - m.d0;
    return k >= 0 && k < m.cals[0 + m.J.cal[i]].bm.length ? m.cals[m.J.cal[i]].bm[k] === 1 : false;
  };

  NX.journeyDays = function (m, i) {
    const bm = m.cals[m.J.cal[i]].bm;
    const out = [];
    for (let k = 0; k < bm.length; k++) {
      if (bm[k]) {
        out.push(NX.dayIso(m.d0 + k));
      }
    }
    return out;
  };

  // Journey indices running on a date (optionally limited to a list of candidates).
  NX.journeysOn = function (m, iso, candidates, includeDead) {
    const k = NX.dayNum(iso) - m.d0;
    const out = [];
    if (k < 0 || k > m.d1 - m.d0) {
      return out;
    }
    const J = m.J;
    const run = (i) => m.cals[J.cal[i]].bm[k] === 1 && (includeDead || !J.kind[i]);
    if (candidates) {
      for (const i of candidates) {
        if (run(i)) {
          out.push(i);
        }
      }
    } else {
      for (let i = 0; i < J.id.length; i++) {
        if (run(i)) {
          out.push(i);
        }
      }
    }
    return out;
  };

  // ---------- passing times ----------
  // From the pattern and TimeDemandType: departure at point i+1 = departure at i + run time of the onward
  // TimingLink of i; departure = arrival + wait time at that point. The journey's DepartureTime is the departure
  // at the first point.

  NX.template = function (m, patId, tdtId) {
    const key = patId + '|' + tdtId;
    let t = m.templates.get(key);
    if (t) {
      return t;
    }
    const p = m.patterns.get(patId);
    const tdt = m.tdts.get(tdtId);
    t = { arr: [], dep: [], missing: [], ok: !!(p && tdt), total: 0 };
    if (p && tdt) {
      let dep = 0;
      for (let k = 0; k < p.pts.length; k++) {
        const pt = p.pts[k];
        let arr;
        if (k === 0) {
          arr = 0;
          const w = tdt.wait.get(pt.ref);
          dep = 0;
          if (isFinite(w) && w > 0) {
            arr = -w;
          }
        } else {
          const prev = p.pts[k - 1];
          const run = tdt.run.get(prev.link);
          if (run === undefined || !isFinite(run) || dep === null) {
            if (dep !== null) {
              t.missing.push(prev.link || '(no OnwardTimingLinkRef)');
            }
            dep = null;
            arr = null;
          } else {
            arr = dep + run;
            const w = tdt.wait.get(pt.ref);
            dep = arr + (isFinite(w) ? w : 0);
          }
        }
        t.arr.push(k === 0 ? (arr < 0 ? arr : null) : arr);
        t.dep.push(k === p.pts.length - 1 ? null : dep);
        if (k === p.pts.length - 1) {
          t.total = arr === null ? NaN : arr;
        }
      }
      if (t.missing.length) {
        t.ok = false;
      }
    }
    m.templates.set(key, t);
    return t;
  };

  // Passing times of journey i: [{pt, arr, dep}] aligned with the pattern points (times in seconds of day).
  NX.passes = function (m, i) {
    const J = m.J;
    const p = m.patterns.get(J.pat[i]);
    if (!p) {
      return [];
    }
    if (J.pt[i]) {
      const by = new Map(J.pt[i].map((x) => [x.sp, x]));
      return p.pts.map((pt, k) => {
        const x = by.get(pt.id);
        return { pt, k, arr: x && x.arr >= 0 ? x.arr : null, dep: x && x.dep >= 0 ? x.dep : null };
      });
    }
    const t = NX.template(m, J.pat[i], J.tdt[i]);
    const d = J.dep[i];
    return p.pts.map((pt, k) => ({
      pt,
      k,
      arr: t.arr[k] === null || t.arr[k] === undefined || d < 0 ? (k === 0 && d >= 0 ? null : null) : d + t.arr[k],
      dep: t.dep[k] === null || t.dep[k] === undefined || d < 0 ? null : d + t.dep[k],
    }));
  };

  NX.journeyEnd = function (m, i) {
    const J = m.J;
    if (J.pt[i]) {
      const last = J.pt[i][J.pt[i].length - 1];
      return last ? (last.arr >= 0 ? last.arr : last.dep) : -1;
    }
    const t = NX.template(m, J.pat[i], J.tdt[i]);
    return J.dep[i] >= 0 && isFinite(t.total) ? J.dep[i] + t.total : -1;
  };

  // Stop point -> [{pat, k}] index (built on first use).
  NX.stopIndex = function (m) {
    if (m.stopIndex) {
      return m.stopIndex;
    }
    const idx = new Map();
    for (const p of m.patterns.values()) {
      p.pts.forEach((pt, k) => {
        if (!idx.has(pt.ref)) {
          idx.set(pt.ref, []);
        }
        idx.get(pt.ref).push({ pat: p.id, k });
      });
    }
    m.stopIndex = idx;
    return idx;
  };

  NX.point = function (m, ref) {
    return m.ssps.get(ref) || m.tps.get(ref) || null;
  };

  // Shape of a pattern as [[lat, lon], ...]: RouteLinks of its Route, else TimingLink shapes, else stop points.
  NX.patternShape = function (m, p) {
    const out = [];
    const r = m.routes.get(p.route);
    if (r) {
      for (const pt of r.pts) {
        const l = m.rlinks.get(pt.link);
        if (l && l.shape) {
          for (let k = 0; k + 1 < l.shape.length; k += 2) {
            if (isFinite(l.shape[k])) {
              out.push([l.shape[k], l.shape[k + 1]]);
            }
          }
        }
      }
      if (out.length > 1) {
        return out;
      }
    }
    for (const pt of p.pts) {
      const l = m.tlinks.get(pt.link);
      if (l && l.shape) {
        for (let k = 0; k + 1 < l.shape.length; k += 2) {
          out.push([l.shape[k], l.shape[k + 1]]);
        }
      }
    }
    if (out.length > 1) {
      return out;
    }
    for (const pt of p.pts) {
      const s = NX.point(m, pt.ref);
      if (s && isFinite(s.lat)) {
        out.push([s.lat, s.lon]);
      }
    }
    return out;
  };

  // ---------- reading issues ----------
  // Only problems that change what the viewer can show (no profile or schematron validation).

  function buildIssues(m, c) {
    const issues = [];
    const J = m.J;
    function add(severity, title, examples, count) {
      if (!count) {
        return;
      }
      issues.push({ severity, title, examples: examples.slice(0, 12), count });
    }
    function collect(severity, title, fn) {
      const ex = [];
      let count = 0;
      fn((s) => {
        count++;
        if (ex.length < 12) {
          ex.push(s);
        }
      });
      add(severity, title, ex, count);
    }

    if (!J.id.length && !m.stopPlaces.size) {
      add('warn', 'No ServiceJourneys or StopPlaces found. Is this a NeTEx PublicationDelivery?', [], 1);
    }
    add('warn', 'Ids defined more than once for the same element type; the last definition is used', c.dupIds, c.dupIds.length);

    collect('error', 'Journeys whose journey pattern is not in the files (no passing times shown)', (push) => {
      for (let i = 0; i < J.id.length; i++) {
        if (!m.patterns.has(J.pat[i]) && !J.pt[i]) {
          push(J.id[i] + ' → ' + (J.pat[i] || '(none)'));
        }
      }
    });
    collect('error', 'Journeys whose TimeDemandType is not in the files (no passing times shown)', (push) => {
      for (let i = 0; i < J.id.length; i++) {
        if (!J.pt[i] && J.tdt[i] && !m.tdts.has(J.tdt[i])) {
          push(J.id[i] + ' → ' + J.tdt[i]);
        }
      }
    });
    collect('error', 'Journeys without a TimeDemandTypeRef or passingTimes (no passing times shown)', (push) => {
      for (let i = 0; i < J.id.length; i++) {
        if (!J.pt[i] && !J.tdt[i]) {
          push(J.id[i]);
        }
      }
    });
    collect('warn', 'Passing times incomplete: a TimeDemandType has no run time for a link of the pattern', (push) => {
      const seen = new Set();
      for (let i = 0; i < J.id.length; i++) {
        const key = J.pat[i] + '|' + J.tdt[i];
        if (J.pt[i] || seen.has(key) || !m.patterns.has(J.pat[i]) || !m.tdts.has(J.tdt[i])) {
          continue;
        }
        seen.add(key);
        const t = NX.template(m, J.pat[i], J.tdt[i]);
        if (t.missing.length) {
          push(J.tdt[i] + ' on ' + J.pat[i] + ': ' + t.missing.slice(0, 3).join(', '));
        }
      }
    });
    collect('warn', 'Calendar incomplete: AvailabilityConditions referenced but not in the files', (push) => {
      for (const cal of m.cals) {
        for (const a of cal.acs) {
          if (!m.acs.has(a)) {
            push(cal.n + ' journeys → ' + a);
          }
        }
      }
    });
    collect('warn', 'Calendar incomplete: DayTypes referenced but not in the files', (push) => {
      const seen = new Set();
      for (const cal of m.cals) {
        for (const d of cal.dts) {
          if (!m.dayTypes.has(d) && !seen.has(d)) {
            seen.add(d);
            push(cal.n + ' journeys → ' + d);
          }
        }
      }
    });
    collect('info', 'Journeys that run on no day, so they do not appear on any date', (push) => {
      for (const cal of m.cals) {
        if (!cal.days && cal.n > 0) {
          push(cal.n + ' journeys with ' + (cal.ops ? 'only cancelled or replaced DatedServiceJourneys' : (cal.acs.join(', ') || '(no validityConditions)') + (cal.dts.length ? ' / ' + cal.dts.join(', ') : '')));
        }
      }
    });
    collect('info', 'Journeys without validityConditions or dayTypes; shown on every day of the frame', (push) => {
      for (const cal of m.cals) {
        if (cal.source === 'none' && cal.n > 0) {
          push(cal.n + ' journeys');
        }
      }
    });
    collect('warn', 'Journeys not listed under a line (no LineRef, and no Route or RouteView with a LineRef)', (push) => {
      for (let i = 0; i < J.id.length; i++) {
        if (!J.kind[i] && !m.lines.has(J.lineId[i])) {
          push(J.id[i] + (J.lineId[i] ? ' → ' + J.lineId[i] : ''));
        }
      }
    });
    collect('warn', 'Journey patterns with stop or timing points that are not in the files', (push) => {
      for (const p of m.patterns.values()) {
        for (const pt of p.pts) {
          if (!NX.point(m, pt.ref)) {
            push(p.id + ' → ' + (pt.ref || '(none)'));
          }
        }
      }
    });
    collect('info', 'Stop points without coordinates (not on the maps)', (push) => {
      for (const s of m.ssps.values()) {
        if (!isFinite(s.lat)) {
          push(s.id + ' ' + s.name);
        }
      }
    });
    if (m.quays.size && m.psa.size) {
      collect('info', 'Quays referenced by PassengerStopAssignments but not in the loaded CHB (EPIAP) stop places file', (push) => {
        for (const [ssp, a] of m.psa) {
          if (a.quay && !m.quays.has(a.quay)) {
            push(ssp + ' → ' + a.quay);
          }
        }
      });
    } else if ([...m.psa.values()].some((a) => a.quay || (a.stopPlace && !m.stopPlaces.has(a.stopPlace)))) {
      // Only when something is left unresolved: the French (SNCF) export assigns stop places from the same file.
      add('info', 'Quays are referenced but no stop places file is loaded. Add the national stop places export to resolve them (for the Netherlands the CHB (EPIAP) export, NeTEx_DOVA_epiap_*.xml.gz; for Norway the NSR export).', [], 1);
    }
    if (m.clipped) {
      add('info', 'The calendar spans more than 1500 days; only the first 1500 are used.', [], 1);
    }

    const order = { error: 0, warn: 1, info: 2 };
    issues.sort((a, b) => order[a.severity] - order[b.severity] || b.count - a.count);
    return issues;
  }
})(typeof window !== 'undefined' ? window : globalThis);
