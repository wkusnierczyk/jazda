# Vision

The promise: a whole Swiss public transport trip, transfers included, run from the wrist without taking the phone out. The watch answers three questions at a glance: am I on time, where am I, and what do I do next.

## Moments of a trip

A trip passes through five moments, and each needs a different answer:

| Moment | Question on the wrist | Example answer |
| --- | --- | --- |
| Before | When do I leave, and is my train on time? | Leave in 8 min. Pl. 7, 14:32 +2' |
| Riding | Where am I, and when do I arrive? | Next Olten 14:58. Arrive Bern 15:28 |
| Transfer | Will I make it, and where do I go? | Pl. 4 → Pl. 11, 6 min, holds |
| Disrupted | What now? | Connection lost. Next: IC 61 15:04, Pl. 9 |
| Arrived | Done. | Arrived 15:31, +3' |

## Priorities

1. **Transfer-risk alerts** that arrive in time to act. This is the feature that saves a trip.
2. **Glanceable state** on the watch face: the next action and its time.
3. **Ride progress** with next stop and ETA. Enjoyable, rarely decisive.
4. **Station guidance**: platform, sector, which end of the platform to wait at.

## Ideas adopted

- **Personal walking pace.** Transfer margins and the "leave in" countdown use how fast the user walks.
- **Transfer reliability.** Each transfer shows on how many recent days it actually held, from historical arrival data.
- **Honest live data.** Where an operator publishes no real-time data, the leg says "timetable only" instead of implying punctuality, and the age of the data is always visible.
- **Formation.** One line on the watch: the sector to wait in and where first class stops.

## Scope

All Swiss public transport (trains, buses, trams, boats, mountain railways), because the open data covers every operator, not only SBB. Cross-border legs show the Swiss part and a "timetable only" note beyond.

Out of scope: trip discovery features such as day-out planners, reachability maps and games. Jazda optimises living through a trip, not finding one.
