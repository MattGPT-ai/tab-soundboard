# iPhone app

The same page as the Mac version, in an iPhone app. It has no server: `public/library.js` holds the shared rules, `public/phone.js` runs them inside the app, and `App/LocalFiles.swift` reads and writes the files.

## Put it on your iPhone

You need Xcode and an Apple account. The free kind works, but the app has to be installed again every 7 days.

1. Open `ios/Soundboard.xcodeproj`, then select the Soundboard target and **Signing & Capabilities**.
2. Choose your team. If Xcode says the bundle identifier is taken, change it to something of your own.
3. Connect the iPhone, choose it at the top of the window, and press Run. The phone will ask you to turn on Developer Mode and trust your account in Settings the first time.

It needs iOS 17.5 or newer.

## Get sounds from a video

An app can't record other apps, but the iPhone can record its own screen:

1. Start **Screen Recording** from Control Center, play the video, and stop.
2. In the app, tap **Import audio** and choose the screen recording.
3. Snip out as many sounds as you like.

Only the sound is kept. Some apps block their audio from being recorded.

Your library is in the Files app, under On My iPhone > Soundboard.

## Not there yet

- Moving sounds or profiles between the Mac and the phone
- Pinch to zoom on the waveform
