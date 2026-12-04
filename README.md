# NeTEx Viewer

A browser-based viewer for NeTEx timetable and stop exports, aimed at the Dutch NeTEx-NL (BISON) deliveries published on NDOV. Everything runs client-side: files are read in your browser and nothing is uploaded.

Live: https://joelhaasnoot.github.io/netex-viewer/

## Large files: streaming, no WASM

National NeTEx files are big. The Arriva file used for testing is 16.7 MB gzipped and 634 MB of XML. Its size rules out the usual approaches:

- It is larger than the longest string a JavaScript engine allows (about 512 MB).
- A DOM for it would take several GB.

So the viewer never holds a whole document:

- **Decompression.** `.xml.gz` goes through the browser's built-in `DecompressionStream('gzip')`. For `.zip`, the zip's central directory is read with `Blob.slice`, and each entry is inflated with `DecompressionStream('deflate-raw')`. No libraries are needed for this.
- **Parsing.** A byte-level tag scanner (`js/xml.js`) walks the stream chunk by chunk. Element names are cached, and attributes and text are only decoded inside elements the viewer keeps.
- **Collecting.** The elements it needs (ServiceJourney, ServiceJourneyPattern, TimeDemandType, ScheduledStopPoint, …) are captured as small trees while streaming. Each is turned into a compact record and dropped.
- **Raw XML.** To show the raw XML of an element, or examples of any element type, the file is streamed again and scanning stops at the match.

Measured in Chrome on an M-series Mac:

| File | Gzipped | XML | Load | Heap after load |
|---|---|---|---|---|
| ARR NL timetable + CHB (EPIAP) stop places | 16.7 + 3.3 MB | 634 + 88 MB | 9.1 s | ~200 MB |
| WSF ferry | 54 kB | 54 kB | < 0.1 s | — |
| Belgium: STIB/MIVB (zip, 90 files) | 19 MB | 0.9 GB | ~8 s | ~165 MB |
| Belgium: NMBS/SNCB (zip, 930 files) | 31 MB | 1.4 GB | under 40 s | ~310 MB |
| Belgium: De Lijn (zip, 2,061 files) | 169 MB | 10.4 GB | ~110 s | ~740 MB (peak ~2.3 GB while reading) |
| France: SNCF TGV, Intercités and TER (zip, 1 file) | 33 MB | 660 MB | ~16 s | — |
| Switzerland: shared files + SBB IC/IR and Biel (8 of 525 files) | 10 MB | 357 MB | ~8 s | — |
| Germany: BVG U-Bahn + DB Fernverkehr (77 of 30,395 files) | 20 MB | 740 MB | ~9 s | — |
| Norway: Ruter (Oslo) + NSR stop places | 101 + 38 MB | 1.35 + 0.4 GB | ~40 s | ~200 MB |
| Finland: rail (Fintraffic) | 1.7 MB | 42 MB | ~3 s | — |

Finding one element's raw XML again takes 1–2 s; searching all elements of one type takes about 4 s.

## Loading from NDOV Loket

The landing page lists the folders of https://data.ndovloket.nl/netex/.

- **Picking files:** pick a folder, tick one or more files and press Load. Files are grouped by carrier and show the newest version; older versions are behind a checkbox.
- **Stop places:** the latest CHB (EPIAP) stop places file is added unless you untick it.
- **Downloading:** the files are downloaded into memory and then read in the same way as dropped files.
- **Shareable links:** the address then carries `?src=<url>,<url>`, so the view can be shared or reloaded. `?src=` takes any URL the browser may fetch.

The browser can only read the listing and the files if data.ndovloket.nl sends a CORS header (`Access-Control-Allow-Origin: *`). Without it the picker says so and links to the folder, so you can download a file and drop it.

To try the picker locally against a CORS proxy, add `?ndovbase=http://127.0.0.1:8419/netex/`. This works only on localhost.

## Running locally

Serve the folder and open http://localhost:8418:

```bash
python3 -m http.server 8418
```

