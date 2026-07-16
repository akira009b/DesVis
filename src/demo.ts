// デモ素材: Canvas で生成する画像と、OfflineAudioContext で合成する 8 秒のビートループ。
// 素材がなくてもツールをすぐ試せるようにする。

export function makeDemoImage(): HTMLCanvasElement {
  const w = 1600
  const h = 1000
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')!

  const bg = g.createLinearGradient(0, 0, w, h)
  bg.addColorStop(0, '#1a1410')
  bg.addColorStop(1, '#0a0c14')
  g.fillStyle = bg
  g.fillRect(0, 0, w, h)

  const orbs: [number, number, number, string][] = [
    [0.3, 0.45, 340, '#e8743a'],
    [0.72, 0.35, 280, '#3a6ee8'],
    [0.55, 0.78, 320, '#e8b04b'],
  ]
  for (const [x, y, r, col] of orbs) {
    const rg = g.createRadialGradient(x * w, y * h, 0, x * w, y * h, r)
    rg.addColorStop(0, col)
    rg.addColorStop(1, 'rgba(0,0,0,0)')
    g.globalAlpha = 0.75
    g.fillStyle = rg
    g.fillRect(0, 0, w, h)
  }
  g.globalAlpha = 1

  g.fillStyle = '#f2ead8'
  g.textAlign = 'center'
  g.font = '600 150px "Futura", "Avenir Next", "Helvetica Neue", sans-serif'
  g.fillText('SOUND', w / 2, h / 2 - 40)
  g.fillText('& VISION', w / 2, h / 2 + 120)
  g.font = '24px ui-monospace, monospace'
  g.fillText('DESIGNVISUAL — DEMO MATERIAL', w / 2, h - 80)
  return c
}

export async function makeDemoAudio(): Promise<AudioBuffer> {
  const sr = 44100
  const dur = 8
  const ctx = new OfflineAudioContext(2, sr * dur, sr)
  const master = ctx.createGain()
  master.gain.value = 0.8
  master.connect(ctx.destination)
  const beat = 60 / 112

  // キック(低域担当)
  for (let t = 0; t < dur; t += beat) {
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.frequency.setValueAtTime(140, t)
    o.frequency.exponentialRampToValueAtTime(45, t + 0.12)
    g.gain.setValueAtTime(1, t)
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.35)
    o.connect(g)
    g.connect(master)
    o.start(t)
    o.stop(t + 0.4)
  }

  // ハイハット(高域担当)
  const noiseBuf = ctx.createBuffer(1, Math.floor(sr * 0.06), sr)
  const nd = noiseBuf.getChannelData(0)
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1
  for (let t = beat / 2; t < dur; t += beat) {
    const s = ctx.createBufferSource()
    s.buffer = noiseBuf
    const hp = ctx.createBiquadFilter()
    hp.type = 'highpass'
    hp.frequency.value = 7000
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.35, t)
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.05)
    s.connect(hp)
    hp.connect(g)
    g.connect(master)
    s.start(t)
  }

  // ベースライン(中低域担当)。
  // キックと同じタイミング(ビートの頭)で鳴らす: オフビートにすると低域だけを見たとき
  // ベースのアタックがキックと同等の山を作ってしまい、ビート検出(BeatDetector)が
  // 半拍ごとに誤発火する。減衰もキックより先に収まるよう速めにして、低域のダイナミック
  // レンジ(谷)をキック直前にしっかり作る。
  const notes = [55, 55, 65.4, 49]
  for (let bar = 0; bar * beat * 4 < dur; bar++) {
    for (let n = 0; n < 4; n++) {
      const t = bar * beat * 4 + n * beat
      if (t >= dur) break
      const o = ctx.createOscillator()
      o.type = 'sawtooth'
      o.frequency.value = notes[n] * 2
      const f = ctx.createBiquadFilter()
      f.type = 'lowpass'
      f.frequency.value = 500
      f.Q.value = 6
      const g = ctx.createGain()
      g.gain.setValueAtTime(0.16, t)
      g.gain.exponentialRampToValueAtTime(0.001, t + beat * 0.55)
      o.connect(f)
      f.connect(g)
      g.connect(master)
      o.start(t)
      o.stop(t + beat)
    }
  }

  // きらめきアルペジオ(高域担当)
  const arp = [880, 1174.7, 1318.5, 1760]
  for (let i = 0; ; i++) {
    const t = (i * beat) / 2 + beat / 4
    if (t >= dur - 0.2) break
    if (i % 4 === 3) continue
    const o = ctx.createOscillator()
    o.type = 'triangle'
    o.frequency.value = arp[i % arp.length]
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.12, t)
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.18)
    o.connect(g)
    g.connect(master)
    o.start(t)
    o.stop(t + 0.2)
  }

  return ctx.startRendering()
}

