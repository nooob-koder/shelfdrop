---
title: ShelfDrop
emoji: 📚
colorFrom: red
colorTo: yellow
sdk: docker
app_port: 7860
---

# ShelfDrop — Kindle Wireless Inbox

A simple, mobile-first PWA for your phone (like a Samsung Galaxy S23) to upload `.epub`, `.mobi`, `.azw3`, `.fb2`, or `.txt` ebooks, automatically convert them to clean `.epub`, attach covers and metadata from Google Books & Open Library, and deliver them wirelessly to **KOReader** via **OPDS**—then automatically delete the files after transfer.

## Features

- **Phone-ready PWA**: Installable from Chrome on Android (`Add to Home Screen`) and supports Android's **Share** menu (`Share → ShelfDrop`) to send downloaded books straight into the app.
- **Auto-Conversion**: Converts `.mobi`, `.azw3`, `.fb2`, and `.txt` files to `.epub` using Calibre's `ebook-convert`.
- **Cover & Metadata Picker**: Auto-searches **Google Books** and **Open Library** for matching covers, descriptions, authors, and publisher info—or lets you upload a custom cover image from your phone.
- **Wireless Delivery to KOReader (OPDS)**: Built-in OPDS 1.2 catalog (`/opds`) with cover thumbnails and optional passcode protection.
- **Auto-Delete After Transfer**: Once KOReader finishes downloading an `.epub`, the file and cover are automatically deleted from the server after a short grace window (default 60s).

---

## Free Cloud Deployment (No PC, No Credit Card)

### Option 1: Hugging Face Spaces (Recommended — 100% Free, 16 GB RAM, stays awake 48h)

1. Create a free account at [huggingface.co](https://huggingface.co) (no credit card required).
2. Click **New Space** → name it `shelfdrop` → choose **Docker** (Blank) → **Public** (or Private if you prefer, though KOReader OPDS is easiest with a Public Space URL + an optional OPDS passcode set inside ShelfDrop's Settings).
3. Upload the files in this folder to the Space (or push via Git).
4. Once built, open your Space URL (e.g. `https://<username>-shelfdrop.hf.space`) on your S23 in Chrome and tap **Install** / **Add to Home screen**.

### Option 2: Render (Free Docker Web Service)

1. Push this folder to a GitHub repository.
2. Create a free account at [render.com](https://render.com) → **New Web Service** → connect your repo (it detects `Dockerfile` / `render.yaml` automatically).
3. Choose the **Free** plan and deploy. *(Note: Render's free tier sleeps after 15 minutes of inactivity and wipes ephemeral disk on sleep, so queue books shortly before opening KOReader.)*

---

## Connecting Your Kindle (KOReader)

1. Open ShelfDrop on your phone and tap **Kindle Setup** to copy your OPDS URL (`https://your-app-url/opds`).
2. On your Kindle in **KOReader**:
   - Tap the top menu → **Search (magnifying glass)** → **OPDS catalog** → **+ (Add catalog)**.
   - Name: `ShelfDrop`
   - URL: paste your OPDS URL.
   - Username/Password: leave blank unless you set an OPDS passcode in ShelfDrop Settings (if set, enter any username like `kindle` and your passcode).
3. Tap **ShelfDrop** in KOReader to see your queued books with covers and tap **Download**.

---

## Local Development

Requires Node.js >= 20 and Calibre (`ebook-convert` & `ebook-meta` installed).

```bash
npm install
npm start
```

Open `http://localhost:7860`.
