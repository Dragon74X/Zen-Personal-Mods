# Mediaflow

Live video preview and options for Zen's music bar.

Fine-tuning rows are hidden until **Show advanced settings** is on. Hidden rows keep their values.

## Features

- Shows a live preview above the music bar while a video plays in another tab, with optional captions.
- Optional controls on the preview: play and pause, skip back and forward, a draggable timeline, mute, Picture-in-Picture and hide. Pausing from them keeps the preview up.
- The mouse wheel over the preview or the music bar changes the volume in steps of 5% (Scroll to change volume, default on).
- Pointing at the mute button on the preview or on the front card of the music bar opens a volume slider (5% to 100%).
- The preview can grow on hover and can switch to the tab the video plays in when clicked.
- The music bar can always show its title and progress rows, or hide the title row, progress bar, playback buttons and floating music notes.
- Colour and glass behind the player are set in Glassflow.

## Settings

Video preview
- Video quality (default Low, 360p; Compact 240p, Medium 480p, High 640p)
- Frame rate (default Energy saver, 15 fps; Smooth, 30 fps)
- Captions (default Follow YouTube; Off, Always on)
- Captions while the preview is hidden (default off)
- Grow on hover (default Double, 2x; Off, A little 1.5x, Triple 3x, Half the window)
- Click the preview to go to its tab (default on)
- Controls on the preview (default on)
- Skip back and forward by (default 10 seconds; 5, 15, 30)
- Make room above the preview (default off)

Music bar
- Always show title and progress (default off)
- Keep the player's size when pointed at (default on)
- Wait before expanding (default 300 ms; 0, 150, 500)
- Hide the title row (default off)
- Hide the progress bar (default off)
- Hide the playback buttons (default off)
- Hide the floating music notes (default off)

Hiding the title row, progress bar and playback buttons together hides the player.

## Requirements

- Sine user-script loading.
- `sine.allow-unsafe-js` set to `true` in `about:config`.
- Glassflow for colour and glass behind the player.

## License

MIT
