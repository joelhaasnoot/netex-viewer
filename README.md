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
| ARR NL timetable + DOVA stop places | 16.7 + 3.3 MB | 634 + 88 MB | 9.1 s | ~200 MB |
| WSF ferry | 54 kB | 54 kB | < 0.1 s | — |

Finding one element's raw XML again takes 1–2 s; searching all elements of one type takes about 4 s.

## Running locally

Serve the folder and open http://localhost:8418:

```bash
python3 -m http.server 8418
```

Files you put in `input/` show up as sample buttons (the list is in `js/app.js`, `SAMPLES`). `?src=input/a.xml.gz,input/b.xml.gz` loads files straight away. The `input/` folder is not part of the repository.

## What it reads

- **Timetables**: Line/FlexibleLine, Route, RouteLink, ServiceJourneyPattern, DeadRunJourneyPattern, TimingLink, TimeDemandType, ServiceJourney, DeadRun, Block, DestinationDisplay, Notice, VehicleType, Operator, Authority.
- **Passing times**:
  - From the pattern and its TimeDemandType: the departure at the next point is the departure here plus the JourneyRunTime of the onward TimingLink, and departure = arrival + JourneyWaitTime.
  - When a journey has `passingTimes` (TimetabledPassingTime), those are used instead.
- **Calendar**:
  - A journey runs on a day when one of its AvailabilityConditions (IsAvailable true) has a `1` for that day in `ValidDayBits`, counted from FromDate.
  - Without validityConditions, its DayTypes decide. Each DayType contributes its DayTypeAssignments (dates, UicOperatingPeriods or OperatingDays); a DayType without assignments uses its DaysOfWeek over the frame validity.
- **Stops**: ScheduledStopPoint, TimingPoint, StopArea and PassengerStopAssignment. StopPlace and Quay come from a stop places export (CHB/DOVA). Load it together with the timetable to resolve QuayRefs.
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
  - on a stop page, the journeys passing on the selected date, and its quay and stop place.
- **Calendar**: service journeys per day; click a day to select it. Also lists the AvailabilityConditions and DayTypes.
- **Map**: all stop points or stop places, optionally with every RouteLink.
- **Elements**: every element name with its count. Pick one to stream the files and show examples, optionally filtered by text. Any `ref` in the XML links to the referenced element.
- **Checks**: referential integrity and NeTEx-NL profile rules. Rule letters follow the BISON schematron in `NeTEx-NL/sch/DRG`:
  - ValidDayBits length (AvailabilityCondition B)
  - dayTypes against validityConditions (ServiceJourney B)
  - JourneyNumber present (C)
  - journey numbers unique per line and day (D)
  - overlapping AvailabilityConditions (E)
  - onward timing links required, and running from this point to the next
  - first point is a wait point
  - boarding and alighting present
  - one PassengerStopAssignment per stop point
  - missing run times
  - wait times between 0 and 24 hours

## Notes on the data

- **dayTypes against validityConditions.** In the ARR file, journeys reference a weekday DayType *and* a vehicle-schedule DayType with dated assignments. Within the AvailabilityCondition's period, their intersection usually matches the ValidDayBits; their union does not. The check accepts either.
- **Calendar source.** The calendar uses the AvailabilityConditions, because the profile treats them as leading.

## Code

- `js/xml.js`: streaming scanner, zip/gzip input, raw-XML search.
- `js/model.js`: collector, model, calendar, passing times, checks.
- `js/app.js`: hash router and views.

## Libraries

- [Leaflet](https://leafletjs.com/) 1.9.4, from cdnjs.
- [MapLibre GL JS](https://maplibre.org/) 5.9.0 and maplibre-gl-leaflet 0.1.3, from jsDelivr.

Map tiles are from [OpenFreeMap](https://openfreemap.org/), with an OpenStreetMap raster fallback.

See also the sibling [KV1 Viewer](https://github.com/joelhaasnoot/kv1-viewer).

## License

MIT, see [LICENSE](LICENSE).
