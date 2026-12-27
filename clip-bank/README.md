# Clip Bank

Windows desktop app that turns long shopping videos into a searchable library of short clips. It imports footage, finds the scenes, proposes 1 to 4 second clips, tags and files them, and exports the ones you choose for a campaign. Everything is stored and processed on your computer. It never posts anything.

## Install

**From the installer:** run `Clip-Bank-Setup-1.0.0.exe`. FFmpeg, text recognition and the database are included. The installer is not code-signed, so Windows SmartScreen shows "Windows protected your PC" the first time: choose *More info → Run anyway*.

**Portable zip:** extract it anywhere and run `Clip Bank.exe`. The same SmartScreen notice applies.

**From source (Windows 11):** install [Node.js](https://nodejs.org) 22.12 or newer, then:

```powershell
cd clip-bank
npm ci
npm run fetch-ffmpeg   # downloads FFmpeg into build/bin, checked against its published SHA-256
npm start              # run the app
npm run dist           # build release/Clip-Bank-Setup-<version>.exe
npm run dist:zip       # build a portable zip instead (also works on Linux)
```

The *Clip Bank (Windows)* GitHub Actions workflow also builds the installer on every push. Download it from the run's artifacts.

On first start, pick the drive for the `Clip_Bank` folder. You can move it to another drive later in Settings.

## Workflow

1. **Discover**: choose brand, campaign and content. Edit the generated queries, search connected sources, select results, state your usage rights, import.
2. **Import Queue**: add files, folders, links or a CSV. Follow progress, retry failures, attach files to saved links.
3. **Scene Editor**: watch, trim on the timeline, approve or reject. Keys: `Space` play, `←` `→` one frame, `I` `O` in/out, `A` approve, `R` reject, `N` next.
4. **Clip Bank**: filter, correct tags, find duplicates, export in batches.
5. **Collections**: describe a campaign, get a shot list filled from approved clips, replace and reorder, export to a campaign folder.

CSV columns (any order, only a link is required): `url, creator, title, brand, permission, note`. `permission` accepts `owned`, `permission`, `licensed`, `public_domain`.

## What each source can do

| Source | Search in the app | File import | Needs |
|---|---|---|---|
| Local files, folders | – | Yes | Nothing |
| Direct video URLs | – | Yes | Nothing |
| YouTube Shorts / vlogs | Yes, and creator uploads | Attach manually | Free YouTube Data API key |
| X / Twitter | Last 7 days, and creators | Yes, through the API | Bearer token, paid or credit plan |
| Instagram | One hashtag, or a public business account | Yes, when the API returns a file | Professional account, Meta app token; hashtag search needs Meta's approval |
| Facebook | Your own Page only | Yes | Page access token |
| Pinterest | Your own Pins only | Only if your API access returns video files | API token |
| TikTok | No: opens TikTok in your browser | Attach manually | Nothing |
| Pexels | Yes | Yes, licensed stock | Free API key |

Clip Bank does not scrape, does not use your logins and has no downloader for platforms that do not offer one. For those, paste the link (title and creator are filled in where the platform publishes them), then attach the file you got from the creator or your own account. A file whose name contains the video ID is matched to its link automatically.

**Usage rights** are stored per source video. Until you confirm them, the app will not download a link or export a clip. Every export includes `sources.csv` with the link, creator, rights and timestamps of each clip.

Keys are encrypted with your Windows account (DPAPI) and sent only to the service they belong to.

## How analysis works

- **Scenes**: one low-resolution decode measures frame-to-frame change. The adaptive detector follows the method of PySceneDetect's `AdaptiveDetector`, so handheld movement is not mistaken for a cut. Slow dissolves are not detected as cuts.
- **Clip proposals**: short scenes are kept whole. Long takes are divided at their calmest moments near your chosen lengths, and run up to twice as long while action continues.
- **Tags**: brand and category come from your import choices, the title, and text read in the picture. Movement, blur, darkness and resolution are measured. Each tag shows where it came from and can be corrected.
- **Vision model (optional)**: Settings → *Download vision model*, about 150 MB once. Recognizes carts, aisles, checkouts, unboxing, people and store brands without readable text. Without it, those are tagged only when text or the title says so.
- **Cutting**: frame-accurate H.264 at CRF 16 in the source resolution. 9:16 exports render from the original, not from the cut clip, so there is only ever one encode. HDR phone footage is converted to standard color.

Automatic tags are suggestions. Text recognition misses stylized logos and small signs, and the vision model makes mistakes.

## Storage

```
Clip_Bank/
  Originals/<Brand>/          untouched copies of what you imported
  Clips/<Brand>/<Category>/   one file per approved clip
  Clips/Grocery_Shopping/ …   approved clips without a brand
  Thumbnails/  Exports/<Campaign>/
  Database/                   clipbank.db, analysis cache, preview copies
```

A clip can have many categories but is one file. The highlighted category decides its folder. Paths are relative, so the folder can change drive. Back up the whole folder with the app closed.

## Troubleshooting

- **Settings → Dependencies** shows what is missing. **View log** shows errors; log files are in `%APPDATA%\Clip Bank\logs`.
- *Not enough disk space*: raise free space or lower "Always keep free".
- *Library cannot be found*: reconnect the drive, then choose the same folder.

## Development

`src/engine` (Node, no Electron imports) holds the database, queue, analysis and sources. It runs in its own process. `src/main` is the Electron shell, `src/renderer` the React interface. `npm test` runs the engine on generated videos, `npm run test:e2e` drives the real app.

The installer bundles FFmpeg (GPL v3, builds by BtbN); its license is installed next to it.
