import DecoraitCore
import SwiftUI

private extension ScoreBand {
    var color: Color { Color(token: self == .good ? T.shared.statusSuccess : self == .fair ? T.shared.statusWarning : T.shared.statusError) }
    var background: Color { Color(token: self == .good ? T.shared.statusSuccessBg : self == .fair ? T.shared.statusWarningBg : T.shared.statusErrorBg) }
}

private extension View {
    func tertiary() -> some View { foregroundStyle(Color(token: T.shared.textTertiary)) }
}

/// Side by side, or stacked when the text is too large for that.
private struct Beside<Content: View>: View {
    var spacing: CGFloat = T.shared.space3.pt
    @ViewBuilder let content: Content
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: T.shared.space2.pt)) : AnyLayout(HStackLayout(spacing: spacing))
        layout { content }
    }
}

/// The feng shui report on a picture, and what can be made from it.
struct FengShuiView: View {
    let feng: FengShuiStore
    let room: RoomStore
    let premiumLeft: Int
    let onSignIn: () -> Void
    private var state: FengShuiState { feng.state }

    var body: some View {
        NavigationStack {
            Page {
                Text(state.subject).secondary()
                if state.loading {
                    VStack(spacing: T.shared.space3.pt) {
                        ProgressView().controlSize(.large)
                        Text("Analyzing your room…").font(.headline)
                        Text("This usually takes 5–10 seconds.").secondary()
                    }
                    .frame(maxWidth: .infinity).padding(.vertical, T.shared.space6.pt)
                    .accessibilityElement(children: .combine)
                }
                Problem(text: state.error)
                if state.needsSignIn {
                    Button("Sign in", action: onSignIn).buttonStyle(WideButton())
                } else if state.error != nil {
                    Button("Try again") { feng.model.ask() }.buttonStyle(WideButton())
                }
                if let report = state.report { content(report) }
            }
            .navigationTitle("Feng shui")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { feng.model.close() } } }
            .foregroundStyle(Color(token: T.shared.textPrimary))
            .background(Color(token: T.shared.bgPrimary))
        }
    }

    @ViewBuilder private func content(_ report: FengShuiReport) -> some View {
        if let photo = state.photo {
            RoomPicture(path: photo).aspectRatio(16 / 9, contentMode: .fit).clipShape(.rect(cornerRadius: T.shared.radiusMd.pt))
                .accessibilityElement().accessibilityLabel("Your room").accessibilityAddTraits(.isImage)
        }
        ReportView(report: report, appliesEach: state.appliesEach, canApply: !room.state.busy) { feng.model.apply(id: $0) }
        if state.applyAllLabel != nil || (state.appliesEach && report.suggestions.contains { $0.canApply }) {
            PremiumSwitch(isOn: Binding { room.state.premium } set: { room.model.setPremium(on: $0) }, signedIn: room.state.signedIn, left: premiumLeft)
        }
        if let all = state.applyAllLabel { Button(all) { feng.model.applyAll() }.buttonStyle(WideButton()).disabled(room.state.busy) }
        if !state.appliesEach { Button("Choose a style instead") { feng.model.close() }.buttonStyle(WideButton(primary: false)) }
    }
}

private struct ReportView: View {
    let report: FengShuiReport
    let appliesEach: Bool
    let canApply: Bool
    let onApply: (String) -> Void

    var body: some View {
        Beside(spacing: T.shared.space4.pt) {
            Ring(score: Int(report.score), band: report.band)
            Text(report.summaryText)
        }
        ForEach(report.measures, id: \.label) { measure in
            Beside {
                Text(measure.label).secondary().frame(maxWidth: .infinity, alignment: .leading)
                Meter(score: Int(measure.score), color: measure.band.color).frame(maxWidth: .infinity)
                Text("\(measure.score)").fontWeight(.semibold).monospacedDigit()
            }
            .accessibilityElement().accessibilityLabel("\(measure.label): \(measure.score) out of 10")
        }
        if !report.suggestions.isEmpty {
            Heading("Suggestions")
            ForEach(report.suggestions, id: \.id) { suggestion($0) }
        }
        if let praise = report.praise { Text(praise) }
        if !report.strengths.isEmpty {
            Heading("What’s working well")
            ForEach(report.strengths, id: \.self) { Text("• \($0)") }
        }
        if !report.elementRows.isEmpty {
            Heading("Five elements")
            Text(report.elementsText).secondary()
            ForEach(report.elementRows, id: \.id) { ElementView(row: $0) }
        }
    }

