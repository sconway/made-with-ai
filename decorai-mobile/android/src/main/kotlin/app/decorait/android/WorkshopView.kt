package app.decorait.android

import android.annotation.SuppressLint
import android.content.Context
import android.opengl.GLES11Ext.GL_MAX_TEXTURE_MAX_ANISOTROPY_EXT
import android.opengl.GLES11Ext.GL_TEXTURE_MAX_ANISOTROPY_EXT
import android.opengl.GLES30.*
import android.opengl.GLSurfaceView
import android.view.MotionEvent
import app.decorait.core.WoodView
import app.decorait.core.image.Pixels
import app.decorait.core.wood.BoardMesh
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import javax.microedition.khronos.egl.EGL10
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.egl.EGLDisplay
import javax.microedition.khronos.opengles.GL10
import kotlin.math.roundToInt

/** The boards on the workshop floor, or a floor of a plan, drawn by the graphics chip only when something has changed. */
class WorkshopView(context: Context) : GLSurfaceView(context) {
    private val drawer = Drawer(resources.displayMetrics.density)
    var view: WoodView? = null
        set(value) { if (field !== value) { field = value; drawer.view = value; requestRender() } }

    init {
        setEGLContextClientVersion(3)
        setEGLConfigChooser(::chooseSmooth)
        setRenderer(drawer)
        renderMode = RENDERMODE_WHEN_DIRTY
    }