Files you put in `input/` show up as sample buttons, read from the folder listing (or the `SAMPLES` list in `js/app.js` when the server gives no listing). `?src=input/a.xml.gz,input/b.xml.gz` loads files straight away. The `input/` folder is not part of the repository.

## What it reads

- **Timetables**: Line/FlexibleLine, Route, RouteLink, ServiceJourneyPattern, DeadRunJourneyPattern, TimingLink, TimeDemandType, ServiceJourney, DeadRun, Block, DestinationDisplay, Notice, VehicleType, Operator, Authority.
- **Passing times**:
  - From the pattern and its TimeDemandType: the departure at the next point is the departure here plus the JourneyRunTime of the onward TimingLink, and departure = arrival + JourneyWaitTime.
  - When a journey has `passingTimes` (TimetabledPassingTime), those are used instead.
- **Calendar**:
  - A journey runs on a day when one of its AvailabilityConditions (IsAvailable true) has a `1` for that day in `ValidDayBits`, counted from FromDate.
  - Without validityConditions, its DayTypes decide. Each DayType contributes its DayTypeAssignments (dates, UicOperatingPeriods or OperatingDays); a DayType without assignments uses its DaysOfWeek over the frame validity.
  - Without either, it runs on the OperatingDays of its DatedServiceJourneys (Nordic profile), except those with ServiceAlteration `cancellation` or `replaced`.
