import DecoraitCore
import MetalKit
import SwiftUI

/// The boards on the workshop floor, or a floor of a plan, drawn by the graphics chip only when something has changed.
struct WorkshopView: UIViewRepresentable {
    let view: WoodView?

    func makeCoordinator() -> Drawer? { Drawer.make() }

    func makeUIView(context: Context) -> MTKView {
        let page = MTKView(frame: .zero, device: context.coordinator?.device)
        page.colorPixelFormat = Drawer.color
        page.depthStencilPixelFormat = Drawer.depth
        page.sampleCount = Drawer.samples
        page.clearColor = MTLClearColor(red: 0xEE / 255, green: 0xF2 / 255, blue: 0xF7 / 255, alpha: 1)
        page.isPaused = true
        page.enableSetNeedsDisplay = true
        page.contentMode = .redraw
        page.isUserInteractionEnabled = false
        page.delegate = context.coordinator
        return page
    }

    func updateUIView(_ page: MTKView, context: Context) {
        guard let drawer = context.coordinator, drawer.view !== view else { return }
        drawer.view = view
        page.setNeedsDisplay()
    }

    final class Drawer: NSObject, MTKViewDelegate {
        static let color = MTLPixelFormat.bgra8Unorm, depth = MTLPixelFormat.depth32Float, shadow = MTLPixelFormat.depth16Unorm, samples = 4
        let device: MTLDevice
        var view: WoodView?
        private let queue: MTLCommandQueue
        private let floor: MTLRenderPipelineState
        private let boards: MTLRenderPipelineState
        private let scene: MTLRenderPipelineState
        private let covers: MTLRenderPipelineState
        private let glass: MTLRenderPipelineState
        private let shadows: MTLRenderPipelineState
        private let nearer: MTLDepthStencilState
        /// Behind what's nearer, but in front of nothing.
        private let through: MTLDepthStencilState
        private var sent: BoardMesh?
        private var corners: MTLBuffer?
        private var shades: MTLBuffer?
        /// How far from the sun what's nearest to it is.
        private var map: MTLTexture?
        /// The floors' pictures the chip has, by whose they are.
        private var pictures: [String: MTLTexture] = [:]

        private init(device: MTLDevice, queue: MTLCommandQueue, floor: MTLRenderPipelineState, boards: MTLRenderPipelineState, scene: MTLRenderPipelineState, covers: MTLRenderPipelineState, glass: MTLRenderPipelineState, shadows: MTLRenderPipelineState, nearer: MTLDepthStencilState, through: MTLDepthStencilState) {
            self.device = device; self.queue = queue; self.floor = floor; self.boards = boards; self.scene = scene; self.covers = covers; self.glass = glass; self.shadows = shadows; self.nearer = nearer; self.through = through
            super.init()
        }

        /// nil where there's no graphics chip to ask.
        static func make() -> Drawer? {
            guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else { return nil }
            do {
                let library = try device.makeLibrary(source: shaders, options: nil)
                func pipeline(_ corner: String, _ point: String, clear: Bool = false) throws -> MTLRenderPipelineState {
                    let wants = MTLRenderPipelineDescriptor()
                    wants.vertexFunction = library.makeFunction(name: corner)
                    wants.fragmentFunction = library.makeFunction(name: point)
                    let paint = wants.colorAttachments[0]!
                    paint.pixelFormat = color
                    if clear {
                        paint.isBlendingEnabled = true
                        paint.sourceRGBBlendFactor = .blendAlpha; paint.destinationRGBBlendFactor = .oneMinusBlendAlpha
                        paint.sourceAlphaBlendFactor = .zero; paint.destinationAlphaBlendFactor = .one
                    }
                    wants.depthAttachmentPixelFormat = depth
                    wants.rasterSampleCount = samples
                    return try device.makeRenderPipelineState(descriptor: wants)
                }
                let cast = MTLRenderPipelineDescriptor()
                cast.vertexFunction = library.makeFunction(name: "shadowAt")
                cast.depthAttachmentPixelFormat = shadow
                let nearest = MTLDepthStencilDescriptor()
                nearest.depthCompareFunction = .less
                nearest.isDepthWriteEnabled = true
                guard let nearer = device.makeDepthStencilState(descriptor: nearest) else { return nil }
                nearest.isDepthWriteEnabled = false
                guard let through = device.makeDepthStencilState(descriptor: nearest) else { return nil }
                return try Drawer(device: device, queue: queue, floor: pipeline("floorAt", "floorColor"), boards: pipeline("boardAt", "boardColor"), scene: pipeline("sceneAt", "sceneColor"), covers: pipeline("sceneAt", "coverColor"), glass: pipeline("sceneAt", "sceneColor", clear: true), shadows: device.makeRenderPipelineState(descriptor: cast), nearer: nearer, through: through)
            } catch {
                assertionFailure("\(error)")
                return nil
            }
        }

