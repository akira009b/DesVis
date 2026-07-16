// テキストレイヤーを Canvas に描画する。renderer.setOverlay() に渡す前段。

import type { TextLayer } from './store'

// aspect = 出力アスペクト比(幅/高さ)。2048×(2048/aspect) の Canvas に描画して返す。
export function renderTextCanvas(layer: TextLayer, aspect: number): HTMLCanvasElement {
  const W = 2048
  const H = Math.round(W / aspect)
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const g = c.getContext('2d')!
  g.clearRect(0, 0, W, H)

  const fontSize = layer.size * H
  g.font = `600 ${fontSize}px "Futura", "Avenir Next", "Hiragino Sans", sans-serif`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillStyle = layer.color
  g.shadowColor = 'rgba(0, 0, 0, 0.5)'
  g.shadowBlur = fontSize * 0.06

  const lines = layer.text.split('\n')
  const lineHeight = fontSize * 1.2
  const cx = layer.x * W
  const cy = layer.y * H
  const startY = cy - (lineHeight * (lines.length - 1)) / 2
  for (let i = 0; i < lines.length; i++) {
    g.fillText(lines[i], cx, startY + i * lineHeight)
  }

  return c
}
