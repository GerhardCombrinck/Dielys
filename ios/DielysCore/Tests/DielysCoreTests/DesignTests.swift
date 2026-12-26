// The generated colours and words, used the way a screen will use them. That
// the files match `design/` is checked by `node design/generate.mjs --check`;
// this checks that what was generated is Swift that does what it should.
import Testing

import DielysDesign

@Suite("Colours and words from design/ (ADR 0022)")
struct DesignTests {
    @Test("the name is the same in every language")
    func name() {
        #expect(Language.allCases.map { Words($0).appName } == ["Die Lys", "Die Lys"])
    }

    @Test("a string is in the language asked for")
    func language() {
        #expect(Words(.en).actionCancel != Words(.af).actionCancel)
        #expect(!Words(.en).actionCancel.isEmpty)
    }

    @Test("an argument lands in the text, in both languages")
    func arguments() {
        for language in Language.allCases {
            let line = Words(language).notifyLineAdded(who: "anna", item: "Melk")
            #expect(line.contains("anna"))
            #expect(line.contains("Melk"))
        }
    }

    @Test("a count picks the form for one or for many")
    func plural() {
        let words = Words(.en)
        #expect(words.syncPendingDetail(1) != words.syncPendingDetail(2).replacing("2", with: "1"))
        #expect(words.syncPendingDetail(7).contains("7"))
    }

    @Test("a colour is four numbers from nought to one")
    func colour() {
        #expect(RGBA(0xFF8000) == RGBA(0xFF8000, alpha: 1))
        #expect(RGBA(0xFF8000).red == 1)
        #expect(RGBA(0xFF8000).blue == 0)
        #expect(Palette.white == RGBA(0xFFFFFF))
    }

    @Test("both schemes are filled in, and they differ")
    func schemes() {
        #expect(Roles.light != Roles.dark)
        #expect(Roles.light.border.alpha < 1)
    }

    @Test("there are eight list colours, as the other clients count them")
    func accents() {
        #expect(Accents.all.count == 8)
        #expect(Radii.card > 0)
    }
}