    private func suggestion(_ s: FengSuggestion) -> some View {
        VStack(alignment: .leading, spacing: T.shared.space2.pt) {
            Text(s.priorityLabel).font(.footnote.weight(.semibold)).foregroundStyle(s.priorityBand.color)
                .padding(.horizontal, T.shared.space2.pt).padding(.vertical, 2)
                .background(s.priorityBand.background, in: .capsule)
                .accessibilityLabel("\(s.priorityLabel) priority")
            Text(s.title).font(.headline)
            if !s.why.isEmpty { Text(s.why).secondary() }
            if !s.principle.isEmpty { Text(s.principle).font(.subheadline).tertiary() }
            if appliesEach || !s.canApply {
                if s.applied { Label("Applied", systemImage: "checkmark").font(.subheadline).foregroundStyle(Color(token: T.shared.statusSuccess)) }
                Text(s.where).font(.subheadline).tertiary()
            }
            if appliesEach, s.canApply {
                Button(s.applyLabel) { onApply(s.id) }.buttonStyle(WideButton(primary: false)).disabled(!canApply)
                    .accessibilityLabel("\(s.applyLabel): \(s.title)")
            }
        }
        .padding(T.shared.space3.pt)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).strokeBorder(Color(token: T.shared.borderSubtle)) }
    }
}

private struct ElementView: View {
    let row: FengElementRow
    private var element: FengElement { row.element }

    private var icon: String {
        switch row.id {
        case "wood": "leaf"
        case "fire": "flame"
        case "earth": "house"
        case "metal": "circle.circle"
        default: "drop"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: T.shared.space2.pt) {
            Beside {
                Image(systemName: icon).font(.system(size: 15)).foregroundStyle(Color(token: row.color))
                    .frame(width: 32, height: 32).background(Color(token: row.background), in: .circle)
                Text(row.label).font(.headline)
                Text(element.levelLabel).font(.subheadline).secondary().frame(maxWidth: .infinity, alignment: .leading)
                Text("\(element.score)/10").fontWeight(.semibold)
            }
            .accessibilityElement().accessibilityLabel("\(row.label): \(element.levelLabel), \(element.score) out of 10")
            Meter(score: Int(element.score), color: Color(token: row.color)).accessibilityHidden(true)
            if !element.summary.isEmpty { Text(element.summary) }
            if !element.present.isEmpty { Text("Present: \(element.presentText)").font(.subheadline).secondary() }
            if !element.add.isEmpty { Text("To strengthen: \(element.addText)").font(.subheadline).secondary() }
        }
        .padding(.vertical, T.shared.space1.pt)
    }
}

private struct Ring: View {
    let score: Int
    let band: ScoreBand

    var body: some View {
        ZStack {
            Circle().strokeBorder(Color(token: T.shared.borderSubtle), lineWidth: 7)
            Circle().inset(by: 3.5).trim(from: 0, to: Double(score) / 10).stroke(band.color, style: .init(lineWidth: 7, lineCap: .round)).rotationEffect(.degrees(-90))
            // The ring doesn't grow with the phone's text size, so neither does what's in it.
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text("\(score)").font(.system(size: 26, weight: .semibold)).foregroundStyle(band.color)
                Text("/10").font(.system(size: 12)).tertiary()
            }
        }
        .frame(width: 76, height: 76)
        .accessibilityElement().accessibilityLabel("Feng shui score \(score) out of 10")
    }
}

private struct Meter: View {
    let score: Int
    let color: Color

    var body: some View {
        GeometryReader { space in
            Capsule().fill(Color(token: T.shared.borderSubtle))
            Capsule().fill(color).frame(width: space.size.width * Double(score) / 10)
        }
        .frame(height: 6)
    }
}
