import DecoraitCore
import SwiftUI

/// Shows exactly what leaves the phone, before anything does.
struct ShareView: View {
    let share: ShareStore
    let onSignIn: () -> Void
    @State private var card: UIImage?
    @State private var copied = false
    private var state: ShareState { share.state }

    var body: some View {
        NavigationStack {
            Page {
                Color(token: T.shared.bgTertiary).frame(height: 300)
                    .overlay {
                        if let card {
                            Image(uiImage: card).resizable().scaledToFit().accessibilityLabel("Your room before and after, as it will be shared")
                        } else if state.error == nil { ProgressView() }
                    }
                    .clipShape(.rect(cornerRadius: T.shared.radiusMd.pt))
                if let path = state.card {
                    ShareLink(item: URL(filePath: path), message: Text(state.message), preview: SharePreview("DecorAIt", image: Image(uiImage: card ?? UIImage()))) { Text("Share picture") }
                        .buttonStyle(WideButton())
                }
                Problem(text: state.error)
                if let notice = state.notice { Text(notice).onChange(of: notice, initial: true) { AccessibilityNotification.Announcement(notice).post() } }
                if state.offersLinks { link }
                if !state.links.isEmpty { links }
            }
            .navigationTitle("Share this design")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { share.model.close() } } }
            .foregroundStyle(Color(token: T.shared.textPrimary))
            .background(Color(token: T.shared.bgPrimary))
        }
        .task(id: state.card) { card = await PictureFile.read(state.card, maxEdge: 1440) }
        .onChange(of: state.link) { copied = false }
    }

    @ViewBuilder private var link: some View {
        if !state.signedIn {
            Button("Sign in to create a link", action: onSignIn).buttonStyle(WideButton(primary: false))
        } else if let link = state.link {
            Text("Your link").font(.headline)
            HStack {
                Text(link).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                Button(copied ? "Copied" : "Copy") { UIPasteboard.general.string = link; copied = true }.link()
            }
            Text("Anyone with this link can see the picture.").font(.subheadline).secondary()
        } else {
            Button(state.busy ? "One moment…" : "Create a link") { share.model.createLink() }
                .buttonStyle(WideButton(primary: false)).disabled(state.busy || state.card == nil)
            Text("Anyone with the link can see this before-and-after picture. You can take it down at any time.").font(.subheadline).secondary()
        }
    }

    @ViewBuilder private var links: some View {
        Text(state.linksTitle).font(.headline).padding(.top, T.shared.space3.pt).accessibilityAddTraits(.isHeader)
        ForEach(state.links, id: \.id) { shared in
            HStack {
                VStack(alignment: .leading) {
                    Text(shared.address).font(.subheadline)
                    Text(shared.line).font(.subheadline).secondary()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Button("Stop sharing") { share.model.stop(id: shared.id) }.link().disabled(state.busy)
                    .accessibilityLabel("Stop sharing \(shared.address)")
            }
        }
    }
}

private extension View {
    func link() -> some View { foregroundStyle(Color(token: T.shared.accentPrimary)).frame(minWidth: 44, minHeight: 44) }
}
