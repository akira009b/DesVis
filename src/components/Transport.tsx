import { useEffect, useRef } from 'react'
import { audioEngine, METER_KEYS, SIGNAL_LABELS, type SignalKey } from '../audio/engine'
import { useApp } from '../store'

// メーター欄に表示するシグナル。METER_KEYS(音声由来の5本、engine.ts の減衰処理でも使う)に
// TIME/LFO を加えた表示専用の並び。
const DISPLAY_KEYS: SignalKey[] = [...METER_KEYS, 'time', 'lfo']

// 再生位置とメーターは毎フレーム変わるため、React の再レンダリングを避けて DOM を直接更新する
export function Transport() {
  const hasAudio = useApp((s) => s.hasAudio)
  const playing = useApp((s) => s.playing)
  const audioName = useApp((s) => s.audioName)
  const patch = useApp((s) => s.patch)
  const exportRange = useApp((s) => s.exportRange)
  const setExportRange = useApp((s) => s.setExportRange)
  const lfoPeriod = useApp((s) => s.lfoPeriod)
  const setLfoPeriod = useApp((s) => s.setLfoPeriod)
  const seekRef = useRef<HTMLInputElement>(null)
  const timeRef = useRef<HTMLSpanElement>(null)
  const meterRefs = useRef<Partial<Record<SignalKey, HTMLDivElement | null>>>({})
  const valueRefs = useRef<Partial<Record<SignalKey, HTMLSpanElement | null>>>({})
  const scrubbing = useRef(false)

  useEffect(() => {
    let raf = 0
    const loop = () => {
      raf = requestAnimationFrame(loop)
      const t = audioEngine.currentTime
      const d = audioEngine.duration
      if (timeRef.current) timeRef.current.textContent = `${fmtTime(t)} / ${fmtTime(d)}`
      if (seekRef.current && !scrubbing.current) seekRef.current.value = String(d ? t / d : 0)
      for (const k of DISPLAY_KEYS) {
        const v = audioEngine.signals[k]
        const el = meterRefs.current[k]
        if (el) el.style.transform = `scaleY(${Math.max(v, 0.02)})`
        const valEl = valueRefs.current[k]
        if (valEl) valEl.textContent = v.toFixed(2)
      }
    }
    loop()
    return () => cancelAnimationFrame(raf)
  }, [])

  const togglePlay = () => {
    if (audioEngine.playing) {
      audioEngine.pause()
      patch({ playing: false })
    } else {
      audioEngine.play()
      patch({ playing: true })
    }
  }

  return (
    <footer className="transport">
      <button className="play" disabled={!hasAudio} onClick={togglePlay}>
        {playing ? '❚❚' : '▶'}
      </button>
      <span className="time" ref={timeRef}>
        0:00 / 0:00
      </span>
      <input
        className="seek"
        ref={seekRef}
        type="range"
        min={0}
        max={1}
        step={0.001}
        defaultValue={0}
        disabled={!hasAudio}
        onPointerDown={() => {
          scrubbing.current = true
        }}
        onPointerUp={() => {
          scrubbing.current = false
        }}
        onChange={(e) => audioEngine.seek(Number(e.target.value) * audioEngine.duration)}
      />
      <span className="audio-name">{audioName || 'オーディオ未読み込み'}</span>
      <div className="range-row" title="MP4 書き出しの範囲(空欄=全体)">
        <span className="range-label">範囲</span>
        <input
          type="number"
          className="range-input"
          step={0.1}
          min={0}
          disabled={!hasAudio}
          value={(exportRange?.start ?? 0).toFixed(1)}
          onChange={(e) => {
            const dur = audioEngine.duration
            const start = Math.min(Math.max(Number(e.target.value), 0), dur)
            const end = exportRange?.end ?? dur
            if (start < end) setExportRange({ start, end })
          }}
        />
        <span>〜</span>
        <input
          type="number"
          className="range-input"
          step={0.1}
          min={0}
          disabled={!hasAudio}
          value={(exportRange?.end ?? audioEngine.duration).toFixed(1)}
          onChange={(e) => {
            const dur = audioEngine.duration
            const end = Math.min(Math.max(Number(e.target.value), 0), dur)
            const start = exportRange?.start ?? 0
            if (end > start) setExportRange({ start, end })
          }}
        />
        <span>秒</span>
      </div>
      <div className="range-row" title="LFOシグナルの周期(秒)">
        <span className="range-label">LFO周期</span>
        <input
          type="number"
          className="range-input"
          step={0.5}
          min={0.5}
          max={32}
          value={lfoPeriod}
          onChange={(e) => setLfoPeriod(Number(e.target.value))}
        />
        <span>秒</span>
      </div>
      <div className="meters">
        {DISPLAY_KEYS.map((k) => (
          <div key={k} className="meter">
            <span
              className="meter-value"
              ref={(el) => {
                valueRefs.current[k] = el
              }}
            >
              0.00
            </span>
            <div className="meter-bar">
              <div
                className="meter-fill"
                ref={(el) => {
                  meterRefs.current[k] = el
                }}
              />
            </div>
            <span>{SIGNAL_LABELS[k]}</span>
          </div>
        ))}
      </div>
    </footer>
  )
}

function fmtTime(t: number) {
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}
