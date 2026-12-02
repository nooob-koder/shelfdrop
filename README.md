# KinDrop — Kindle Wireless Inbox

A simple, mobile-first Chrome PWA (`https://kindrop.vercel.app`) for your phone (like a Samsung Galaxy S23) to upload `.epub` or `.mobi` ebooks, attach covers & metadata from Google Books & Open Library, and deliver them wirelessly to **KOReader** via **OPDS**—then automatically delete the files after transfer.

Powered by **Vercel** (free serverless + CDN, always awake) and **Supabase** (free Postgres + Storage).

## How It Works

1. **Phone-side EPUB/MOBI processing:**
   - Parses `.epub` (and converts standard PalmDOC `.mobi` → `.epub`) directly in your phone's browser using `JSZip`.
   - Fetches matching covers and metadata from **Google Books** and **Open Library** (or lets you upload a custom image).
   - Embeds the chosen cover and metadata straight into the `.epub` file, then uploads directly to private **Supabase Storage** via signed upload URLs.
2. **Wireless delivery to KOReader (OPDS):**
   - Exposes a private OPDS 1.2 Atom catalog at `/opds` (`https://kindrop.vercel.app/opds`) with cover thumbnails and optional passcode protection.
3. **Auto-delete after transfer:**
   - Once KOReader finishes downloading the book, KinDrop automatically deletes the `.epub` and cover files from Supabase Storage after your configured grace window (**10 minutes**, **1 hour**, **24 hours**, or **7 days**).

## Environment Variables (Vercel)

- `SUPABASE_URL` — Your Supabase project URL
- `SUPABASE_SERVICE_ROLE_KEY` — Server-side service role / secret key (never exposed to browser)
- `SUPABASE_BUCKET` — Storage bucket name (default: `shelfdrop`)
- `AUTO_DELETE_SECONDS` — Default cleanup grace window in seconds (default: `600` = 10 minutes)
- `OPDS_USER` / `OPDS_PASS` — Optional HTTP Basic Auth lock for `/opds` (or configure an optional passcode inside KinDrop Preferences)
