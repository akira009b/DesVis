// Web Audio API によるオーディオ再生 + リアルタイム解析。
// 低域/中域/高域/全体音量の 4 シグナル (0..1) を毎フレーム更新する。

export type SignalKey = 'low' | 'mid' | 'high' | 'level' | 'beat' | 'time' | 'lfo'

export const SIGNAL_LABELS: Record<SignalKey, string> = {
  low: 'LOW',
  mid: 'MID',
  high: 'HIGH',
  level: 'VOL',
  beat: 'BEAT',
  time: 'TIME',
  lfo: 'LFO',
}

// メーター表示の対象(TIME/LFO は瞬間値のメーター表示に向かないため対象外)
export const METER_KEYS: SignalKey[] = ['low', 'mid', 'high', 'level', 'beat']

// プレビュー(AnalyserNode)とオフライン書き出し(audio/offline.ts の自前FFT)の
// 両方で共有する解析定数。値を変える場合は両方の見た目が一致するようここだけ直す。
export const BANDS: Record<'low' | 'mid' | 'high', [number, number]> = {
  low: [20, 250],
  mid: [250, 2000],
  high: [2000, 12000],
}
export const BAND_GAINS: Record<'low' | 'mid' | 'high', number> = {
  low: 1.2,
  mid: 1.6,
  high: 2.2,
}
export const LEVEL_GAIN = 2.2
export const ATTACK = 0.55
export const RELEASE = 0.12

// ビート検出定数(秒単位で定義し、fps に依存させない)
export const BEAT_SENSITIVITY = 1.35 // 直近平均の何倍で発火するか
export const BEAT_HISTORY_SEC = 0.7 // 平均を取る窓
export const BEAT_MIN_INTERVAL = 0.25 // 最短発火間隔(= BPM 240 上限)
export const BEAT_HALFLIFE = 0.12 // エンベロープ半減期

// ビジュアライザ(スペクトラム/波形)用の定数。u_fft テクスチャは 256×2(行0=スペクトラム対数軸、行1=波形)。
export const VIZ_BINS = 256
export const VIZ_MIN_HZ = 30
export const VIZ_MAX_HZ = 12000

// 低域エネルギーの直近平均に対する突出でキックを検出し、検出時に1へ跳ねて半減期で減衰する
// エンベロープを返す。プレビュー(engine.ts)とオフライン書き出し(offline.ts)で共有する。
export class BeatDetector {
  private history: number[] = []
  private env = 0
  private sinceLast = Infinity

  // lowRaw: スムージング前の低域値(0..1)。dt: 前回からの経過秒。返り値: エンベロープ 0..1
  update(lowRaw: number, dt: number): number {
    const maxLen = Math.max(Math.round(BEAT_HISTORY_SEC / Math.max(dt, 1e-3)), 4)
    this.history.push(lowRaw)
    while (this.history.length > maxLen) this.history.shift()
    const mean = this.history.reduce((a, b) => a + b, 0) / this.history.length
    this.sinceLast += dt
    if (
      this.history.length >= 4 &&
      lowRaw > mean * BEAT_SENSITIVITY &&
      lowRaw > 0.15 &&
      this.sinceLast >= BEAT_MIN_INTERVAL
    ) {
      this.env = 1
      this.sinceLast = 0
    } else {
      this.env *= Math.pow(0.5, dt / BEAT_HALFLIFE)
    }
    return this.env
  }
}

class AudioEngine {
  private ctx: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private buffer: AudioBuffer | null = null
  private src: AudioBufferSourceNode | null = null
  private startedAt = 0
  private offset = 0
  playing = false
  signals: Record<SignalKey, number> = { low: 0, mid: 0, high: 0, level: 0, beat: 0, time: 0, lfo: 0 }
  // MP4 書き出し範囲(TIME シグナルの基準)。null = 全体の長さを使う。App.tsx から同期される。
  timeRange: { start: number; end: number } | null = null
  // LFO の周期(秒)。App.tsx から同期される。
  lfoPeriod = 4
  private freq = new Uint8Array(0)
  private wave = new Uint8Array(0)
  private beatDetector = new BeatDetector()
  private lastUpdate = 0
  // ビジュアライザ用の公開バッファ(512 bytes = スペクトラム256 + 波形256)。renderer.setSpectrum() に渡す。
  readonly vizData = new Uint8Array(VIZ_BINS * 2)

  private ensure() {
    if (this.ctx) return
    this.ctx = new AudioContext()
    this.analyser = this.ctx.createAnalyser()
    this.analyser.fftSize = 2048
    this.analyser.smoothingTimeConstant = 0.5
    this.analyser.connect(this.ctx.destination)
    this.freq = new Uint8Array(this.analyser.frequencyBinCount)
    this.wave = new Uint8Array(this.analyser.fftSize)
  }

  get loaded() {
    return !!this.buffer
  }

  get audioBuffer() {
    return this.buffer
  }

  get sampleRate() {
    return this.ctx?.sampleRate ?? 0
  }

  get duration() {
    return this.buffer?.duration ?? 0
  }

