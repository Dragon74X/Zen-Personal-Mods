# Download Prompt

Asks what to do when a download's file name already exists in the downloads folder. Without the mod, Firefox saves the new file as `name(1).ext`.

## Behavior

- Wraps `promptForSaveToFileAsync` of the browser's download dialog module (`HelperAppDlg.sys.mjs`).
- For saved downloads it acts only when `browser.download.useDownloadDir` is on (downloads go straight to a folder) and the target file already exists in that folder. Otherwise Firefox's own handling runs.
- It also asks for downloads that Zen opens itself or hands to an app (PDF by default), by wrapping `DownloadLegacy.sys.mjs`. Without an answer such a file would be saved under a numbered name and opened. With the mod it opens after the answer: Replace it overwrites the old file when the download has finished and then opens it, Keep both opens the numbered copy, Cancel removes the new download.
- In Ask me mode, shows a modal dialog in the browser window with the file name and folder, the existing file and the new download side by side, and a line saying how much larger or smaller the new file is. Each card shows a preview: the content of a picture, a still frame of a video, and otherwise the file-type icon. The new card's preview appears as the download arrives. Previews are drawn in a sandboxed content process; only the finished pixels reach the window. The existing card shows size, modified time and age. The new card shows size (when the server sends it) and source host. When the server sends the file compressed, the size is marked as compressed and no larger or smaller line is shown.
- Dialog buttons: Replace it, Keep both, Cancel. Escape cancels. Closing the window or waiting 120 seconds selects Keep both. Keep both is the default focus.
- Replace downloads the new file under a numbered name first and moves it over the existing file when the download has finished completely, so the existing file stays as it is until then. If the existing file cannot be overwritten (locked or read-only), the new download keeps its numbered name and a notification says so. The same happens when the download ends shorter than the size the server announced. Cancel cancels the download. Keep both uses Firefox's default naming.
- If the browser's download code does not expose the expected method, the mod does not install.

## Settings

- When a download's name is already taken
  - Ask me (default)
  - Always replace the file
  - Always keep both (Firefox's default behavior)
- Where the preview sits on each card
  - Large, above the size (default), or small, left of the size
- Largest file to show a preview of
  - Off, 50 MB, 200 MB, 500 MB, no limit (default)

## Console helpers

- `DownloadPrompt.status()` reports the setting, hook state and whether downloads save straight to a folder.
- `DownloadPrompt.preview(name)` shows the dialog without downloading anything.
- `DownloadPrompt.install()` reinstalls the hook.
- `DownloadPrompt.log()` returns recent log lines.

## Files

- `download-prompt.uc.js` holds the logic.
- `preview-child.sys.mjs` draws the previews in the content process.
- `userChrome.css` styles the dialog.
- `sine-update-guard.sys.mjs` is loaded first by Sine.

## Requirements

- Zen Browser with Sine.
- `sine.allow-unsafe-js` set to `true` in `about:config`.
