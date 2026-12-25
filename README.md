# Tab Soundboard

Record the audio from a browser tab, snip out the good bits, and play them from a soundboard.

You don't have to hit record at the perfect moment. Let the video play, stop whenever you like, then pick out as many sounds as you want from the one recording.

![Snipping sounds out of a recording](docs/snip.png)

- **Records a Chrome tab directly.** No virtual audio cable or system audio driver, on a Mac included.
- **Keeps the full recording.** Make many sounds from one capture, and come back for more later.
- **Snip by ear or by eye.** Zoom into the waveform, drag the edges, or mark start and end while it plays.
- **Chop and combine.** Split a sound into pieces, cut out the middle, repeat or reorder pieces, and join pieces from different sounds. The originals stay as they are, and you can change the pieces later.
- **Edit any sound later.** Each one keeps about 5 seconds of extra audio on both sides, so you can make it shorter or longer even after deleting the recording.
- **Import a folder of sounds** into a profile. Import it again later and only the new files are added.
- **Profiles.** Build different boards from one library of sounds.
- **Stays on your computer.** Everything is saved as ordinary files in `data/`. No account, no uploads.
- **No dependencies.** Plain HTML, CSS and JavaScript with a small Node server.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer, and Chrome.

```sh
git clone https://github.com/MattGPT-ai/tab-soundboard.git
cd tab-soundboard
node server.js
```

Then open <http://localhost:4444> in Chrome. Set `PORT` to use another port, or `DATA_DIR` to keep your library somewhere else.

## Use it

1. Open the video in another Chrome tab.
2. Click **Record a tab**, choose that tab, and leave "Also share tab audio" on.
3. Let it play, then come back and click **Stop recording**. The recording is saved and opens for snipping.
4. Select a part, name it, and click **Save sound**. Repeat for as many as you want.
5. To capture more from that tab, click **Record same tab**. It starts right away, without choosing the tab again.
6. Go to **Board** and click sounds to play them. Up to 5 can overlap, including the same one pressed repeatedly. **Stop all** or `Esc` silences everything. In **Settings** you can change that limit, have each press replace the last sound instead, or choose a different look.

### Record without leaving the video

Chrome makes a web page ask which tab to record. The small extension in `extension/` skips that: click its icon on the video's tab to start, and again to stop. The icon turns into a red square while recording. You never leave the video, and the recording is named after it.

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `extension` folder.
3. Pin it from the puzzle-piece menu, and reload the soundboard if it was open.

The shortcut is `Alt+Shift+R`. The extension only gets access to a tab when you click it, and expects the soundboard on port 4444.

Keys while snipping: `Space` play or pause, `P` play the selection, `I` set the start, `O` set the end.

To fix a sound, click **Edit** next to it in **Sounds**, or on a board in Edit mode. When you're done with a recording, delete it: you can move it to the Trash or delete it permanently.

**Good to know**

- A recording is decoded into memory for snipping, roughly 23 MB per minute, so aim for minutes rather than hours.
- Chrome shows the tab as shared until you close it or click **Stop sharing**. Between recordings the soundboard stays connected but saves nothing.
- To back up your library, copy the `data/` folder.
- Only record audio you have the right to use, and check the terms of the site you record from.

## iPhone app

An early version is in [`ios/`](ios/README.md).

## Similar projects

I looked for something that already did this. These come closest, going by their READMEs in December 2026:

| Project | Good for | How it differs |
|---|---|---|
| [Blipdeck](https://github.com/azammarchi/blipdeck) | A polished local web soundboard with key bindings, overlapping sounds and export | Records from the microphone rather than a tab |
| [RecordPad](https://github.com/mlgbalbesik/recordpad) | Recording PC audio and playing it into voice chat, with a replay buffer | Windows only |
| [Soundpad Quick Cut](https://github.com/nggezi/soundpad-quick-cut) | Cutting many clips out of one video file | Exports to Soundpad instead of being a board, and doesn't mention recording |
| [Tab Audio Recorder](https://github.com/diogomartino/tab-audio-recorder) | A Chrome extension for recording a tab and editing the result | An editor, not a soundboard |
| [LeadStinger](https://github.com/weckere/leadstinger) | Live shows on macOS and Linux, with sets, cue lists and Stream Deck control | Records from an audio input such as a microphone, rather than a tab |
| [sb-builder](https://github.com/andrefs/node-sb-builder) | Generating a soundboard web page from YouTube videos on the command line | Downloads videos, and trims in an external editor |
| [Soundux](https://github.com/Soundux/Soundux) | A popular soundboard for playing into other apps | For Linux and Windows |

## Develop

Run `npm test` for the server tests. [PLAN.md](PLAN.md) covers the design and what might come next.

## License

[MIT](LICENSE). The bundled fonts in `public/fonts` are under the SIL Open Font License.