  get currentTime() {
    if (!this.buffer) return 0
    if (!this.playing || !this.ctx) return this.offset
    return (this.ctx.currentTime - this.startedAt) % this.buffer.duration
  }

  async loadFile(file: File) {
    this.ensure()
    const data = await file.arrayBuffer()
    const buf = await this.ctx!.decodeAudioData(data)
    this.setBuffer(buf)
  }

  setBuffer(buf: AudioBuffer) {
    this.ensure()
    this.stopSource()
    this.buffer = buf
    this.offset = 0
    this.playing = false
  }

  play() {
    if (!this.buffer || this.playing) return
    this.ensure()
    void this.ctx!.resume()
    const src = this.ctx!.createBufferSource()
    src.buffer = this.buffer
    src.loop = true
    src.connect(this.analyser!)
    const off = this.offset % this.buffer.duration
    src.start(0, off)
    this.src = src
    this.startedAt = this.ctx!.currentTime - off
    this.playing = true
  }

  pause() {
    if (!this.playing) return
    this.offset = this.currentTime
    this.stopSource()
    this.playing = false
  }

  seek(t: number) {
    if (!this.buffer) return
    const was = this.playing
    if (was) {
      this.stopSource()
      this.playing = false
    }
    this.offset = Math.min(Math.max(t, 0), this.buffer.duration - 0.01)
    if (was) this.play()
  }

  private stopSource() {
    if (this.src) {
      try {
        this.src.stop()
      } catch {
        // 未スタートの場合は無視
      }
      this.src.disconnect()
      this.src = null
    }
  }

  // 毎フレーム呼ぶ。FFT とRMSからシグナルを更新(アタック速め・リリース遅めで滑らかに)
  update() {
    const now = performance.now()
    const dt = Math.min(Math.max((now - this.lastUpdate) / 1000, 1 / 240), 1 / 15)
    this.lastUpdate = now

    // TIME/LFO は再生中かどうかに関わらず(一時停止中のスクラブ位置も反映して)常に計算する。
    // METER_KEYS の減衰ループの対象外なので、非再生時の早期 return より前に計算する必要がある。
    const ct = this.currentTime
    const rs = this.timeRange?.start ?? 0
    const rangeEnd = this.timeRange?.end ?? this.duration
    this.signals.time = rangeEnd > rs ? Math.min(Math.max((ct - rs) / (rangeEnd - rs), 0), 1) : 0
    this.signals.lfo = 0.5 + 0.5 * Math.sin((2 * Math.PI * ct) / Math.max(this.lfoPeriod, 0.1))

    if (!this.analyser || !this.ctx || !this.playing) {
      for (const k of METER_KEYS) this.signals[k] *= 0.9
      for (let i = 0; i < this.vizData.length; i++) this.vizData[i] = Math.floor(this.vizData[i] * 0.9)
      return
    }
    this.analyser.getByteFrequencyData(this.freq)
    this.analyser.getByteTimeDomainData(this.wave)
    const nyquist = this.ctx.sampleRate / 2
    const band = (lo: number, hi: number, gain: number) => {
      const a = Math.floor((lo / nyquist) * this.freq.length)
      const b = Math.min(Math.ceil((hi / nyquist) * this.freq.length), this.freq.length)
      let sum = 0
      for (let i = a; i < b; i++) sum += this.freq[i]
      return Math.min((sum / Math.max(b - a, 1) / 255) * gain, 1)
    }
    let rms = 0
    for (let i = 0; i < this.wave.length; i++) {
      const d = (this.wave[i] - 128) / 128
      rms += d * d
    }
    rms = Math.sqrt(rms / this.wave.length)
    const lowRaw = band(...BANDS.low, BAND_GAINS.low)
    const target: Record<'low' | 'mid' | 'high' | 'level', number> = {
      low: lowRaw,
      mid: band(...BANDS.mid, BAND_GAINS.mid),
      high: band(...BANDS.high, BAND_GAINS.high),
      level: Math.min(rms * LEVEL_GAIN, 1),
    }
    for (const k of Object.keys(target) as (keyof typeof target)[]) {
      const v = target[k]
      const s = this.signals[k]
      this.signals[k] = s + (v - s) * (v > s ? ATTACK : RELEASE)
    }
    // ビートはスムージング前の生の低域値を渡す(スムージング後だと立ち上がりが鈍って検出できない)。
    // エンベロープ自体が時間特性を持つため ATTACK/RELEASE は適用しない。
    this.signals.beat = this.beatDetector.update(lowRaw, dt)

    // ビジュアライザ用データ: 対数スケールの周波数軸でスペクトラムを、時間軸で波形を間引く
    for (let i = 0; i < VIZ_BINS; i++) {
      const hz = VIZ_MIN_HZ * Math.pow(VIZ_MAX_HZ / VIZ_MIN_HZ, i / (VIZ_BINS - 1))
      const bin = Math.min(Math.round((hz / nyquist) * this.freq.length), this.freq.length - 1)
      this.vizData[i] = this.freq[bin]
      this.vizData[VIZ_BINS + i] = this.wave[Math.floor((i / VIZ_BINS) * this.wave.length)]
    }
  }
}

export const audioEngine = new AudioEngine()
