// The generated colours (`DielysDesign`, ADR 0022) as SwiftUI colours that
// follow the phone between light and dark. A screen takes its colours from
// here and never names one itself.
import DielysCore
import DielysDesign
import SwiftUI
import UIKit

extension UIColor {
    convenience init(_ colour: RGBA) {
        self.init(
            red: colour.red, green: colour.green, blue: colour.blue, alpha: colour.alpha)
    }
}

enum Theme {
    static let primary = following(\.primary)
    static let onPrimary = following(\.onPrimary)
    static let secondary = following(\.secondary)
    static let onSecondary = following(\.onSecondary)
    static let background = following(\.background)
    static let onBackground = following(\.onBackground)
    static let elevated = following(\.elevated)
    static let logoBox = following(\.logoBox)
    static let field = following(\.field)
    static let error = following(\.error)
    static let border = following(\.border)

    /// The titles in the bars belong to the system, which would draw them black
    /// or white. Called once, before the first screen.
    @MainActor static func colourTitles() {
        let title = [NSAttributedString.Key.foregroundColor: UIColor(onBackground)]
        UINavigationBar.appearance().titleTextAttributes = title
        UINavigationBar.appearance().largeTitleTextAttributes = title
    }

    /// One of the colours a list can wear.
    static func list(_ index: Int) -> Color {
        Color(uiColor: UIColor(Accents.all[index % Accents.all.count]))
    }

    private static func following(_ role: KeyPath<Roles, RGBA>) -> Color {
        let light = UIColor(Roles.light[keyPath: role])
        let dark = UIColor(Roles.dark[keyPath: role])
        return Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? dark : light })
    }
}

/// The full-width button that is the one thing to do on a screen.
struct MainButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .frame(maxWidth: .infinity, minHeight: 50)
            .foregroundStyle(Theme.onPrimary)
            .background(Theme.primary, in: RoundedRectangle(cornerRadius: Radii.card))
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.45)
    }
}

extension View {
    /// A text field as the sign-in screen and the add bar draw it.
    func fieldBox() -> some View {
        padding(.horizontal, 14)
            .frame(minHeight: 50)
            .background(Theme.field, in: RoundedRectangle(cornerRadius: Radii.card))
            .overlay(RoundedRectangle(cornerRadius: Radii.card).stroke(Theme.border))
    }

    /// The app's background behind a list or a form, in place of the system's.
    func onAppBackground() -> some View {
        scrollContentBackground(.hidden).background(Theme.background)
    }
}
