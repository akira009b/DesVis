// 書き出し(MP4)用のオフライン音声解析。
// AudioBuffer 全体に対し、fps 間隔でフレームごとの low/mid/high/level シグナルを事前計算する。
// AnalyserNode が使えない(リアルタイム再生していない)ため、自前の FFT で dB スケールを近似する。

import {
  ATTACK,
  BAND_GAINS,
  BANDS,
  BeatDetector,
  LEVEL_GAIN,
  RELEASE,
  VIZ_BINS,
  VIZ_MAX_HZ,
  VIZ_MIN_HZ,
  type SignalKey,
} from './engine'

export type FrameSignals = Record<SignalKey, number>

export interface OfflineFrame {
  signals: FrameSignals
  viz: Uint8Array // 512 bytes: スペクトラム256 + 波形256(renderer.setSpectrum() にそのまま渡せる)
}

const FFT_SIZE = 2048

// 反復版 radix-2 Cooley-Tukey FFT(in-place, decimation-in-time)。n は2の冪であること。
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wr = Math.cos(ang)
    const wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let curWr = 1
      let curWi = 0
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j]
        const ui = im[i + j]
        const vr = re[i + j + len / 2] * curWr - im[i + j + len / 2] * curWi
        const vi = re[i + j + len / 2] * curWi + im[i + j + len / 2] * curWr
        re[i + j] = ur + vr
        im[i + j] = ui + vi
        re[i + j + len / 2] = ur - vr
        im[i + j + len / 2] = ui - vi
        const nextWr = curWr * wr - curWi * wi
        const nextWi = curWr * wi + curWi * wr
        curWr = nextWr
        curWi = nextWi
      }
    }
  }
}

function hannWindow(n: number): Float64Array {
  const w = new Float64Array(n)
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))
  return w
}

// 周波数レンジ(Hz) → FFT ビン番号レンジ([lo, hi))
function binRange(rangeHz: readonly [number, number], sampleRate: number, n: number): [number, number] {
  const a = Math.max(Math.floor((rangeHz[0] * n) / sampleRate), 0)
  const b = Math.min(Math.ceil((rangeHz[1] * n) / sampleRate), Math.floor(n / 2))
  return [a, Math.max(b, a + 1)]
}

export function computeOfflineFrames(
  buffer: AudioBuffer,
  fps: number,
  start: number,
  end: number,
  lfoPeriod = 4,
): OfflineFrame[] {
  const sr = buffer.sampleRate
  const len = buffer.length
  const nCh = buffer.numberOfChannels
  const mono = new Float32Array(len)
  for (let ch = 0; ch < nCh; ch++) {
    const data = buffer.getChannelData(ch)
    for (let i = 0; i < len; i++) mono[i] += data[i] / nCh
  }

  const N = FFT_SIZE
  const window = hannWindow(N)
  const lowBins = binRange(BANDS.low, sr, N)
  const midBins = binRange(BANDS.mid, sr, N)
  const highBins = binRange(BANDS.high, sr, N)

  const total = Math.max(Math.ceil((end - start) * fps), 0)
  const out: OfflineFrame[] = []
  const re = new Float64Array(N)
  const im = new Float64Array(N)
  const rawWave = new Float64Array(N)
  const signals: FrameSignals = { low: 0, mid: 0, high: 0, level: 0, beat: 0, time: 0, lfo: 0 }
  const half = N / 2
  const beatDetector = new BeatDetector()
  const dt = 1 / fps

  const binDb = (b: number) => {
    const mag = Math.sqrt(re[b] * re[b] + im[b] * im[b])
    const db = 20 * Math.log10((2 * mag) / (N * 0.5) + 1e-12)
    return Math.min(Math.max((db + 100) / 70, 0), 1)
  }
  const bandAvg = (lo: number, hi: number) => {
    let sum = 0
    for (let b = lo; b < hi; b++) sum += binDb(b)
    return hi > lo ? sum / (hi - lo) : 0
  }

  for (let i = 0; i < total; i++) {
    const t = start + i / fps
    const center = Math.round(t * sr)
    re.fill(0)
    im.fill(0)
    let rms = 0
    let count = 0
    for (let k = 0; k < N; k++) {
      const idx = center - half + k
      const s = idx >= 0 && idx < len ? mono[idx] : 0
      rawWave[k] = s
      re[k] = s * window[k]
      if (idx >= 0 && idx < len) {
        rms += s * s
        count++
      }
    }
    fft(re, im)

    const target: Record<'low' | 'mid' | 'high' | 'level', number> = {
      low: Math.min(bandAvg(...lowBins) * BAND_GAINS.low, 1),
      mid: Math.min(bandAvg(...midBins) * BAND_GAINS.mid, 1),
      high: Math.min(bandAvg(...highBins) * BAND_GAINS.high, 1),
      level: Math.min(Math.sqrt(count ? rms / count : 0) * LEVEL_GAIN, 1),
    }
    for (const key of Object.keys(target) as (keyof typeof target)[]) {
      const v = target[key]
      const s = signals[key]
      signals[key] = s + (v - s) * (v > s ? ATTACK : RELEASE)
    }
    // プレビュー側(engine.ts の update())と同じく、スムージング前の生の低域値を渡す
    signals.beat = beatDetector.update(target.low, dt)

    // TIME/LFO はプレビュー側(engine.ts の update())と同じ式。絶対時間 t を使うことで
    // 書き出し範囲(start/end)に関わらず LFO の位相がプレビューと一致する。
    signals.time = end > start ? Math.min(Math.max((t - start) / (end - start), 0), 1) : 0
    signals.lfo = 0.5 + 0.5 * Math.sin((2 * Math.PI * t) / Math.max(lfoPeriod, 0.1))

    // ビジュアライザ用データ: プレビュー側(engine.ts)と同じ対数スケールマッピングで
    // スペクトラム(0..255)と波形(0..255、128中心)を256点ずつ生成する
    const viz = new Uint8Array(VIZ_BINS * 2)
    for (let b = 0; b < VIZ_BINS; b++) {
      const hz = VIZ_MIN_HZ * Math.pow(VIZ_MAX_HZ / VIZ_MIN_HZ, b / (VIZ_BINS - 1))
      const bin = Math.min(Math.max(Math.round((hz * N) / sr), 0), N / 2 - 1)
      viz[b] = Math.round(binDb(bin) * 255)
      const wIdx = Math.floor((b / VIZ_BINS) * N)
      viz[VIZ_BINS + b] = Math.min(Math.max(Math.round(rawWave[wIdx] * 127 + 128), 0), 255)
    }

    out.push({ signals: { ...signals }, viz })
  }
  return out
}
