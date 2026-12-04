import { useEffect, useRef } from "react"
import { atmosphere, prefersReducedMotion } from "@/lib/atmosphere"

/*
 * The haze behind every page: layered, domain-warped noise in ink teal, drifting slowly, with a few
 * faint motes. Rendered at a fraction of the screen resolution (it is soft anyway) and at most 30 fps.
 * Without WebGL, or with reduced motion, the body's CSS gradient shows instead (reduced motion still
 * gets one still frame).
 */

const VERT = `
attribute vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }
`

const FRAG = `
precision mediump float;
uniform vec2 uRes;
uniform float uTime;
uniform float uScroll;
uniform float uPart;
uniform vec2 uFocus;
uniform float uMotes;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p = m * p;
    a *= 0.5;
  }
  return v;
}
float motes(vec2 p, float scale, float t, float seed) {
  vec2 g = p * scale + vec2(t * 0.11, -t * 0.23) + seed;
  vec2 id = floor(g);
  vec2 f = fract(g) - 0.5;
  float h = hash(id + seed);
  if (h < 0.9) return 0.0;
  vec2 o = vec2(hash(id + 3.1) - 0.5, hash(id + 7.7) - 0.5) * 0.6;
  o += 0.12 * vec2(sin(t * 0.7 + h * 40.0), cos(t * 0.5 + h * 30.0));
  float d = length(f - o);
  float tw = 0.55 + 0.45 * sin(t * (0.6 + h) + h * 60.0);
  return smoothstep(0.045, 0.0, d) * tw * (h - 0.9) / 0.1;
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec2 p = (frag - 0.5 * uRes) / uRes.y;
  p.y -= uScroll;
  float t = uTime;
  float s = t * 0.018;

  vec2 q = vec2(fbm(p * 1.25 + vec2(0.0, s)), fbm(p * 1.25 + vec2(5.2, -s * 0.8)));
  vec2 r = vec2(fbm(p * 1.6 + 3.2 * q + vec2(1.7, 9.2) + s * 0.7), fbm(p * 1.6 + 3.2 * q + vec2(8.3, 2.8) - s * 0.6));
  float f = fbm(p * 1.1 + 2.6 * r);

  vec2 uv = frag / uRes;
  vec3 deep = vec3(0.016, 0.075, 0.098);
  vec3 mid = vec3(0.04, 0.16, 0.19);
  float lift = smoothstep(1.15, 0.0, length((uv - vec2(0.5, 0.78)) * vec2(1.25, 1.6)));
  vec3 col = mix(deep, mid, lift * 0.9);

  // Big slow banks of haze, with brighter tendrils curling through them.
  float bank = smoothstep(0.2, 0.85, fbm(p * 0.55 + vec2(s * 0.5, -s * 0.3) + 7.0));
  float haze = smoothstep(0.28, 0.82, f) * (0.3 + 1.0 * bank);
  float wisp = pow(smoothstep(0.5, 0.95, r.y * 0.6 + f * 0.6), 2.0) * smoothstep(0.25, 0.75, q.x) * bank;
  vec3 hazeCol = mix(vec3(0.1, 0.3, 0.34), vec3(0.26, 0.5, 0.53), clamp(r.x * 1.2, 0.0, 1.0));

  vec2 fp = vec2((uFocus.x - 0.5) * uRes.x / uRes.y, 0.5 - uFocus.y);
  float d = length(p + vec2(0.0, uScroll) - fp);
  float part = uPart * smoothstep(0.7, 0.08, d);

  col += hazeCol * haze * 0.95 * (1.0 - part * 0.9);
  col += vec3(0.4, 0.7, 0.74) * wisp * 0.32 * (1.0 - part);
  col += vec3(0.5, 0.85, 0.9) * part * 0.05 * smoothstep(0.75, 0.2, d);

  vec2 v = (uv - 0.5) * vec2(1.0, 1.15);
  col *= mix(0.62, 1.0, smoothstep(0.95, 0.15, length(v)));

  float m = motes(p, 7.0, t, 0.0) + 0.7 * motes(p, 12.0, t * 0.8, 13.0);
  col += vec3(0.78, 0.92, 0.9) * m * 0.42 * uMotes;

  gl_FragColor = vec4(col, 1.0);
}
`

export function Atmosphere() {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const c = ref.current
    if (!c) return
    const gl = c.getContext("webgl", { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: "low-power", preserveDrawingBuffer: false })
    if (!gl) return
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null
    }
    const vs = compile(gl.VERTEX_SHADER, VERT)
    const fs = compile(gl.FRAGMENT_SHADER, FRAG)
    if (!vs || !fs) return
    const prog = gl.createProgram()!
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return
    gl.useProgram(prog)
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const loc = gl.getAttribLocation(prog, "a")
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
    const u = {
      res: gl.getUniformLocation(prog, "uRes"),
      time: gl.getUniformLocation(prog, "uTime"),
      scroll: gl.getUniformLocation(prog, "uScroll"),
      part: gl.getUniformLocation(prog, "uPart"),
      focus: gl.getUniformLocation(prog, "uFocus"),
      motes: gl.getUniformLocation(prog, "uMotes"),
    }

    const reduced = prefersReducedMotion()
    let raf = 0
    let last = 0
    let t = 40 + Math.random() * 60
    let part = 0
    let scroll = 0
    const size = () => {
      const small = window.innerWidth < 700
      const k = small ? 0.38 : 0.5
      c.width = Math.max(64, Math.round(window.innerWidth * k))
      c.height = Math.max(64, Math.round(window.innerHeight * k))
      gl.viewport(0, 0, c.width, c.height)
      gl.uniform1f(u.motes, small ? 0.75 : 1)
    }
    const render = () => {
      const s = atmosphere.get()
      gl.uniform2f(u.res, c.width, c.height)
      gl.uniform1f(u.time, t)
      gl.uniform1f(u.scroll, scroll)
      gl.uniform1f(u.part, part)
      gl.uniform2f(u.focus, s.focus[0], s.focus[1])
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      if (document.hidden) return
      if (now - last < 33) return
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0
      last = now
      const s = atmosphere.get()
      // Hold still behind a playing replay, but let the haze finish parting or closing.
      const target = s.part
      part += (target - part) * (1 - Math.exp(-3.5 * dt))
      const wantScroll = Math.min(2.5, window.scrollY / Math.max(1, window.innerHeight)) * 0.12
      const moving = Math.abs(target - part) > 0.002 || Math.abs(wantScroll - scroll) > 0.0005
      scroll += (wantScroll - scroll) * (1 - Math.exp(-6 * dt))
      if (s.still > 0 && !moving) return
      if (s.still === 0) t += dt
      render()
    }
    size()
    render()
    c.style.opacity = "1"
    const onResize = () => {
      size()
      render()
    }
    window.addEventListener("resize", onResize)
    if (!reduced) raf = requestAnimationFrame(frame)
    const lost = (e: Event) => {
      e.preventDefault()
      cancelAnimationFrame(raf)
      c.style.opacity = "0"
    }
    c.addEventListener("webglcontextlost", lost)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener("resize", onResize)
      c.removeEventListener("webglcontextlost", lost)
    }
  }, [])

  return (
    <canvas
      ref={ref}
      aria-hidden
      className="pointer-events-none fixed inset-0 -z-10 h-full w-full opacity-0 transition-opacity duration-1000"
    />
  )
}
