import { OjpFormatError } from "./trips";
import { at, child, children, textAt, type XmlElement } from "./xml";

// The stops of an OJP 2.0 answer to a `LocationInformationRequest`, for the companion's from and
// to fields.

/** A stop reference as OJP gives them: `8507000`, `ch:1:sloid:7000`. */
export const stopRefPattern = /^[A-Za-z0-9:._-]{1,64}$/;

export interface StopMatch {
  ref: string;
  name: string;
  lat?: number;
  lon?: number;
}

/** The stops of an OJP 2.0 response to a `LocationInformationRequest`, best match first. */
export function readStops(root: XmlElement): StopMatch[] {
  const delivery = at(root, "OJPResponse", "ServiceDelivery", "OJPLocationInformationDelivery");
  if (!delivery) throw new OjpFormatError("no OJPLocationInformationDelivery");
  const stops: StopMatch[] = [];
  for (const result of children(delivery, "PlaceResult")) {
    // An incomplete result has to be refined before a trip can use it (cookbook,
    // *LocationInformationRequest v2.0*); it is left out.
    const complete = textAt(result, "Complete");
    if (complete === "false" || complete === "0") continue;
    const place = child(result, "Place");
    const ref = textAt(place, "StopPlace", "StopPlaceRef");
    const name = textAt(place, "Name", "Text") ?? textAt(place, "StopPlace", "StopPlaceName", "Text");
    if (ref === undefined || name === undefined || !stopRefPattern.test(ref)) continue;
    const stop: StopMatch = { ref, name };
    const lat = Number(textAt(place, "GeoPosition", "Latitude"));
    const lon = Number(textAt(place, "GeoPosition", "Longitude"));
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      stop.lat = Math.round(lat * 1e5) / 1e5;
      stop.lon = Math.round(lon * 1e5) / 1e5;
    }
    stops.push(stop);
  }
  return stops;
}