        func mtkView(_: MTKView, drawableSizeWillChange _: CGSize) {}

        func draw(in page: MTKView) {
            guard let view, page.bounds.width > 0 else { return }
            for cover in view.mesh.covers where pictures[cover.id] == nil { pictures[cover.id] = send(cover.picture()) }
            guard let pass = page.currentRenderPassDescriptor, let drawable = page.currentDrawable,
                  let commands = queue.makeCommandBuffer() else { return }
            if sent !== view.mesh {
                sent = view.mesh
                // A new one each time: the chip may still be reading the last.
                corners = view.mesh.count == 0 ? nil : view.corners().withUnsafeBytes { device.makeBuffer(bytes: $0.baseAddress!, length: $0.count) }
                shades = nil
                if let corners, let sun = view.mesh.sun {
                    shades = sun.cornerData().withUnsafeBytes { device.makeBuffer(bytes: $0.baseAddress!, length: $0.count) }
                    cast(view.mesh, sun, corners, commands)
                }
            }
            guard let draw = commands.makeRenderCommandEncoder(descriptor: pass) else { return }
            let scale = page.drawableSize.width / page.bounds.width
            draw.setViewport(MTLViewport(originX: 0, originY: 0, width: view.width * scale, height: view.height * scale, znear: 0, zfar: 1))
            draw.setDepthStencilState(nearer)
            view.cameraData().withUnsafeBytes { draw.setVertexBytes($0.baseAddress!, length: $0.count, index: 1) }
            var wide = Float(scale)
            draw.setFragmentBytes(&wide, length: 4, index: 0)
            if view.ground {
                draw.setRenderPipelineState(floor)
                draw.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
            }
            if let corners {
                draw.setRenderPipelineState(shades == nil ? boards : scene)
                draw.setVertexBuffer(shades, offset: 0, index: 2)
                draw.setFragmentTexture(map, index: 1)
                draw.setVertexBuffer(corners, offset: 0, index: 0)
                draw.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: Int(view.mesh.solid))
                if !view.mesh.covers.isEmpty {
                    draw.setRenderPipelineState(covers)
                    for cover in view.mesh.covers {
                        guard let picture = pictures[cover.id] else { continue }
                        draw.setFragmentTexture(picture, index: 0)
                        draw.drawPrimitives(type: .triangle, vertexStart: Int(cover.from), vertexCount: Int(cover.count))
                    }
                }
                if view.mesh.count > view.mesh.glass {
                    draw.setRenderPipelineState(glass)
                    draw.setDepthStencilState(through)
                    draw.setBlendColor(red: 0, green: 0, blue: 0, alpha: BoardMesh.companion.CLEAR)
                    draw.drawPrimitives(type: .triangle, vertexStart: Int(view.mesh.glass), vertexCount: Int(view.mesh.count - view.mesh.glass))
                }
            }
            draw.endEncoding()
            commands.present(drawable)
            commands.commit()
        }

