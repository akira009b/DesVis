// WebGL2 シェーダーチェーンレンダラー。
// ソーステクスチャ → エフェクトパス(ピンポンFBO)を経て常に FBO に着地させ、
// 画面表示時はその結果を blit、書き出し時は readPixels する。
// フィードバック効果用に「前フレームの最終出力」を u_prev として毎パスに渡す。

import { EFFECTS } from '../effects'

export interface ResolvedEffect {
  type: string
  uniforms: Record<string, number>
}

const VERT = `#version 300 es
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`

const HEADER = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_tex;
uniform sampler2D u_prev;
uniform sampler2D u_fft;
uniform sampler2D u_overlay;
uniform vec2 u_resolution;
uniform float u_time;
`

const COPY_FRAG = `void main() { outColor = texture(u_tex, v_uv); }`

// チェーン先頭に暗黙挿入する内部パス。(a) ソース→出力アスペクトの cover-fit クロップ、
// (b) テキストオーバーレイ合成を行う。エフェクトスタックの UI には現れない。
const COMPOSE_FRAG = `
uniform float u_srcAspect;
uniform float u_dstAspect;
uniform float u_hasOverlay;
void main() {
  vec2 uv = v_uv;
  if (u_srcAspect > u_dstAspect) {
    uv.x = 0.5 + (uv.x - 0.5) * (u_dstAspect / u_srcAspect);
  } else {
    uv.y = 0.5 + (uv.y - 0.5) * (u_srcAspect / u_dstAspect);
  }
  vec4 c = texture(u_tex, clamp(uv, 0.0, 1.0));
  if (u_hasOverlay > 0.5) {
    vec4 o = texture(u_overlay, v_uv);
    c.rgb = mix(c.rgb, o.rgb, o.a);
  }
  outColor = c;
}`

interface Pass {
  prog: WebGLProgram
  locs: Map<string, WebGLUniformLocation | null>
}

interface Fbo {
  fb: WebGLFramebuffer
  tex: WebGLTexture
  w: number
  h: number
}

export class Renderer {
  readonly gl: WebGL2RenderingContext
  private passes = new Map<string, Pass>()
  private fbos: (Fbo | null)[] = [null, null]
  private prevFbo: Fbo | null = null
  private prevBlank: WebGLTexture
  private fftTex: WebGLTexture
  private overlayBlank: WebGLTexture
  private overlayTex: WebGLTexture | null = null
  private composeFbo: Fbo | null = null
  private srcTex: WebGLTexture | null = null
  srcW = 0
  srcH = 0

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2')
    if (!gl) throw new Error('WebGL2 に対応していないブラウザです')
    this.gl = gl
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    // フルスクリーントライアングル
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.compile('copy', COPY_FRAG)
    this.compile('_compose', COMPOSE_FRAG)
    for (const def of Object.values(EFFECTS)) this.compile(def.type, def.frag)

    this.prevBlank = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, this.prevBlank)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]))
    this.setTexParams()

    this.fftTex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, this.fftTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 2, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(256 * 2))
    this.setTexParams()

    this.overlayBlank = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, this.overlayBlank)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]))
    this.setTexParams()
  }

  // テキストレイヤー等の Canvas をオーバーレイとしてアップロードする。null で解除。
  setOverlay(canvas: HTMLCanvasElement | null) {
    const gl = this.gl
    if (this.overlayTex) {
      gl.deleteTexture(this.overlayTex)
      this.overlayTex = null
    }
    if (!canvas) return
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    this.setTexParams()
    this.overlayTex = tex
  }

  // 毎フレームの FFT データ(256スペクトラム + 256波形 = 512 bytes)を u_fft テクスチャへ反映する
  setSpectrum(data: Uint8Array) {
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.fftTex)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 2, gl.RED, gl.UNSIGNED_BYTE, data)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
  }

  get hasSource() {
    return !!this.srcTex
  }

  setSource(img: TexImageSource, w: number, h: number) {
    const gl = this.gl
    if (this.srcTex) gl.deleteTexture(this.srcTex)
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    this.setTexParams()
    this.srcTex = tex
    this.srcW = w
    this.srcH = h
    this.resetFeedback()
  }

  // 動画の現在フレームでソーステクスチャを更新する。サイズが変われば再確保する。
  uploadVideoFrame(video: HTMLVideoElement) {
    const w = video.videoWidth
    const h = video.videoHeight
    if (w === 0 || h === 0) return
    if (!this.srcTex || this.srcW !== w || this.srcH !== h) {
      this.setSource(video, w, h)
      return
    }
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.srcTex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
  }

  // フィードバック(残像)の蓄積をリセットする(新規ソース読み込み時・書き出し開始時に呼ぶ)
  resetFeedback() {
    if (!this.prevFbo) return
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.prevFbo.fb)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  renderToScreen(effects: ResolvedEffect[], time: number, w: number, h: number) {
    if (!this.srcTex) return
    const result = this.runChain(effects, time, w, h)
    this.blit(null, result.tex, time, w, h)
  }

  // 全パスをFBOで実行し、最終結果のピクセルを返す(書き出し用・上下反転済み)
  renderToPixels(effects: ResolvedEffect[], time: number, w: number, h: number): Uint8ClampedArray<ArrayBuffer> {
    const gl = this.gl
    const result = this.runChain(effects, time, w, h)
    const px = new Uint8Array(w * h * 4)
    gl.bindFramebuffer(gl.FRAMEBUFFER, result.fb)
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    const flipped = new Uint8ClampedArray(w * h * 4)
    const row = w * 4
    for (let y = 0; y < h; y++) {
      flipped.set(px.subarray(y * row, y * row + row), (h - 1 - y) * row)
    }
    return flipped
  }

  // エフェクトチェーンをピンポンFBOで実行し、最終結果を保持するFboを返す。
  // 併せて「前フレーム最終出力」(u_prev)を次回用に更新する。
  private runChain(effects: ResolvedEffect[], time: number, w: number, h: number): Fbo {
    const gl = this.gl
    if (!this.srcTex) throw new Error('ソースが読み込まれていません')
    const chain: ResolvedEffect[] = effects.length ? effects : [{ type: 'copy', uniforms: {} }]
    let read: WebGLTexture = this.srcTex

    // ソースと出力のアスペクト比が違う、またはテキスト等のオーバーレイがある場合のみ、
    // チェーン先頭に cover-fit クロップ + オーバーレイ合成パスを挿入する。
    const srcAspect = this.srcW / this.srcH
    const dstAspect = w / h
    if (this.overlayTex || Math.abs(srcAspect - dstAspect) > 0.005) {
      const cfbo = this.getComposeFbo(w, h)
      gl.bindFramebuffer(gl.FRAMEBUFFER, cfbo.fb)
      this.runPass(
        '_compose',
        this.srcTex,
        { srcAspect, dstAspect, hasOverlay: this.overlayTex ? 1 : 0 },
        time,
        w,
        h,
      )
      read = cfbo.tex
    }

    let result = this.getFbo(0, w, h)
    for (let i = 0; i < chain.length; i++) {
      const f = this.getFbo(i % 2, w, h)
      gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb)
      this.runPass(chain[i].type, read, chain[i].uniforms, time, w, h)
      read = f.tex
      result = f
    }
    // 前フレーム更新: prevFbo.tex を読みながら同時に書くと feedback loop エラーになるため、
    // u_prev を一切バインドしない専用の blit で result.tex → prevFbo にコピーする。
    const prev = this.getPrevFbo(w, h)
    this.blit(prev.fb, result.tex, time, w, h)
    return result
  }

  private runPass(type: string, tex: WebGLTexture, uniforms: Record<string, number>, time: number, w: number, h: number) {
    const gl = this.gl
    const pass = this.passes.get(type)
    if (!pass) return
    gl.useProgram(pass.prog)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.uniform1i(this.loc(pass, 'u_tex'), 0)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.prevFbo ? this.prevFbo.tex : this.prevBlank)
    gl.uniform1i(this.loc(pass, 'u_prev'), 1)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, this.fftTex)
    gl.uniform1i(this.loc(pass, 'u_fft'), 2)
    gl.activeTexture(gl.TEXTURE3)
    gl.bindTexture(gl.TEXTURE_2D, this.overlayTex ?? this.overlayBlank)
    gl.uniform1i(this.loc(pass, 'u_overlay'), 3)
    gl.uniform2f(this.loc(pass, 'u_resolution'), w, h)
    gl.uniform1f(this.loc(pass, 'u_time'), time)
    for (const [k, v] of Object.entries(uniforms)) {
      gl.uniform1f(this.loc(pass, 'u_' + k), v)
    }
    gl.viewport(0, 0, w, h)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  // u_prev を一切参照しない単純コピー(prevFbo 更新・画面blit専用。feedback loop を避ける)
  private blit(destFb: WebGLFramebuffer | null, tex: WebGLTexture, time: number, w: number, h: number) {
    const gl = this.gl
    const pass = this.passes.get('copy')!
    gl.bindFramebuffer(gl.FRAMEBUFFER, destFb)
    gl.useProgram(pass.prog)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.uniform1i(this.loc(pass, 'u_tex'), 0)
    gl.uniform2f(this.loc(pass, 'u_resolution'), w, h)
    gl.uniform1f(this.loc(pass, 'u_time'), time)
    gl.viewport(0, 0, w, h)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  // ピンポン FBO・prevFbo とは別枠の compose 専用 FBO。書き先が衝突しないよう分離する。
  private getComposeFbo(w: number, h: number): Fbo {
    let f = this.composeFbo
    if (f && f.w === w && f.h === h) return f
    if (f) this.deleteFbo(f)
    f = this.createFbo(w, h)
    this.composeFbo = f
    return f
  }

  private getFbo(i: number, w: number, h: number): Fbo {
    let f = this.fbos[i]
    if (f && f.w === w && f.h === h) return f
    if (f) this.deleteFbo(f)
    f = this.createFbo(w, h)
    this.fbos[i] = f
    return f
  }

  private getPrevFbo(w: number, h: number): Fbo {
    let f = this.prevFbo
    if (f && f.w === w && f.h === h) return f
    if (f) this.deleteFbo(f)
    f = this.createFbo(w, h)
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    this.prevFbo = f
    return f
  }

  private createFbo(w: number, h: number): Fbo {
    const gl = this.gl
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    this.setTexParams()
    const fb = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return { fb, tex, w, h }
  }

  private deleteFbo(f: Fbo) {
    this.gl.deleteFramebuffer(f.fb)
    this.gl.deleteTexture(f.tex)
  }

  private setTexParams() {
    const gl = this.gl
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }

  private compile(type: string, fragBody: string) {
    const gl = this.gl
    const vs = this.shader(gl.VERTEX_SHADER, VERT)
    const fs = this.shader(gl.FRAGMENT_SHADER, HEADER + fragBody)
    const prog = gl.createProgram()!
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`shader link (${type}): ${gl.getProgramInfoLog(prog)}`)
    }
    this.passes.set(type, { prog, locs: new Map() })
  }

  private shader(kind: number, src: string) {
    const gl = this.gl
    const s = gl.createShader(kind)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(s) ?? 'shader compile error')
    }
    return s
  }

  private loc(pass: Pass, name: string) {
    if (!pass.locs.has(name)) {
      pass.locs.set(name, this.gl.getUniformLocation(pass.prog, name))
    }
    return pass.locs.get(name)!
  }
}
