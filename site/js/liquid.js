// Draws drops that run into each other. Every drop adds a soft field to one picture; where the sum is over
// a limit there is liquid, in the mixed colour of the drops that are near.
export const STRIDE = 12 // x, y, radius, tail, direction x and y, reach, spare, r, g, b, spare

const DROP_VS = `#version 300 es
layout(location=0) in vec2 corner;
layout(location=1) in vec4 a;
layout(location=2) in vec4 b;
layout(location=3) in vec4 c;
uniform vec2 view;
out vec2 p; flat out vec4 s; flat out vec3 ink;
void main() {
  float r = a.z, h = a.w, reach = b.z, pad = r + reach;
  // The tail points along b.xy. p is in the drop's own frame, y along the tail.
  float y = mix(-pad, max(r, h + r * .12) + reach, corner.y);
  p = vec2(corner.x * pad, y);
  vec2 at = a.xy + p.x * vec2(b.y, -b.x) + p.y * b.xy;
  s = vec4(r, h, reach, 0.); ink = c.rgb;
  gl_Position = vec4(at / view * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}`
const DROP_FS = `#version 300 es
precision highp float;
in vec2 p; flat in vec4 s; flat in vec3 ink;
out vec4 o;
float drop(vec2 q, float r1, float r2, float h) {
  if (h <= r1 - r2) return length(q) - r1;
  // The flanks bend inwards a little, as those of a falling drop do.
  float up = sin(3.1416 * clamp(q.y / h, 0., 1.));
  q.x = abs(q.x) * (1. + .3 * up * up);
  float b = (r1 - r2) / h, a = sqrt(1. - b * b), k = dot(q, vec2(-b, a));
  if (k < 0.) return length(q) - r1;
  if (k > a * h) return length(q - vec2(0., h)) - r2;
  return dot(q, vec2(a, b)) - r1;
}
void main() {
  float d = drop(p, s.x, min(s.x * .12, 7.), s.y), w = max(0., 1. - d / s.z);
  w = min(.25 * w * w, 60.);
  if (w <= 0.) discard;
  o = vec4(ink * w, w);
}`
const POUR_VS = `#version 300 es
layout(location=0) in vec2 corner; out vec2 uv;
void main() { uv = vec2(corner.x * .5 + .5, corner.y); gl_Position = vec4(corner.x, corner.y * 2. - 1., 0., 1.); }`
const POUR_FS = `#version 300 es
precision highp float;
uniform sampler2D field; in vec2 uv; out vec4 o;
void main() {
  vec4 f = texture(field, uv);
  float w = sqrt(f.a), e = max(fwidth(w) * .75, .004), a = smoothstep(.5 - e, .5 + e, w);
  o = vec4(f.rgb / max(f.a, 1e-4), 1.) * a;
}`

export class Liquid {
  constructor(canvas, most) {
    this.canvas = canvas
    this.data = new Float32Array(most * STRIDE)
    const gl = this.gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, premultipliedAlpha: true, powerPreference: 'high-performance' })
    if (!gl) throw new Error('no WebGL')
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('no float pictures')
    this.drop = this.program(DROP_VS, DROP_FS)
    this.pour = this.program(POUR_VS, POUR_FS)
    this.view = gl.getUniformLocation(this.drop, 'view')
    this.square = gl.createVertexArray()
    gl.bindVertexArray(this.square)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, 0, 1, 0, -1, 1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW)
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(i + 1)
      gl.vertexAttribPointer(i + 1, 4, gl.FLOAT, false, STRIDE * 4, i * 16)
      gl.vertexAttribDivisor(i + 1, 1)
    }
    this.picture = gl.createTexture()
    this.frame = gl.createFramebuffer()
  }

  program(vs, fs) {
    const gl = this.gl, p = gl.createProgram()
    for (const [kind, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(kind)
      gl.shaderSource(s, source)
      gl.compileShader(s)
      gl.attachShader(p, s)
    }
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'shader')
    return p
  }

  /** At most `pixels` pixels, so that a large screen stays fast. */
  size(w, h, pixels) {
    const gl = this.gl, k = Math.min(devicePixelRatio || 1, 2, Math.sqrt(pixels / (w * h)))
    this.w = w
    this.h = h
    const cw = this.canvas.width = Math.round(w * k), ch = this.canvas.height = Math.round(h * k)
    gl.bindTexture(gl.TEXTURE_2D, this.picture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, cw, ch, 0, gl.RGBA, gl.HALF_FLOAT, null)
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.picture, 0)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('no float pictures')
    gl.viewport(0, 0, cw, ch)
  }

  draw(count) {
    const gl = this.gl
    gl.bindVertexArray(this.square)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if (count) {
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE)
      gl.useProgram(this.drop)
      gl.uniform2f(this.view, this.w, this.h)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, count * STRIDE)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count)
    }
    gl.disable(gl.BLEND)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.useProgram(this.pour)
    gl.bindTexture(gl.TEXTURE_2D, this.picture)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }
}