        /// The house as the sun sees it: only when it has changed.
        private func cast(_ mesh: BoardMesh, _ sun: BoardMesh.Sun, _ corners: MTLBuffer, _ commands: MTLCommandBuffer) {
            if map == nil {
                let side = Int(BoardMesh.SunCompanion.shared.SIDE)
                let wants = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: Self.shadow, width: side, height: side, mipmapped: false)
                wants.usage = [.renderTarget, .shaderRead]
                wants.storageMode = .private
                map = device.makeTexture(descriptor: wants)
            }
            let pass = MTLRenderPassDescriptor()
            pass.depthAttachment.texture = map
            pass.depthAttachment.loadAction = .clear
            pass.depthAttachment.clearDepth = 1
            pass.depthAttachment.storeAction = .store
            guard map != nil, let draw = commands.makeRenderCommandEncoder(descriptor: pass) else { return }
            draw.setRenderPipelineState(shadows)
            draw.setDepthStencilState(nearer)
            draw.setVertexBuffer(corners, offset: 0, index: 0)
            sun.matrixData().withUnsafeBytes { draw.setVertexBytes($0.baseAddress!, length: $0.count, index: 1) }
            if mesh.solid > sun.from { draw.drawPrimitives(type: .triangle, vertexStart: Int(sun.from), vertexCount: Int(mesh.solid - sun.from)) }
            draw.endEncoding()
        }

        /// With smaller and smaller copies for what's far away. It's there by the time anything sent later is drawn.
        private func send(_ picture: Pixels) -> MTLTexture? {
            let wide = Int(picture.width), high = Int(picture.height)
            let wants = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm_srgb, width: wide, height: high, mipmapped: true)
            guard let made = device.makeTexture(descriptor: wants), let commands = queue.makeCommandBuffer(), let copy = commands.makeBlitCommandEncoder() else { return nil }
            picture.dots().withUnsafeBytes { made.replace(region: MTLRegionMake2D(0, 0, wide, high), mipmapLevel: 0, withBytes: $0.baseAddress!, bytesPerRow: wide * 4) }
            copy.generateMipmaps(for: made)
            copy.endEncoding()
            commands.commit()
            return made
        }

        /// The same sums as WoodScene in the shared code, which makes the picture that's exported. Depth goes from 0 here, not -1.
        private static let shaders = """
        #include <metal_stdlib>
        using namespace metal;

        static float4 seen(constant float4x4 &camera, float3 at) { float4 p = camera * float4(at, 1); p.z = (p.z + p.w) / 2; return p; }

        struct Ground { float4 at [[position]]; float2 place; };
        vertex Ground floorAt(uint i [[vertex_id]], constant float4x4 &camera [[buffer(1)]]) {
            float2 p = float2(i & 1 ? 5000 : -5000, i & 2 ? 5000 : -5000);
            return { seen(camera, float3(p.x, 0, p.y)), p };
        }
        static float grid(float2 v, float wide) {
            float2 s = max(fwidth(v), 1e-6);
            float2 on = saturate(1 + (wide - 1) * 0.5 - abs(v - floor(v + 0.5)) / s) * saturate(1.5 - s * wide * 3);
            return max(on.x, on.y);
        }
        fragment float4 floorColor(Ground in [[stage_in]], constant float &wide [[buffer(0)]]) {
            float3 c = mix(float3(0.749, 0.765, 0.780), float3(0.235, 0.275, 0.333), grid(in.place, wide) * 0.18);
            return float4(mix(c, float3(0.157, 0.196, 0.255), grid(in.place / 12, wide) * 0.42), 1);
        }

        struct Corner { packed_float3 at; packed_float3 paint; packed_float2 along; packed_float2 size; };
        struct Side { float4 at [[position]]; float3 paint; float2 along; float2 size [[flat]]; };
        vertex Side boardAt(uint i [[vertex_id]], const device Corner *corners [[buffer(0)]], constant float4x4 &camera [[buffer(1)]]) {
            Corner c = corners[i];
            return { seen(camera, c.at), c.paint, c.along, c.size };
        }
        fragment float4 boardColor(Side in [[stage_in]], constant float &wide [[buffer(0)]]) {
            float2 d = min(in.along, in.size - in.along) / max(fwidth(in.along), 1e-6);
            return float4(mix(float3(0.165, 0.129, 0.094), in.paint, saturate(min(d.x, d.y) - (wide - 1) * 0.6)), 1);
        }

        // Down the picture here, which is up on Android's.
        vertex float4 shadowAt(uint i [[vertex_id]], const device Corner *corners [[buffer(0)]], constant float4x4 &sun [[buffer(1)]]) {
            float3 p = (sun * float4(corners[i].at, 1)).xyz;
            return float4(p.x * 2 - 1, 1 - p.y * 2, p.z, 1);
        }
        struct Shade { packed_float3 dark; packed_float3 look; };
        struct Lit { float4 at [[position]]; float3 paint; float3 dark; float3 look; float2 along; };
        vertex Lit sceneAt(uint i [[vertex_id]], const device Corner *corners [[buffer(0)]], constant float4x4 &camera [[buffer(1)]], const device Shade *shades [[buffer(2)]]) {
            Corner c = corners[i];
            return { seen(camera, c.at), c.paint, shades[i].dark, shades[i].look, c.along };
        }
        // How much of the sun gets there: 16 looks around it, so a shadow's edge is soft.
        static float sunlit(depth2d<float> shadows, float3 look) {
            constexpr sampler near(address::clamp_to_edge, filter::linear, compare_func::less_equal);
            float all = 0;
            for (int i = 0; i < 16; i++) all += shadows.sample_compare(near, look.xy + (float2(i % 4, i / 4) * 2 - 3) / shadows.get_width(), look.z);
            return all / 16;
        }
        fragment float4 sceneColor(Lit in [[stage_in]], depth2d<float> shadows [[texture(1)]]) {
            return float4(mix(in.dark, in.paint, sunlit(shadows, in.look)), 1);
        }
        // A floor's picture in the light on it, summed as light and then turned into screen color.
        fragment float4 coverColor(Lit in [[stage_in]], texture2d<float> picture [[texture(0)]], depth2d<float> shadows [[texture(1)]]) {
            constexpr sampler near(address::repeat, filter::linear, mip_filter::linear, max_anisotropy(8));
            float3 light = saturate(picture.sample(near, in.along).rgb * mix(in.dark, in.paint, sunlit(shadows, in.look)));
            return float4(mix(light * 12.92, 1.055 * pow(light, 1 / 2.4) - 0.055, step(0.0031308, light)), 1);
        }
        """
    }
}
