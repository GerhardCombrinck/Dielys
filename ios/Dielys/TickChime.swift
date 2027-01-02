// The short chime for ticking an item off: `tick_chime.wav`, the same file the
// other two clients play (drawn by `docs/sound/make_chime.py`). A system sound,
// because the system keeps those quiet when the phone is on silent.
import AudioToolbox
import Foundation

@MainActor
enum TickChime {
    private static let sound: SystemSoundID? = {
        guard let file = Bundle.main.url(forResource: "tick_chime", withExtension: "wav") else {
            return nil
        }
        var id: SystemSoundID = 0
        return AudioServicesCreateSystemSoundID(file as CFURL, &id) == noErr ? id : nil
    }()

    static func play() {
        if let sound { AudioServicesPlaySystemSound(sound) }
    }
}
