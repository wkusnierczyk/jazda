# Trip timeline model

Every tier renders one object, the trip timeline, at a different fidelity. The backend keeps it true, the phone edits it, the watch app shows all of it, the face shows one line of it.

The timeline is a list of legs (ride, walk, transfer), each with its stops and two clocks: planned and expected. The watch derives everything else locally (current phase, progress, next stop, transfer margin), so it only needs new data when an expected time changes.

```json
{
  "tripId": "t_8f2c",
  "rev": 14,
  "fetchedAt": 1765810200,
  "realtime": true,
  "legs": [
    {"kind": "walk", "to": "Zürich HB", "min": 9},
    {"kind": "ride", "line": "IC 8", "dir": "Brig",
     "stops": [
       {"n": "Zürich HB", "pl": "7", "dep": [1765812720, 1765812840], "lat": 47.378, "lon": 8.540},
       {"n": "Olten", "arr": [1765814880, 1765815000]},
       {"n": "Bern", "pl": "4", "arr": [1765816680, 1765816800]}
     ]},
    {"kind": "transfer", "at": "Bern", "fromPl": "4", "toPl": "11", "marginMin": 6, "heldPct": 94},
    {"kind": "ride", "line": "RE", "dir": "Thun", "stops": []}
  ]
}
```

Sample values; the times are invented.

## Fields

- Times are `[planned, expected]` pairs in Unix seconds.
- `realtime: false` means the operator publishes no live data for that leg, and the UI must say so rather than imply punctuality.
- `heldPct` is how often this transfer held over recent days, from historical arrival data.
- The full timeline is sent once; later fetches send only stops whose expected time changed, keyed by `rev`.

## Phase

Phase is a pure function of the timeline and the clock:

| Condition | Phase |
| --- | --- |
| Before the first departure | Before |
| Inside a ride leg | Riding |
| Between an arrival and the next departure | Transfer |
| A leg whose margin went negative, or a cancellation | Disrupted |
| After the last arrival | Arrived |

GPS only refines progress inside a ride leg.
