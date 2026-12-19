# Download Prompt

Asks what to do when a download's file name already exists in the downloads folder. Without the mod, Firefox saves the new file as `name(1).ext`.

## Behavior

- Wraps `promptForSaveToFileAsync` of the browser's download dialog module (`HelperAppDlg.sys.mjs`).
- Acts only when `browser.download.useDownloadDir` is on (downloads go straight to a folder) and the target file already exists in that folder. Otherwise Firefox's own handling runs.
- In Ask me mode, shows a modal dialog in the browser window with the file name, folder, existing size, existing modified time and incoming size (when known).
- Dialog buttons: Replace it, Keep both, Cancel. Escape cancels. Closing the window or waiting 120 seconds selects Keep both. Keep both is the default focus.
- Replace saves over the existing file. Cancel cancels the download. Keep both falls through to Firefox's default naming.
- If the browser's download code does not expose the expected method, the mod does not install.

## Settings

- When a download's name is already taken
  - Ask me (default)
  - Always replace the file
  - Always keep both (Firefox's default behavior)

## Console helpers

- `DownloadPrompt.status()` reports the setting, hook state and whether downloads save straight to a folder.
- `DownloadPrompt.preview(name)` shows the dialog without downloading anything.
- `DownloadPrompt.install()` reinstalls the hook.
- `DownloadPrompt.log()` returns recent log lines.

## Files

- `download-prompt.uc.js` holds the logic.
- `userChrome.css` styles the dialog.
- `sine-update-guard.sys.mjs` is loaded first by Sine.

## Requirements

- Zen Browser with Sine.
- `sine.allow-unsafe-js` set to `true` in `about:config`.
