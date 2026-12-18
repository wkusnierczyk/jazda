# Ticket QR on the watch

Worth building for PDF tickets on the AMOLED watch, as a convenience with the phone as backup; probably not workable on MIP. The limit is physical: a dense QR code on a small round screen.

## Which tickets qualify

Tickets bought on sbb.ch arrive as a PDF with a QR code, and SBB staff accept that PDF [shown on an electronic device](https://community.sbb.ch/d/9373-handy-ticket). Tickets bought in SBB Mobile, EasyRide check-ins and SwissPass travelcards are shown inside SBB's own app and cannot be copied out, so they stay out of scope. Point-to-point tickets are personal, so ID may still be requested.

## The scan problem

The QR content is a protobuf payload with a signature, [about 330 bytes](https://community.kde.org/KDE_PIM/KItinerary/SBB_Barcode) in samples analysed by the KDE Itinerary project. That needs a high-version QR code, roughly 60–70 modules a side. Estimates, to be confirmed with a real scanner:

| Watch | Display | Square usable inside the round screen | Pixels per module, approximate | Outlook |
| --- | --- | --- | --- | --- |
| epix 2 Pro 42mm | 390 px AMOLED | about 270 px | 3–4 | Plausible at full brightness, if any size is; the one that decides |
| epix 2 Pro 47mm | 416 px AMOLED | about 290 px | 3–4 | Plausible at full brightness |
| epix 2 Pro 51mm | 454 px AMOLED | about 315 px | about 4 | Plausible at full brightness |
| fenix 7X | 280 px MIP | about 200 px | 2–3 | Unlikely; reflective, low contrast |

## The hand-over rule

SBB's terms say the device must be [handed to the inspector on request](https://www.sbb.ch/de/meta/legallines/agb-kauf-webshop.html), who may operate it. A watch can't be handed over comfortably, so the phone copy must always stay available.

## Next step

Before committing: render a real ticket QR at native resolution on the smallest epix 2 Pro the ticket page ships on (the 42 mm, if all three sizes have it) and test it with a QR reader app at arm's length. Unlike the rest of the watch app, the QR cannot be checked on one size and assumed on the others: a scanner needs modules of a physical size, and the smallest screen gives the smallest.
