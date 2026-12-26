import DecoraitCore
import SwiftUI

typealias T = Tokens

extension Color {
    /// 0xAARRGGBB, as the shared tokens are.
    init(token: Int64) {
        func part(_ shift: Int64) -> Double { Double((token >> shift) & 0xFF) / 255 }
        self.init(.sRGB, red: part(16), green: part(8), blue: part(0), opacity: part(24))
    }

    /// "#RRGGBB"
    init(hex: String) {
        self.init(token: 0xFF00_0000 | (Int64(hex.dropFirst(), radix: 16) ?? 0))
    }

    /// The other way. The system's picker gives wide-gamut colors too; a code holds sRGB.
    var hex: String? {
        guard let srgb = CGColorSpace(name: CGColorSpace.sRGB),
              let parts = UIColor(self).cgColor.converted(to: srgb, intent: .defaultIntent, options: nil)?.components, parts.count >= 3 else { return nil }
        let bytes = parts.prefix(3).map { Int((min(max($0, 0), 1) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", bytes[0], bytes[1], bytes[2])
    }
}

extension Int32 {
    var pt: CGFloat { CGFloat(self) }
}

/// Full width, and at least as tall as a finger needs.
struct WideButton: ButtonStyle {
    var primary = true
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: T.shared.radiusMd.pt)
        configuration.label
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.center)
            .padding(.horizontal, T.shared.space4.pt)
            .padding(.vertical, T.shared.space3.pt)
            .frame(maxWidth: .infinity, minHeight: 48)
            .foregroundStyle(Color(token: primary ? T.shared.textOnAccent : T.shared.textPrimary))
            .background(primary ? Color(token: configuration.isPressed ? T.shared.accentPrimaryActive : T.shared.accentPrimary) : Color(token: configuration.isPressed ? T.shared.bgTertiary : T.shared.bgPrimary), in: shape)
            .overlay { if !primary { shape.stroke(Color(token: T.shared.borderStrong)) } }
            .opacity(isEnabled ? 1 : 0.5)
            .contentShape(shape)
    }
}
