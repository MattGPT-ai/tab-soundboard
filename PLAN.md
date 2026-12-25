# Plan

The board has three layers. Each one only points at the layer before it, so nothing is used up when you snip.

| Layer | What it is | Rule |
|---|---|---|
| **Recordings** | Full captures of a tab, or imported audio files | Never modified. Snip as many sounds from one as you like, so there is no need to duplicate it |
| **Sounds** | Finished, labeled clips | Each is its own WAV file. It remembers which recording and time range it came from, but survives if that recording is deleted, and can still be edited |
| **Profiles** | Named, ordered sets of sounds shown as a board | One sound can be in many profiles. Deleting a profile never deletes sounds |

## 1. Record first, snip later

- Stopping a recording saves the whole thing right away, then opens it in the snipping view.
- The snipping view has a waveform with zoom and pan, a playhead, and "set start" / "set end" at the playhead, so you can snip by ear.
- Start and end can also be typed, or stepped by 0.05 s.
- Clear puts the selection, playhead, zoom and name back to how they were when the recording opened. Saved sounds stay.
- Playback can be slowed to ½, ¼ or ⅛ to find exact points by ear. It lowers the pitch too: keeping the pitch would blur the very starts and ends you are listening for. Saved sounds are always normal speed.
- The start always stays before the end: a dragged edge stops at the other one. A snip is always one continuous piece of a recording; rearranging is done by chopping, below.

## 2. Many sounds from one recording

- Saving a sound keeps the recording open, ready for the next snip.
- Ranges that are already snipped are shaded on the waveform and listed below it.
- A Recordings view lists every source, separate from the finished sounds.

## 3. Sound library and profiles

- A Sounds view lists every finished sound. It and the Recordings view can be searched by name.
- The Board view shows one profile at a time. Edit mode picks which sounds are on it and their order: drag a sound to move it, or use its arrow buttons.
- Search on the board filters its sounds, and lists other profiles that match by name or by a sound on them. Reordering waits until the search is cleared.
- The last profile you used is shown when you come back.

- Import folder adds every sound file in a folder to a profile, new or existing. Each imported sound remembers a `fingerprint` of its file's contents, so importing the folder again only adds what is missing, even after files or sounds are renamed. It never removes sounds.

## 4. Edit sounds without the recording

- Each sound also keeps up to 5 s of audio on both sides of the cut, so either end can move in or out.
- Saving an edit updates the sound on every profile.
- Sounds from before this feature get their extra audio when first edited, or when their recording is deleted.
- Deleting a recording or sound offers the system Trash or permanent deletion.

## 5. Chop and combine sounds

- Chop opens a sound as a list of pieces to split, move (by dragging or with arrows), repeat and remove, with undo. It makes a new sound and leaves the original alone.
- The browser joins the pieces and the server only stores the result, so a chopped sound works on boards like any other. Reopening it brings back its pieces.
- It keeps a copy of all the audio it uses, so nothing it was made from has to stay. `sources` and `pieces` in `library.json` are times in seconds within that copy.
- Any sound can be added to the end. A combined sound is added as its own pieces. To use part of a recording, snip it first; the snip can be deleted afterwards.
- Joins get a 5 ms fade out and in so they don't click. A split you leave in place changes nothing.
- Unsaved pieces are kept while you look at other views, until the page is closed.

## 6. Overlapping sounds

- Every press starts a new copy of the sound, up to 5 at once. The oldest stops to make room for another.
- Stop all, or Esc, silences everything.
- In Settings, change the limit or switch to one at a time, where each press replaces whatever is playing. Settings are remembered in the browser.
- A limiter keeps stacked sounds from distorting.

## 7. Fewer steps to record

- Chrome always makes you choose the tab: a page can't preselect one or skip the chooser. So the chooser opens on the tab list, and the chosen tab stays connected for later recordings.
- The extension skips the chooser. Clicking its icon gives it the current tab's audio, which it passes to the soundboard page; the page records it as usual.

## 8. Looks

- A look is a set of CSS rules under `[data-look=...]`, chosen in Settings. The page structure is the same for all of them.
- Pads carry their waveform, length and progress; each look decides what to show.
- Fonts are bundled, so nothing loads from the internet.

## Storage

Everything lives in `data/`, which is gitignored:

```
data/
  library.json     recordings, sounds and profiles
  recordings/      original audio, untouched
  sounds/          finished WAV clips
  editable/        each clip with the extra audio around it, or the audio a chopped sound is made from
```

Sounds saved by the first version (`sounds/sounds.json`) are copied into `data/` the first time the new server starts. The originals are left alone.

## Later

- Drop markers while recording, to find moments in a long capture
- Keyboard shortcuts for sounds
- Even out volume between sounds
- Export and import, as the first step towards sharing:
  - the settings, the full library with its sounds, or just chosen boards with their sounds
  - the config is a plain JSON file that a person or an agent can easily edit
- The Waveforms look
