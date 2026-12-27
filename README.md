# Panelingo

> **Panelingo is not open source. All rights reserved.** You need the owner's written permission before you use, share or sell it. To ask, [open an issue](https://github.com/unknownleaves/Panelingo/issues). See [LICENSE](LICENSE).

Translates manga, manhwa and manhua pages into English, right on the page, as you scroll.

## Install (Opera on Windows)

Paste into PowerShell:

```powershell
irm https://raw.githubusercontent.com/unknownleaves/Panelingo/main/install.ps1 | iex
```

The script downloads the extension and loads it into Opera (Developer mode → Load unpacked). Run the same line again to update.

## Use

Open a comic page and press **Alt+T**, or click the Panelingo icon and flip the switch. It remembers each site you turn on and stays off everywhere else, except the comic sites in `COMIC_SITES` at the top of `src/background.js` (rawdex.net, manga18.club), where it starts on by itself. If it guesses the language wrong, pick it in the popup.

## How it works

1. **Find and read:** PaddleOCR models find and read the text in images near the screen, on your own computer. Nearest images go first.
2. **Group:** lines are joined into speech bubbles in reading order, including vertical columns and bubbles split across two image files.
3. **Translate:** the text is sent to Google Translate's free web endpoint for an instant first version. Images are never uploaded.
4. **Improve:** if [Ollama](https://ollama.com) is running with a suitable model (`qwen3-vl:8b-instruct` or `gemma4`), that model re-translates each page with the whole conversation as context, and re-reads lettering that was hard to make out. This stays on your computer.
5. **Draw:** the English is fitted into the bubble on top of the page.

| Reader | Languages |
|---|---|
| `rec-main` | Japanese, Chinese, Latin-alphabet languages |
| `rec-ko` | Korean |
| `rec-ru` | Russian and other East Slavic languages |
| `rec-th` | Thai |

## Known limits

- Translations are machine quality.
- Large hand-drawn sound effects need the local AI model. Without Ollama they stay untranslated. Messy handwriting can be misread.
- Sites that lock their images are read from the screen instead: only what you can see, after you stop scrolling, so translations there appear a moment later. The English briefly blinks while each screenshot is taken.
- The Google endpoint is unofficial, so it could be limited or changed without notice.

## Development

- `node --test tests/*.mjs` runs the unit tests.
- Raise `version` in `src/manifest.json` with every release. Installed copies reload themselves when the version on disk changes.

Includes [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) models (Apache 2.0) and [ONNX Runtime](https://github.com/microsoft/onnxruntime) (MIT). See `licenses/`.

## Licence

Copyright © 2026 unknownleaves. All rights reserved. Panelingo is proprietary software. Using, copying, changing, sharing or selling it needs the owner's written permission, and unauthorised use may lead to legal action: see [LICENSE](LICENSE). Third-party components keep their own licences.
