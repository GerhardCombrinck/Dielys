// How the app works: the same eight sections, in the same words, as the other
// two clients.
import DielysDesign
import SwiftUI

struct HelpView: View {
    enum Topic: CaseIterable {
        case lists, items, sharing, together, leaving, archiving, offline, account
    }

    let words: Words
    var opensAt: Topic?

    /// The sign the lists screen's own menu button wears.
    private static let menu = "⋯"

    var body: some View {
        ScrollViewReader { scroller in
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    ForEach(Topic.allCases, id: \.self) { topic in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(title(topic)).font(.headline)
                            Text(text(topic))
                        }
                        .padding(16)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            Theme.elevated, in: RoundedRectangle(cornerRadius: Radii.card))
                        .id(topic)
                    }
                }
                .padding(16)
            }
            .onAppear { if let opensAt { scroller.scrollTo(opensAt, anchor: .top) } }
        }
        .background(Theme.background)
        .foregroundStyle(Theme.onBackground)
        .navigationTitle(words.helpTitle)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func title(_ topic: Topic) -> String {
        switch topic {
        case .lists: words.helpListsTitle
        case .items: words.helpItemsTitle
        case .sharing: words.helpSharingTitle
        case .together: words.helpTogetherTitle
        case .leaving: words.helpLeavingTitle
        case .archiving: words.helpArchiveTitle
        case .offline: words.helpOfflineTitle
        case .account: words.helpAccountTitle
        }
    }

    private func text(_ topic: Topic) -> String {
        switch topic {
        case .lists: words.helpListsBody(menu: Self.menu)
        case .items: words.helpItemsBody
        case .sharing: words.helpSharingBody(menu: Self.menu)
        case .together: words.helpTogetherBody
        case .leaving: words.helpLeavingBody(menu: Self.menu)
        case .archiving: words.helpArchiveBody(menu: Self.menu)
        case .offline: words.helpOfflineBody
        case .account: words.helpAccountBody
        }
    }
}
