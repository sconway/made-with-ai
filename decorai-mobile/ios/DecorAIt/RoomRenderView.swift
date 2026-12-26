import DecoraitCore
import SwiftUI

/// "Render a room": which room, where the camera stands, a style, and the pictures.
struct RoomRenderView: View {
    let renders: RenderStore
    @State private var picture: UIImage?
    @State private var said: String?
    private var state: RoomState { renders.state }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button { renders.model.close() } label: { Image(systemName: "chevron.left").font(.title3).frame(width: 44, height: 44).contentShape(.rect) }.accessibilityLabel("Back to the plan")
                Text("Render a room").font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
            }
            .foregroundStyle(Color(token: T.shared.textPrimary))
            GeometryReader { space in
                if space.size.width >= wideEnough {
                    HStack(alignment: .top, spacing: 0) {
                        ScrollView { stage.padding(T.shared.space4.pt) }
                        ScrollView { choices.padding(T.shared.space4.pt) }.frame(width: 360)
                    }
                } else {
                    ScrollView { VStack(alignment: .leading, spacing: T.shared.space3.pt) { stage; choices }.padding(.horizontal, T.shared.space4.pt).padding(.bottom, T.shared.space4.pt) }
                }
            }
            VStack(spacing: T.shared.space2.pt) {
                Text("Each render uses one premium generation and takes about a minute.").font(.footnote).secondary().multilineTextAlignment(.center)
                Button(state.button) { renders.model.render() }.buttonStyle(WideButton()).disabled(!state.canRender)
            }
            .padding(.horizontal, T.shared.space4.pt).padding(.vertical, T.shared.space2.pt)
            .background(Color(token: T.shared.bgSecondary).ignoresSafeArea(edges: .bottom))
        }
        .background(Color(token: T.shared.bgPrimary))
        .task(id: state.picture) { said = nil; picture = await PictureFile.read(state.picture, maxEdge: 1600) }
    }

    private var stage: some View {
        VStack(alignment: .leading, spacing: T.shared.space3.pt) {
            Color(token: T.shared.bgTertiary)
                .aspectRatio(1.5, contentMode: .fit)
                .overlay {
                    if state.picture != nil, let picture { Image(uiImage: picture).resizable().scaledToFit() }
                    else if state.views.isEmpty { Text("This room is too small to place a camera in.").padding() } else { ProgressView() }
                }
                .overlay(alignment: .bottom) {
                    if state.rendering {
                        HStack(spacing: T.shared.space3.pt) { ProgressView().tint(.white); Text(state.progress).foregroundStyle(.white) }
                            .frame(maxWidth: .infinity).padding(T.shared.space3.pt).background(Color(token: T.shared.surfaceOverlay))
                            .onAppear { AccessibilityNotification.Announcement(state.progress).post() }
                    }
                }
                .clipShape(.rect(cornerRadius: T.shared.radiusMd.pt))
                .accessibilityElement(children: .ignore).accessibilityLabel("\(state.caption). \(state.roomName)").accessibilityAddTraits(.isImage)
            Text(state.caption).font(.subheadline).secondary()
            Problem(text: state.error)
            if !state.renders.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: T.shared.space2.pt) {
                        Button("3D guide") { renders.model.showGuide() }.buttonStyle(Pill(look: state.shown == nil ? .chosen : .outlined))
                        ForEach(Array(state.renders.enumerated()), id: \.element.id) { i, render in
                            let on = state.shown?.id == render.id
                            Button { renders.model.show(render: render) } label: {
                                RoomPicture(path: render.picture, maxEdge: 300).frame(width: 84, height: 56).clipShape(.rect(cornerRadius: T.shared.radiusSm.pt))
                                    .overlay { RoundedRectangle(cornerRadius: T.shared.radiusSm.pt).strokeBorder(Color(token: on ? T.shared.accentPrimary : T.shared.borderSubtle), lineWidth: on ? 3 : 1) }
                            }
                            .buttonStyle(.plain).accessibilityLabel("Render \(i + 1): \(render.caption)").accessibilityAddTraits(on ? .isSelected : [])
                        }
                    }
                }
                .scrollIndicators(.hidden)
            }
            if let shown = state.shown {
                HStack {
                    ShareLink(item: URL(filePath: shown.picture)) { Text("Share") }.buttonStyle(Pill(look: .plain))
                    Button("Save to this phone") { Task { await save(shown.picture) } }.buttonStyle(Pill(look: .plain))
                }
                if let said { Text(said).font(.subheadline).secondary() }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var choices: some View {
        VStack(alignment: .leading, spacing: T.shared.space3.pt) {
            heading("Room")
            if let map = state.map {
                GeometryReader { space in
                    PlanPreview(drawing: map).contentShape(.rect).onTapGesture { at in
                        let fit = map.fit(in: space.size)
                        renders.model.tapMap(x: (at.x - fit.origin.x) / fit.scale, y: (at.y - fit.origin.y) / fit.scale)
                    }
                }
                .frame(height: 200).accessibilityHidden(true) // the buttons below do the same
            }
            ScrollView(.horizontal) {
                HStack(spacing: T.shared.space2.pt) {
                    ForEach(state.rooms, id: \.id) { room in
                        Button(room.name) { renders.model.pick(roomId: room.id) }.buttonStyle(Pill(look: room.id == state.roomId ? .chosen : .outlined))
                            .accessibilityAddTraits(room.id == state.roomId ? .isSelected : [])
                    }
                }
                .padding(.vertical, 2)
            }
            .scrollIndicators(.hidden)
            Text(state.facts).secondary()
            heading("Camera")
            if state.views.isEmpty { Text("This room is too small to place a camera in.") }
            ForEach(state.views, id: \.id) { view in choice(view.name, nil, [], view.id == state.viewId) { renders.model.stand(viewId: view.id) } }
            heading("Style")
            ForEach(PlanCatalog.shared.roomStyles, id: \.id) { style in choice(style.name, style.about, style.swatches, style.id == state.styleId) { renders.model.style(styleId: style.id) } }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func heading(_ text: String) -> some View { Text(text).font(.headline).accessibilityAddTraits(.isHeader) }

    private func choice(_ name: String, _ about: String?, _ swatches: [String], _ on: Bool, _ pick: @escaping () -> Void) -> some View {
        Button(action: pick) {
            HStack(spacing: T.shared.space3.pt) {
                if !swatches.isEmpty { HStack(spacing: 0) { ForEach(swatches, id: \.self) { Color(hex: $0).frame(width: 14, height: 28) } } }
                VStack(alignment: .leading) {
                    Text(name).fontWeight(on ? .semibold : .regular)
                    if let about { Text(about).font(.subheadline).secondary() }
                }
                .frame(maxWidth: .infinity, alignment: .leading).multilineTextAlignment(.leading)
            }
            .padding(.horizontal, T.shared.space3.pt).padding(.vertical, T.shared.space2.pt).frame(minHeight: 48)
            .overlay { RoundedRectangle(cornerRadius: T.shared.radiusMd.pt).strokeBorder(Color(token: on ? T.shared.accentPrimary : T.shared.borderSubtle), lineWidth: on ? 2 : 1) }
            .contentShape(.rect)
        }
        .buttonStyle(.plain).disabled(state.rendering).accessibilityAddTraits(on ? .isSelected : [])
    }

    private func save(_ path: String) async {
        switch await PhoneAlbum.save(URL(filePath: path)) {
        case .saved: said = "Saved to your photos."
        case .refused: said = "DecorAIt can’t add to your photos. You can allow it in Settings."
        case .failed: said = "The picture wasn’t saved. Try again in a moment."
        }
        if let said { AccessibilityNotification.Announcement(said).post() }
    }
}
