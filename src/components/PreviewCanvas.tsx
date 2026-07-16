import { useEffect, useRef } from 'react'
import { Renderer } from '../gl/renderer'
import { useApp, resolveEffects } from '../store'
import { audioEngine } from '../audio/engine'
import { sourceState } from '../source'
import { resolveStackForTime } from '../scenes'

// レンダラーは React ツリー外(App の素材読み込み・書き出し)からも触るため module ref で公開
export const rendererRef = { current: null as Renderer | null }

interface Props {
  onRequestImage: () => void
  onRequestDemo: () => void
}

export function PreviewCanvas({ onRequestImage, onRequestDemo }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const hasSource = useApp((s) => s.hasSource)

  useEffect(() => {
    const canvas = canvasRef.current!
    const renderer = new Renderer(canvas)
    rendererRef.current = renderer
    let raf = 0
    const loop = () => {
      raf = requestAnimationFrame(loop)
      audioEngine.update()
      renderer.setSpectrum(audioEngine.vizData)
      // 書き出し中はレンダラーの FBO を書き出し側と取り合うため、プレビュー描画を止める
      if (useApp.getState().exporting) return
      if (sourceState.kind === 'video' && sourceState.video && sourceState.video.readyState >= 2) {
        renderer.uploadVideoFrame(sourceState.video)
      }
      const wrap = wrapRef.current
      if (!wrap) return
      const bw = wrap.clientWidth - 40
      const bh = wrap.clientHeight - 40
      if (bw <= 0 || bh <= 0) return
      const exportSize = useApp.getState().exportSize
      const aspect = exportSize
        ? exportSize.w / exportSize.h
        : renderer.hasSource
          ? renderer.srcW / renderer.srcH
          : 16 / 9
      let w = bw
      let h = bw / aspect
      if (h > bh) {
        h = bh
        w = bh * aspect
      }
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const pw = Math.round(w * dpr)
      const ph = Math.round(h * dpr)
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw
        canvas.height = ph
      }
      canvas.style.width = `${Math.round(w)}px`
      canvas.style.height = `${Math.round(h)}px`
      if (!renderer.hasSource) return
      const s = useApp.getState()
      const stack = resolveStackForTime(s.scenesEnabled, s.scenes, s.effects, audioEngine.currentTime)
      const resolved = resolveEffects(stack, audioEngine.signals)
      renderer.renderToScreen(resolved, performance.now() / 1000, pw, ph)
    }
    loop()
    return () => {
      cancelAnimationFrame(raf)
      rendererRef.current = null
    }
  }, [])

  return (
    <div className="preview" ref={wrapRef}>
      <canvas ref={canvasRef} />
      {!hasSource && (
        <div className="empty">
          <p>画像 / オーディオファイルをここにドロップ</p>
          <div className="empty-actions">
            <button onClick={onRequestImage}>画像を選択</button>
            <button onClick={onRequestDemo}>デモ素材で試す</button>
          </div>
        </div>
      )}
    </div>
  )
}
