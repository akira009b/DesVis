import { useEffect, useRef } from 'react'
import { PreviewCanvas, rendererRef } from './components/PreviewCanvas'
import { EffectStackPanel } from './components/EffectStackPanel'
import { Transport } from './components/Transport'
import { useApp, createEffect, resolveEffects, EXPORT_SIZES, type ExportSize } from './store'
import { audioEngine } from './audio/engine'
import { makeDemoImage, makeDemoAudio, makeDemoVideo, makeGenerativeImage } from './demo'
import { setImageSource, loadVideoFile } from './source'
import { exportMP4, ExportCancelledError, type CancelToken } from './export/video'
import { renderTextCanvas } from './text'

export default function App() {
  const patch = useApp((s) => s.patch)
  const hasSource = useApp((s) => s.hasSource)
  const sourceName = useApp((s) => s.sourceName)
  const hasAudio = useApp((s) => s.hasAudio)
  const exporting = useApp((s) => s.exporting)
  const exportProgress = useApp((s) => s.exportProgress)
  const textLayer = useApp((s) => s.textLayer)
  const exportSize = useApp((s) => s.exportSize)
  const setExportSize = useApp((s) => s.setExportSize)
  const exportRange = useApp((s) => s.exportRange)
  const lfoPeriod = useApp((s) => s.lfoPeriod)
  const imgInput = useRef<HTMLInputElement>(null)
  const audInput = useRef<HTMLInputElement>(null)
  const vidInput = useRef<HTMLInputElement>(null)
  const cancelRef = useRef<CancelToken>({ cancelled: false })

  // テキストレイヤーか出力アスペクトが変わったときだけ Canvas に再描画してアップロードする
  // (毎フレームではない)。
  useEffect(() => {
    const r = rendererRef.current
    if (!r) return
    if (textLayer.enabled && textLayer.text.trim()) {
      const aspect = exportSize ? exportSize.w / exportSize.h : r.hasSource ? r.srcW / r.srcH : 16 / 9
      r.setOverlay(renderTextCanvas(textLayer, aspect))
    } else {
      r.setOverlay(null)
    }
  }, [textLayer, sourceName, exportSize])

  // TIME/LFO シグナルの基準を audioEngine に同期する(store を engine から import すると
  // 依存が循環するため、この向きで渡す)。
  useEffect(() => {
    audioEngine.timeRange = exportRange
    audioEngine.lfoPeriod = lfoPeriod
  }, [exportRange, lfoPeriod])

  // Cmd/Ctrl+Z で Undo、Shift+Cmd/Ctrl+Z で Redo(入力フィールドにフォーカス中は無視)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) useApp.getState().redo()
        else useApp.getState().undo()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const loadImageFile = async (file: File) => {
    const url = URL.createObjectURL(file)
    try {
      const img = new Image()
      await new Promise<void>((res, rej) => {
        img.onload = () => res()
        img.onerror = () => rej(new Error('画像を読み込めませんでした'))
        img.src = url
      })
      setImageSource()
      rendererRef.current?.setSource(img, img.naturalWidth, img.naturalHeight)
      patch({
        hasSource: true,
        sourceKind: 'image',
        sourceName: `${file.name} (${img.naturalWidth}×${img.naturalHeight})`,
      })
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  const loadVideoFileIn = async (file: File) => {
    const video = await loadVideoFile(file)
    patch({
      hasSource: true,
      sourceKind: 'video',
      sourceName: `${file.name} (${video.videoWidth}×${video.videoHeight})`,
    })
  }

  const loadAudioFile = async (file: File) => {
    await audioEngine.loadFile(file)
    useApp.getState().setExportRange(null)
    patch({ hasAudio: true, audioName: file.name, playing: false })
  }

  const loadDemo = async () => {
    const c = makeDemoImage()
    setImageSource()
    rendererRef.current?.setSource(c, c.width, c.height)
    audioEngine.setBuffer(await makeDemoAudio())
    const s = useApp.getState()
    if (s.effects.length === 0) {
      // 音に反応するお手本スタック: 低域→グレイン、高域→色収差、中域→ハーフトーン
      const halftone = createEffect('halftone')
      halftone.params.mix = 0.3
      halftone.mappings.mix = { signal: 'mid', amount: 0.45 }
      const chroma = createEffect('chroma')
      chroma.params.amount = 0.08
      chroma.mappings.amount = { signal: 'high', amount: 0.6 }
      const grain = createEffect('grain')
      grain.params.amount = 0.12
      grain.mappings.amount = { signal: 'low', amount: 0.5 }
      const vignette = createEffect('vignette')
      s.setEffects([halftone, chroma, grain, vignette])
    }
    patch({
      hasSource: true,
      sourceKind: 'image',
      sourceName: 'デモ画像 (1600×1000)',
      hasAudio: true,
      audioName: 'デモビート (8秒ループ)',
      playing: true,
    })
    audioEngine.play()
  }

  const loadDemoVideo = async () => {
    const blob = await makeDemoVideo()
    const video = await loadVideoFile(new File([blob], 'demo.webm', { type: 'video/webm' }))
    audioEngine.setBuffer(await makeDemoAudio())
    patch({
      hasSource: true,
      sourceKind: 'video',
      sourceName: `デモ動画 (${video.videoWidth}×${video.videoHeight})`,
      hasAudio: true,
      audioName: 'デモビート (8秒ループ)',
      playing: true,
    })
    audioEngine.play()
  }

  const loadGenerative = () => {
    const seed = Date.now() % 100000
    const c = makeGenerativeImage(seed)
    setImageSource()
    rendererRef.current?.setSource(c, c.width, c.height)
    patch({ hasSource: true, sourceKind: 'image', sourceName: `ジェネ背景 #${seed}` })
  }

  const onDrop = (ev: React.DragEvent) => {
    ev.preventDefault()
    for (const f of Array.from(ev.dataTransfer.files)) {
      if (f.type.startsWith('image/')) void loadImageFile(f)
      else if (f.type.startsWith('video/')) void loadVideoFileIn(f)
      else if (f.type.startsWith('audio/')) void loadAudioFile(f)
    }
  }

  const exportPNG = async () => {
    const r = rendererRef.current
    if (!r || !r.hasSource) return
    patch({ exporting: true })
    try {
      const h = exportSize?.h || r.srcH
      const w = exportSize?.w || Math.round((h * r.srcW) / r.srcH)
      const resolved = resolveEffects(useApp.getState().effects, audioEngine.signals)
      const px = r.renderToPixels(resolved, performance.now() / 1000, w, h)
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      c.getContext('2d')!.putImageData(new ImageData(px, w, h), 0, 0)
      const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/png'))
      if (blob) {
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = `designvisual-${Date.now()}.png`
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 5000)
      }
    } finally {
      patch({ exporting: false })
    }
  }

  const exportVideo = async () => {
    if (!rendererRef.current?.hasSource || !audioEngine.loaded) return
    const cancel: CancelToken = { cancelled: false }
    cancelRef.current = cancel
    patch({ exporting: true, exportProgress: { frame: 0, total: 0 } })
    try {
      const blob = await exportMP4(
        {
          width: exportSize?.w ?? 0,
          height: exportSize?.h ?? 0,
          fps: 30,
          start: exportRange?.start ?? 0,
          end: exportRange?.end ?? audioEngine.duration,
        },
        (frame, total) => {
          if (frame % 10 === 0 || frame === total) patch({ exportProgress: { frame, total } })
        },
        cancel,
      )
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `designvisual-${Date.now()}.mp4`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 5000)
    } catch (e) {
      if (!(e instanceof ExportCancelledError)) {
        alert(e instanceof Error ? e.message : 'MP4 書き出しに失敗しました')
      }
    } finally {
      patch({ exporting: false, exportProgress: null })
    }
  }

  const cancelExport = () => {
    cancelRef.current.cancelled = true
  }

  return (
    <div className="app" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <header className="header">
        <div className="brand">
          DESIGN<span>VISUAL</span>
        </div>
        <div className="header-actions">
          <button onClick={() => imgInput.current?.click()}>画像を開く</button>
          <button onClick={() => vidInput.current?.click()}>動画を開く</button>
          <button onClick={() => audInput.current?.click()}>音声を開く</button>
          <button onClick={() => void loadDemo()}>デモ画像</button>
          <button onClick={() => void loadDemoVideo()}>デモ動画</button>
          <button onClick={loadGenerative}>ジェネ背景</button>
          <span className="source-name">{sourceName}</span>
          <span className="spacer" />
          <select
            value={exportSize ? EXPORT_SIZES.indexOf(exportSize) : -1}
            onChange={(e) => {
              const i = Number(e.target.value)
              setExportSize(i >= 0 ? EXPORT_SIZES[i] : null)
            }}
            title="書き出し解像度"
          >
            <option value={-1}>元サイズ</option>
            {EXPORT_SIZES.map((s: ExportSize, i) => (
              <option key={s.label} value={i}>
                {s.label}
              </option>
            ))}
          </select>
          <button disabled={!hasSource || exporting} onClick={() => void exportPNG()}>
            PNG書き出し
          </button>
          <button
            className="primary"
            disabled={!hasSource || !hasAudio || exporting}
            onClick={() => void exportVideo()}
          >
            MP4書き出し
          </button>
        </div>
      </header>
      {exporting && exportProgress && (
        <div className="export-progress">
          <div className="export-progress-track">
            <div
              className="export-progress-fill"
              style={{ width: `${exportProgress.total ? (exportProgress.frame / exportProgress.total) * 100 : 0}%` }}
            />
          </div>
          <span className="export-progress-label">
            書き出し中… {exportProgress.frame} / {exportProgress.total}
          </span>
          <button onClick={cancelExport}>キャンセル</button>
        </div>
      )}
      <main className="main">
        <PreviewCanvas
          onRequestImage={() => imgInput.current?.click()}
          onRequestDemo={() => void loadDemo()}
        />
        <EffectStackPanel />
      </main>
      <Transport />
      <input
        ref={imgInput}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void loadImageFile(f)
          e.target.value = ''
        }}
      />
      <input
        ref={vidInput}
        type="file"
        accept="video/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void loadVideoFileIn(f)
          e.target.value = ''
        }}
      />
      <input
        ref={audInput}
        type="file"
        accept="audio/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void loadAudioFile(f)
          e.target.value = ''
        }}
      />
    </div>
  )
}