- **Stops**: ScheduledStopPoint, TimingPoint, StopArea and PassengerStopAssignment. StopPlace and Quay come from the CHB (EPIAP) export: the NeTEx export of the CHB that DOVA publishes (`NeTEx_DOVA_epiap_*.xml.gz`). Load it together with the timetable to resolve QuayRefs, or on its own to browse stop places. The CHB's own `ExportCHB_*.xml` and `PassengerStopAssignmentExportCHB_*.xml` are not NeTEx and are not read.
- **Other profiles**:
  - **Italy (EPIP)**: the Trenitalia and FlixBus exports. The journey pattern names its line in a `RouteView`, and a line's operator may be under `additionalOperators`.
  - **Belgium**: the enRoute zips of STIB/MIVB, NMBS/SNCB, TEC and De Lijn, each a `stops.xml`, a `common.xml` and one file per line.
    - Stop points have no name or position of their own; they take them from the quay in their PassengerStopAssignment, which these files put in `StopPlaceRef`.
    - Lines are numbered by `ShortName`.
    - Calendar dates are UTC (`2026-11-29T23:00:00Z` is 30 November in Brussels), so dateTimes with a zone are rounded to the nearest day.
    - The ids run to several hundred characters, so repeated references are stored once.
    - The national Stop Place Register (`spr-stopplaces.zip`) loads as stop places only.
  - **France (NeTEx-FR)**: the exports listed on [transport.data.gouv.fr](https://transport.data.gouv.fr/datasets?format=NeTEx).
    - SNCF's national file ([export-opendata-sncf-netex.zip](https://eu.ftp.opendatasoft.com/sncf/plandata/export-opendata-sncf-netex.zip)) puts its stop places in the same file and assigns stop points to them with `StopPlaceRef`.
    - The Qommute exports (such as the ZOU! trains) use the Belgian layout, but their DayTypeAssignments have no date, so their journeys run on no day.
  - **Switzerland**: the national timetable on [opentransportdata.swiss](https://data.opentransportdata.swiss/en/dataset/timetablenetex_2026), one zip per timetable year.
    - The zip holds shared RESOURCE, SITE, SERVICE, SERVICECALENDAR and COMMON files and 518 TIMETABLE files, one or more per operator; `Workflow/…_README.csv` says which lines are in which file.
    - All of it is about 40 GB of XML, too much for a browser tab: load the shared files (COMMON, with only connections, can be left out) with the TIMETABLE files you want.
    - Journeys list their stops as `calls`, without a journey pattern. Journeys of a line with the same stops share a pattern made from their calls, and the call times are their passing times.
    - Stop points are platforms, so a journey that uses another platform gets its own pattern: SBB's IC8 has 950 patterns for 1,759 journeys.
  - **Germany (EPIP)**: the national DELFI timetable, listed on [opendata-oepnv.de](https://www.opendata-oepnv.de/ht/de/organisation/delfi/startseite) behind a login; the file itself (`https://www.opendata-oepnv.de/fileadmin/datasets/delfi/<yyyymmdd>_fahrplaene_gesamtdeutschland.zip`) downloads without one.
    - The zip is 2.1 GB and holds about 82 GB of XML: one self-contained file per line, in a folder per operator (`BVG_BVG_U/`, `DBDB_80____/` for DB Fernverkehr, …). Load the folders you want.
    - Each line file repeats the stops it uses, so loading several gives many "ids defined more than once" warnings.
    - The train or trip number is only in the keyList (`TripNr`, zero-padded); it is used as the journey number.
  - **Nordic profile**: Norway, Finland and Sweden.
    - Norway: Entur publishes one zip per operator and a national one (`rb_<code>-aggregated-netex.zip`, listed at `https://storage.googleapis.com/storage/v1/b/marduk-production/o?prefix=outbound/netex/`), plus the NSR stop places (`https://storage.googleapis.com/marduk-production/tiamat/Current_latest.zip`). Load the stop places with a timetable to resolve its quays.
    - Finland: Fintraffic's rail timetable, `https://rata.digitraffic.fi/api/v1/netex/FTR-netex.zip` (CORS allowed). Its quays are in the Finnish stop register (`FSR:Quay:…`), which is not in the zip, so stops have no position.
    - Sweden: Trafiklab's NeTEx needs an API key.
    - Each operator has a `_<code>_shared_data.xml` and one file per line.
    - Journeys have no DepartureTime: the first passing time is used. The train number is a PrivateCode without a type; one that is a number is used as the journey number.
- **Coordinates**: RD (EPSG:28992) is converted to WGS84. WGS84 positions are also accepted.

## Views

- **Overview**: files and load times, frames, organisations, lines by mode, element counts.
- **Lines** → **line**:
  - journey patterns, including dead runs if you want them;
  - a map of the RouteLink geometry;
  - a timetable grid of the selected pattern on the selected date, optionally with timing points;
  - the pattern's points with timing links, distances and quays.
- **Journey**: passing times with run and wait times, validity and day types, operating days, the block with its other journeys, the vehicle type, and a map.
- **Stops** → **stop**:
  - scheduled stop points, timing points and stop places;
  - on a stop page, the journeys passing on the selected date, and its quay and stop place;
  - on a stop place page, the journeys passing any of its quays on the selected date. Where there is no DestinationDisplay, the destination is the last stop.
- **Calendar**: service journeys per day; click a day to select it. Also lists the AvailabilityConditions and DayTypes.
- **Map**: all stop points or stop places, optionally with every RouteLink.
- **Elements**: every element name with its count. Pick one to stream the files and show examples, optionally filtered by text. Any `ref` in the XML links to the referenced element.
- **Issues**: only problems that change what the viewer can show. Examples are references to patterns, TimeDemandTypes, calendars or stops that are not in the loaded files, missing run times, stop points without coordinates, and quays when no stop places file is loaded. The viewer does not validate against the NeTEx-NL profile or its schematron rules.

## Notes on the data

- **Calendar source.** The calendar uses the AvailabilityConditions, because the profile treats them as leading. The DayTypes are only used for journeys without validityConditions.

## Code

- `js/xml.js`: streaming scanner, zip/gzip input, raw-XML search.
- `js/model.js`: collector, model, calendar, passing times, reading issues.
- `js/app.js`: hash router and views.

## Libraries

- [Leaflet](https://leafletjs.com/) 1.9.4, from cdnjs.
- [MapLibre GL JS](https://maplibre.org/) 5.9.0 and maplibre-gl-leaflet 0.1.3, from jsDelivr.

Map tiles are from [OpenFreeMap](https://openfreemap.org/), with an OpenStreetMap raster fallback.

See also the sibling [KV1 Viewer](https://github.com/joelhaasnoot/kv1-viewer).

## License

MIT, see [LICENSE](LICENSE).
