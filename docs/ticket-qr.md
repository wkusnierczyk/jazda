# Ticket QR on the watch

Worth building for PDF tickets on the AMOLED watch, as a convenience with the phone as backup; probably not workable on MIP. The limit is physical: a dense QR code on a small round screen.

## Which tickets qualify

Tickets bought on sbb.ch arrive as a PDF with a QR code, and SBB staff accept that PDF [shown on an electronic device](https://community.sbb.ch/d/9373-handy-ticket). Tickets bought in SBB Mobile, EasyRide check-ins and SwissPass travelcards are shown inside SBB's own app and cannot be copied out, so they stay out of scope. Point-to-point tickets are personal, so ID may still be requested.

## The scan problem

The QR content is a protobuf payload with a signature, [about 330 bytes](https://community.kde.org/KDE_PIM/KItinerary/SBB_Barcode) in samples analysed by the KDE Itinerary project. That needs a high-version QR code, roughly 60–70 modules a side. Estimates, to be confirmed with a real scanner:

| Watch | Display | Square inside the round screen (diameter / √2) | Pixels per module, approximate | Outlook |
| --- | --- | --- | --- | --- |
| epix 2 Pro 42mm | 390 px AMOLED | about 276 px | 3–4 | Plausible at full brightness, if any size is; the one that decides |
| epix 2 Pro 47mm | 416 px AMOLED | about 294 px | 3–4 | Plausible at full brightness |
| epix 2 Pro 51mm | 454 px AMOLED | about 321 px | about 4 | Plausible at full brightness |
| fenix 7X | 280 px MIP | about 198 px | 2–3 | Unlikely; reflective, low contrast |

## The hand-over rule

SBB's terms say the device must be [handed to the inspector on request](https://www.sbb.ch/de/meta/legallines/agb-kauf-webshop.html), who may operate it. A watch can't be handed over comfortably, so the phone copy must always stay available.

## On the watch: the payload, drawn there

The watch stores the QR payload and draws the code itself; it never stores an image of the code. A stored value over a few hundred bytes can end the app with an uncatchable Out Of Memory error, and the payload fits one value: [`architecture.md`](architecture.md), *On the watch: small values*, has the measured limits and the keys, `tickets` and `ticket.<k>`.

- **Arrival.** The Android app sends the payload over the Mobile SDK as Base64 text, since a message carries strings, numbers, arrays and dictionaries. The watch app turns it into a `ByteArray` (`StringUtil.convertEncodedString`, API level 3.0.0) and stores it as one value. A payload over 360 bytes is not stored, and the watch says why: version 12-L holds 367, and a larger code needs a higher version with smaller modules, which #44 has not shown to scan.
- **Encoding.** Byte mode at error correction level L: version 12, 65 modules a side, holds up to 367 bytes, against version 13 at level M, 69 modules, for up to 331. Level L gives the largest modules. A scanner reads the bytes whatever the level and the mask, so the watch draws a code of its own pattern with the ticket's bytes, and uses one fixed mask rather than scoring all eight, the costliest step of an encoder.
- **Cost, estimated from the work, not measured.** The Reed–Solomon blocks of version 12-L take about 9,000 table multiplications and placing the 4,225 modules a few operations each: roughly 250,000 instructions, more than the watchdog's 240,000 in one call. So the encoding runs in slices (a block at a time, then the placement) when the Ticket page opens, about a second at the 3.6 to 3.9 µs an instruction measured on the epix 2 Pro 47 mm (the owner's garmin-playbook, `reference/performance.md`), and the matrix, 529 bytes as bits, is kept in memory while the page is open. Drawing is one `fillRectangle` a run of dark modules in a row, about a thousand, or one draw into a buffered bitmap. If the encoding proves too slow, #47 designs keeping the matrix as well, with its keys and their cleanup; nothing but the payload is stored until then.
- **Size on screen.** At 3 px a module, the 65 modules and a quiet zone of 4 on each side take 219 px, inside the 42 mm's square of about 276 px. At 4 px they take 292 px: room to spare on the 51 mm (about 321 px), the whole square on the 47 mm (about 294 px, with no margin to the round edge), none on the 42 mm.

## Next step

Before committing (#44): render a real ticket's code at native resolution on the smallest epix 2 Pro the ticket page ships on (the 42 mm, if all three sizes have it) and test it with a QR reader app at arm's length. Unlike the rest of the watch app, the QR cannot be checked on one size and assumed on the others: a scanner needs modules of a physical size, and the smallest screen gives the smallest. #44 confirms, before #47 builds the feature:

1. A code the watch draws from the payload, as above, reads back as the same bytes as the PDF's code, in a reader app that shows the raw bytes, at arm's length and at full brightness, with modules of 3 px on the 42 mm.
2. The encoding and drawing times on the watch, against the estimates above.
3. The payload sizes of real tickets, so that one value of 360 bytes holds them; only the sizes are recorded, never a ticket.
