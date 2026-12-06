# Daily readings

A small web app that shows each day's Scripture readings for the Old (Julian) Calendar,
following Russian Church practice, with the study notes for those verses underneath.

It contains no text from any book. It reads the day's passages and notes out of your own copy
of *The Orthodox Study Bible* (the 12,301-page PDF), which stays in storage only you can open.

## Where the book lives

**Private storage bucket (Cloudflare R2).** Upload the PDF to a private bucket. On each device,
enter the bucket's S3 endpoint, its name, the file name, and a read-only Access Key ID and Secret
Access Key. The app signs each request on the device and fetches only the pages a day needs
(under 1 MB for most days). It keeps the PDF's table of contents (about 3 MB) and the days
already read; it never downloads or keeps the whole book.

Use the repacked copy, `Study Bible for R2.pdf` (made with `qpdf --object-streams=generate`):
same pages, about half the size, and much cheaper to open remotely.

The bucket needs this CORS policy so the page can read from it:

```json
[
  {
    "AllowedOrigins": ["https://elliottroche.studio", "https://www.elliottroche.studio"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["range"],
    "ExposeHeaders": ["Content-Range", "Content-Length", "Accept-Ranges"],
    "MaxAgeSeconds": 3600
  }
]
```

**Or on the device.** "Keep the PDF on this device instead" stores the file in the browser and
needs no bucket.

## Files

| File | What it is |
|---|---|
| `index.html`, `app.js` | The screen |
| `calendar.js` | Works out the liturgical day and its readings |
| `lect.json` | The table of readings (references and day names only) |
| `osb.js` | Finds passages and notes inside the PDF |
| `s3.js` | Signs requests to the private bucket (AWS Signature V4) |
| `index.json` | Page numbers of each verse and note in that PDF (no text) |
| `vendor/` | PDF.js, the library that reads the PDF |
| `sw.js`, `manifest.webmanifest`, `icon-*.png` | Offline use and the Home Screen icon |

## How the day is worked out

Pascha is found by the Julian computus for each year and every other day is counted in whole
days from it (Julian day numbers), so there is no fixed 13-day offset to go stale and nothing
that can drift. Fixed feasts are kept on their Old Calendar dates.

Reading order follows the Moscow Patriarchate calendar:

- the Gospel moves to Luke on the Monday after the Sunday after the Elevation of the Cross;
  the Epistle keeps counting from Pentecost;
- when Luke starts late, the Gospels of week 11 (or 10 and 11) are read again in the gap;
- in such a year the Epistle steps back from the 32nd week and is read with its own Gospel;
- once the series is used up, the weeks before the Triodion are counted back from it;
- the ordinary readings of a great feast or its eve are read the day before.

## Credits

- Calendar rules and the table of readings are adapted from
  [orthocal-python](https://github.com/brianglass/orthocal-python) by Brian Glass, MIT licence.
- [PDF.js](https://mozilla.github.io/pdf.js/) by Mozilla, Apache 2.0 licence. The worker file is
  patched in one place (word-spacing threshold) to suit this PDF.
