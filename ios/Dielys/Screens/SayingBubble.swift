// The saying under the name, drawn as something said: a filled bubble whose
// tail points up at the name. The same drawing as Android's `TaglineBubble`.
import DielysDesign
import SwiftUI

struct SayingBubble: View {
    /// Afrikaans in every language, like the name.
    let saying: String

    private static let tailHeight: CGFloat = 6

    var body: some View {
        Text(spoken)
            .font(.caption.bold())
            .foregroundStyle(Theme.onSecondary)
            .padding(.horizontal, 10)
            .padding(.vertical, 3)
            .padding(.top, Self.tailHeight)
            .background(Theme.secondary, in: Bubble(tailHeight: Self.tailHeight))
    }

    /// Marked as Afrikaans, so VoiceOver reads it as that in an English app.
    private var spoken: AttributedString {
        var text = AttributedString(saying)
        text.languageIdentifier = "af"
        return text
    }
}

private struct Bubble: Shape {
    let tailHeight: CGFloat

    func path(in rect: CGRect) -> Path {
        let top = rect.minY + tailHeight
        let box = CGRect(
            x: rect.minX, y: top, width: rect.width, height: rect.height - tailHeight)
        var path = Path(roundedRect: box, cornerRadius: min(10, box.height / 2))
        // Leaning towards the name, and starting a point inside the bubble so
        // no hairline shows between the two.
        path.move(to: CGPoint(x: rect.minX + 12, y: top + 1))
        path.addLine(to: CGPoint(x: rect.minX + 21, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.minX + 23, y: top + 1))
        path.closeSubpath()
        return path
    }
}
