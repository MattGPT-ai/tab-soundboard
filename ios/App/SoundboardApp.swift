import AVFoundation
import SwiftUI

@main
struct SoundboardApp: App {
    init() {
        // Play even when the phone's silent switch is on.
        try? AVAudioSession.sharedInstance().setCategory(.playback)
    }

    var body: some Scene {
        WindowGroup { BoardView().ignoresSafeArea() }
    }
}

struct BoardView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> BoardViewController { BoardViewController() }
    func updateUIViewController(_ controller: BoardViewController, context: Context) {}
}