    /** Touches go to what's over it. */
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent) = false

    /** Four samples to a point where there are, so slanted sides aren't jagged. */
    private fun chooseSmooth(egl: EGL10, display: EGLDisplay): EGLConfig {
        val found = arrayOfNulls<EGLConfig>(1)
        val count = IntArray(1)
        for (samples in listOf(4, 0)) for (depth in listOf(24, 16)) {
            val wants = intArrayOf(EGL10.EGL_RED_SIZE, 8, EGL10.EGL_GREEN_SIZE, 8, EGL10.EGL_BLUE_SIZE, 8, EGL10.EGL_DEPTH_SIZE, depth, EGL10.EGL_RENDERABLE_TYPE, ES3, EGL10.EGL_SAMPLE_BUFFERS, if (samples > 0) 1 else 0, EGL10.EGL_SAMPLES, samples, EGL10.EGL_NONE)
            if (egl.eglChooseConfig(display, wants, found, 1, count) && count[0] > 0) return found[0]!!
        }
        error("No way to draw in 3D")
    }

    private class Drawer(private val density: Float) : Renderer {
        @Volatile var view: WoodView? = null
        private var floor = 0
        private var boards = 0
        private var covers = 0
        private var scene = 0
        private var shadows = 0
        /** How far from the sun what's nearest to it is, and what to draw that on. */
        private var map = 0
        private val page = IntArray(1)
        /** The floors' pictures the chip has, by whose they are. */
        private val pictures = mutableMapOf<String, Int>()
        private val buffers = IntArray(3)
        private var sent: BoardMesh? = null

        override fun onSurfaceCreated(gl: GL10?, config: EGLConfig?) {
            floor = program(FLOOR_AT, FLOOR)
            boards = program(BOARD_AT, BOARD)
            covers = program(SCENE_AT, "$SUNLIT$COVER")
            scene = program(SCENE_AT, "$SUNLIT$SCENE")
            shadows = program(SHADOW_AT, SHADOW)
            // Those went with the last surface.
            pictures.clear()
            glGenBuffers(3, buffers, 0)
            map = makeMap()
            val g = 5000f
            fill(0, floatArrayOf(-g, -g, -g, g, g, -g, g, g))
            sent = null
            glEnable(GL_DEPTH_TEST)
            glClearColor(0xEE / 255f, 0xF2 / 255f, 0xF7 / 255f, 1f)
        }

        private var height = 0
        override fun onSurfaceChanged(gl: GL10?, width: Int, height: Int) { this.height = height }

        override fun onDrawFrame(gl: GL10?) {
            val now = view
            if (now != null && sent !== now.mesh) {
                fill(1, now.mesh.corners)
                now.mesh.sun?.let { fill(2, it.corners); cast(now.mesh, it) }
                sent = now.mesh
            }
            glClear(GL_COLOR_BUFFER_BIT or GL_DEPTH_BUFFER_BIT)
            if (now == null) return
            val tall = (now.height * density).roundToInt()
            glViewport(0, height - tall, (now.width * density).roundToInt(), tall)
            if (now.ground) {
                use(floor, now)
                numbers(0, 0, 2, 2, 0)
                glDrawArrays(GL_TRIANGLE_STRIP, 0, 4)
            }
            val plain = if (now.mesh.sun == null) boards else scene
            use(plain, now)
            numbers(1, 0, 3, BoardMesh.STRIDE, 0)
            numbers(1, 1, 3, BoardMesh.STRIDE, 3)
            numbers(1, 2, 4, BoardMesh.STRIDE, 6)
            if (now.mesh.sun != null) {
                numbers(2, 3, 3, BoardMesh.Sun.STRIDE, 0)
                numbers(2, 4, 3, BoardMesh.Sun.STRIDE, 3)
                glActiveTexture(GL_TEXTURE1)
                glBindTexture(GL_TEXTURE_2D, map)
                glActiveTexture(GL_TEXTURE0)
            }
            glDrawArrays(GL_TRIANGLES, 0, now.mesh.solid)
            if (now.mesh.covers.isNotEmpty()) {
                use(covers, now)
                for (c in now.mesh.covers) {
                    glBindTexture(GL_TEXTURE_2D, pictures.getOrPut(c.id) { send(c.picture()) })
                    glDrawArrays(GL_TRIANGLES, c.from, c.count)
                }
                use(plain, now)
            }
            if (now.mesh.count > now.mesh.glass) {
                glEnable(GL_BLEND)
                glBlendColor(0f, 0f, 0f, BoardMesh.CLEAR)
                glBlendFuncSeparate(GL_CONSTANT_ALPHA, GL_ONE_MINUS_CONSTANT_ALPHA, GL_ZERO, GL_ONE)
                glDepthMask(false)
                glDrawArrays(GL_TRIANGLES, now.mesh.glass, now.mesh.count - now.mesh.glass)
                glDepthMask(true)
                glDisable(GL_BLEND)
            }
            for (slot in 1..4) glDisableVertexAttribArray(slot)
        }

        /** The house as the sun sees it: only when it has changed. */
        private fun cast(mesh: BoardMesh, sun: BoardMesh.Sun) {
            glBindFramebuffer(GL_FRAMEBUFFER, page[0])
            glViewport(0, 0, BoardMesh.Sun.SIDE, BoardMesh.Sun.SIDE)
            glClear(GL_DEPTH_BUFFER_BIT)
            glUseProgram(shadows)
            glUniformMatrix4fv(glGetUniformLocation(shadows, "sun"), 1, false, sun.matrix, 0)
            numbers(1, 0, 3, BoardMesh.STRIDE, 0)
            glDrawArrays(GL_TRIANGLES, sun.from, mesh.solid - sun.from)
            glBindFramebuffer(GL_FRAMEBUFFER, 0)
        }

        private fun makeMap(): Int {
            val made = IntArray(1)
            glGenTextures(1, made, 0)
            glBindTexture(GL_TEXTURE_2D, made[0])
            glTexStorage2D(GL_TEXTURE_2D, 1, GL_DEPTH_COMPONENT16, BoardMesh.Sun.SIDE, BoardMesh.Sun.SIDE)
            for ((what, how) in listOf(GL_TEXTURE_MIN_FILTER to GL_LINEAR, GL_TEXTURE_MAG_FILTER to GL_LINEAR, GL_TEXTURE_WRAP_S to GL_CLAMP_TO_EDGE, GL_TEXTURE_WRAP_T to GL_CLAMP_TO_EDGE, GL_TEXTURE_COMPARE_MODE to GL_COMPARE_REF_TO_TEXTURE, GL_TEXTURE_COMPARE_FUNC to GL_LEQUAL))
                glTexParameteri(GL_TEXTURE_2D, what, how)
            glGenFramebuffers(1, page, 0)
            glBindFramebuffer(GL_FRAMEBUFFER, page[0])
            glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, made[0], 0)
            glDrawBuffers(1, intArrayOf(GL_NONE), 0)
            check(glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE) { "No way to draw shadows" }
            glBindFramebuffer(GL_FRAMEBUFFER, 0)
            return made[0]
        }

        /** With smaller and smaller copies for what's far away, and sharp where it's seen nearly edge on. */
        private fun send(picture: Pixels): Int {
            val made = IntArray(1)
            glGenTextures(1, made, 0)
            glBindTexture(GL_TEXTURE_2D, made[0])
            glTexImage2D(GL_TEXTURE_2D, 0, GL_SRGB8_ALPHA8, picture.width, picture.height, 0, GL_RGBA, GL_UNSIGNED_BYTE, ByteBuffer.allocateDirect(picture.rgba.size).put(picture.rgba).apply { position(0) })
            glGenerateMipmap(GL_TEXTURE_2D)
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR_MIPMAP_LINEAR)
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR)
            if ("GL_EXT_texture_filter_anisotropic" in glGetString(GL_EXTENSIONS).orEmpty()) {
                val most = FloatArray(1)
                glGetFloatv(GL_MAX_TEXTURE_MAX_ANISOTROPY_EXT, most, 0)
                glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAX_ANISOTROPY_EXT, minOf(8f, most[0]))
            }
            return made[0]
        }

        private fun use(program: Int, now: WoodView) {
            glUseProgram(program)
            glUniformMatrix4fv(glGetUniformLocation(program, "camera"), 1, false, now.camera, 0)
            glUniform1f(glGetUniformLocation(program, "wide"), density)
            glUniform1i(glGetUniformLocation(program, "shadows"), 1)
        }

        private fun numbers(buffer: Int, slot: Int, count: Int, stride: Int, from: Int) {
            glBindBuffer(GL_ARRAY_BUFFER, buffers[buffer])
            glEnableVertexAttribArray(slot)
            glVertexAttribPointer(slot, count, GL_FLOAT, false, stride * 4, from * 4)
        }

        private fun fill(buffer: Int, numbers: FloatArray) {
            val all: FloatBuffer = ByteBuffer.allocateDirect(numbers.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().put(numbers)
            all.position(0)
            glBindBuffer(GL_ARRAY_BUFFER, buffers[buffer])
            glBufferData(GL_ARRAY_BUFFER, numbers.size * 4, all, GL_DYNAMIC_DRAW)
        }

        private fun program(corner: String, point: String): Int {
            val made = glCreateProgram()
            for ((type, text) in listOf(GL_VERTEX_SHADER to corner, GL_FRAGMENT_SHADER to point)) {
                val shader = glCreateShader(type)
                glShaderSource(shader, "#version 300 es\nprecision highp float;\n$text")
                glCompileShader(shader)
                glAttachShader(made, shader)
                glDeleteShader(shader)
            }
            glLinkProgram(made)
            val ok = IntArray(1)
            glGetProgramiv(made, GL_LINK_STATUS, ok, 0)
            check(ok[0] == GL_TRUE) { glGetProgramInfoLog(made) }
            return made
        }
    }

    // The same sums as WoodScene in the shared code, which makes the picture that's exported.
    private companion object {
        const val ES3 = 0x40

        const val FLOOR_AT = """
            layout(location = 0) in vec2 at;
            uniform mat4 camera;
            out vec2 place;
            void main() { place = at; gl_Position = camera * vec4(at.x, 0.0, at.y, 1.0); }"""

        const val FLOOR = """
            in vec2 place;
            uniform float wide;
            out vec4 color;
            float grid(vec2 v) {
                vec2 s = max(fwidth(v), 1e-6);
                vec2 on = clamp(1.0 + (wide - 1.0) * 0.5 - abs(v - floor(v + 0.5)) / s, 0.0, 1.0) * clamp(1.5 - s * wide * 3.0, 0.0, 1.0);
                return max(on.x, on.y);
            }
            void main() {
                vec3 c = mix(vec3(0.749, 0.765, 0.780), vec3(0.235, 0.275, 0.333), grid(place) * 0.18);
                color = vec4(mix(c, vec3(0.157, 0.196, 0.255), grid(place / 12.0) * 0.42), 1.0);
            }"""

        const val BOARD_AT = """
            layout(location = 0) in vec3 at;
            layout(location = 1) in vec3 paint;
            layout(location = 2) in vec4 side;
            uniform mat4 camera;
            out vec3 shade;
            out vec2 along;
            flat out vec2 size;
            void main() { shade = paint; along = side.xy; size = side.zw; gl_Position = camera * vec4(at, 1.0); }"""

        const val BOARD = """
            in vec3 shade;
            in vec2 along;
            flat in vec2 size;
            uniform float wide;
            out vec4 color;
            void main() {
                vec2 d = min(along, size - along) / max(fwidth(along), 1e-6);
                color = vec4(mix(vec3(0.165, 0.129, 0.094), shade, clamp(min(d.x, d.y) - (wide - 1.0) * 0.6, 0.0, 1.0)), 1.0);
            }"""

        const val SHADOW_AT = """
            layout(location = 0) in vec3 at;
            uniform mat4 sun;
            void main() { gl_Position = vec4((sun * vec4(at, 1.0)).xyz * 2.0 - 1.0, 1.0); }"""

        const val SHADOW = "void main() {}"

        const val SCENE_AT = """
            layout(location = 0) in vec3 at;
            layout(location = 1) in vec3 paint;
            layout(location = 2) in vec4 side;
            layout(location = 3) in vec3 unlit;
            layout(location = 4) in vec3 look;
            uniform mat4 camera;
            out vec3 shade;
            out vec3 dark;
            out vec3 from;
            out vec2 along;
            void main() { shade = paint; dark = unlit; from = look; along = side.xy; gl_Position = camera * vec4(at, 1.0); }"""

        /** How much of the sun gets there: 16 looks around it, so a shadow's edge is soft. */
        const val SUNLIT = """
            in vec3 shade;
            in vec3 dark;
            in vec3 from;
            in vec2 along;
            uniform highp sampler2DShadow shadows;
            float sunlit() {
                float all = 0.0;
                for (int i = 0; i < 16; i++) all += texture(shadows, from + vec3(vec2(i % 4, i / 4) * 2.0 - 3.0, 0.0) / float(${BoardMesh.Sun.SIDE}));
                return all / 16.0;
            }"""

        const val SCENE = """
            out vec4 color;
            void main() { color = vec4(mix(dark, shade, sunlit()), 1.0); }"""

        /** A floor's picture in the light on it, summed as light and then turned into screen color. */
        const val COVER = """
            uniform highp sampler2D picture;
            out vec4 color;
            void main() {
                vec3 light = clamp(texture(picture, along).rgb * mix(dark, shade, sunlit()), 0.0, 1.0);
                color = vec4(mix(light * 12.92, 1.055 * pow(light, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, light)), 1.0);
            }"""
    }
}