// 検証用デモ動画: Canvas アニメーションを MediaRecorder で 4 秒録画して webm Blob を作る。
// 素材ファイルなしで動画パイプラインを試せるようにする。
export async function makeDemoVideo(): Promise<Blob> {
  const c = document.createElement('canvas')
  c.width = 960
  c.height = 600
  const g = c.getContext('2d')!
  const stream = c.captureStream(30)
  const rec = new MediaRecorder(stream, { mimeType: 'video/webm' })
  const chunks: Blob[] = []
  rec.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data)
  }
  const done = new Promise<void>((res) => (rec.onstop = () => res()))
  rec.start()
  const t0 = performance.now()
  // タブが非表示だと requestAnimationFrame は呼ばれなくなる(録画対象はタブ切替中でも
  // 進行させたい)ため、間引かれても発火し続ける setTimeout でループを駆動する。
  await new Promise<void>((res) => {
    const draw = () => {
      const t = (performance.now() - t0) / 1000
      if (t > 4) {
        res()
        return
      }
      g.fillStyle = '#14121a'
      g.fillRect(0, 0, 960, 600)
      for (let i = 0; i < 5; i++) {
        g.fillStyle = ['#e8b04b', '#e8743a', '#3a6ee8'][i % 3]
        g.beginPath()
        g.arc(480 + Math.sin(t * 1.3 + i * 2) * 320, 300 + Math.cos(t * 1.7 + i) * 180, 60, 0, Math.PI * 2)
        g.fill()
      }
      g.fillStyle = '#f2ead8'
      g.font = '600 90px sans-serif'
      g.textAlign = 'center'
      g.fillText('MOTION', 480, 320)
      setTimeout(draw, 1000 / 30)
    }
    draw()
  })
  rec.stop()
  await done
  return new Blob(chunks, { type: 'video/webm' })
}

// シード付き乱数(mulberry32)。同じ seed からは毎回同じ数列が得られる。
function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const GEN_PALETTE = ['#e8b04b', '#e8743a', '#3a6ee8', '#8a4be8', '#4be8a0']

// シード付きジェネラティブ背景。素材なしでも毎回違う絵をすぐ試せるようにする。
export function makeGenerativeImage(seed: number): HTMLCanvasElement {
  const w = 1600
  const h = 1000
  const rnd = mulberry32(seed)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')!

  const bg = g.createLinearGradient(0, 0, w, h)
  bg.addColorStop(0, `hsl(${Math.floor(rnd() * 360)}, 30%, 8%)`)
  bg.addColorStop(1, `hsl(${Math.floor(rnd() * 360)}, 25%, 5%)`)
  g.fillStyle = bg
  g.fillRect(0, 0, w, h)

  const orbCount = 3 + Math.floor(rnd() * 5) // 3..7
  for (let i = 0; i < orbCount; i++) {
    const x = rnd() * w
    const y = rnd() * h
    const r = 120 + rnd() * 320
    const col = GEN_PALETTE[Math.floor(rnd() * GEN_PALETTE.length)]
    const rg = g.createRadialGradient(x, y, 0, x, y, r)
    rg.addColorStop(0, col)
    rg.addColorStop(1, 'rgba(0,0,0,0)')
    g.globalAlpha = 0.5 + rnd() * 0.3
    g.fillStyle = rg
    g.fillRect(0, 0, w, h)
  }
  g.globalAlpha = 1

  // 大きめの図形を1〜2個
  const shapeCount = 1 + Math.floor(rnd() * 2)
  for (let i = 0; i < shapeCount; i++) {
    const col = GEN_PALETTE[Math.floor(rnd() * GEN_PALETTE.length)]
    g.globalAlpha = 0.15 + rnd() * 0.15
    g.fillStyle = col
    if (rnd() > 0.5) {
      g.beginPath()
      g.arc(rnd() * w, rnd() * h, 100 + rnd() * 220, 0, Math.PI * 2)
      g.fill()
    } else {
      const rw = 200 + rnd() * 400
      const rh = 200 + rnd() * 400
      g.fillRect(rnd() * w - rw / 2, rnd() * h - rh / 2, rw, rh)
    }
  }
  g.globalAlpha = 1

  return c
}
