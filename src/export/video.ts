// MP4 書き出し: WebCodecs (VideoEncoder/AudioEncoder) + mp4-muxer でオフラインレンダリングする。
// 再生とは独立に、フレームを1枚ずつ生成してエンコードするため速度は実時間依存ではない。

import { Muxer, ArrayBufferTarget } from 'mp4-muxer'
import { rendererRef } from '../components/PreviewCanvas'
import { resolveEffects, useApp } from '../store'
import { audioEngine } from '../audio/engine'
import { computeOfflineFrames, type FrameSignals } from '../audio/offline'
import { sourceState } from '../source'
import { resolveStackForTime } from '../scenes'

export interface VideoExportOptions {
  width: number // 0 = ソース幅から算出
  height: number // 0 = ソースの高さ
  fps: number
  start: number
  end: number
}

export interface CancelToken {
  cancelled: boolean
}

export class ExportCancelledError extends Error {
  constructor() {
    super('書き出しがキャンセルされました')
  }
}

const EMPTY_SIGNALS: FrameSignals = { low: 0, mid: 0, high: 0, level: 0, beat: 0, time: 0, lfo: 0 }

export async function exportMP4(
  opts: VideoExportOptions,
  onProgress: (frame: number, total: number) => void,
  cancel: CancelToken,
): Promise<Blob> {
  if (typeof VideoEncoder === 'undefined') {
    throw new Error('このブラウザは MP4 書き出しに未対応です(Chrome / Edge をお使いください)')
  }
  const renderer = rendererRef.current
  if (!renderer || !renderer.hasSource) throw new Error('素材が読み込まれていません')
  const buffer = audioEngine.audioBuffer
  if (!buffer) throw new Error('オーディオが読み込まれていません')

  const h = (opts.height || renderer.srcH) & ~1
  const w = (opts.width || Math.round((h * renderer.srcW) / renderer.srcH)) & ~1
  const fps = opts.fps
  const start = opts.start
  const end = opts.end
  const total = Math.max(Math.ceil((end - start) * fps), 0)
  const offlineFrames = computeOfflineFrames(buffer, fps, start, end, useApp.getState().lfoPeriod)

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width: w, height: h },
    audio: { codec: 'aac', sampleRate: buffer.sampleRate, numberOfChannels: buffer.numberOfChannels },
    fastStart: 'in-memory',
  })

  let encoderError: Error | null = null

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => {
      encoderError = e
    },
  })
  videoEncoder.configure({ codec: avcCodec(h), width: w, height: h, bitrate: 10_000_000 })

  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (e) => {
      encoderError = e
    },
  })
  audioEncoder.configure({
    codec: 'mp4a.40.2',
    sampleRate: buffer.sampleRate,
    numberOfChannels: buffer.numberOfChannels,
    bitrate: 192_000,
  })

  encodeAudio(buffer, audioEncoder, start, end)

  const video = sourceState.kind === 'video' ? sourceState.video : null
  const wasPlaying = video ? !video.paused : false
  video?.pause()
  renderer.resetFeedback()

  try {
    for (let i = 0; i < total; i++) {
      if (cancel.cancelled) throw new ExportCancelledError()
      if (encoderError) throw encoderError as Error

      const t = start + i / fps
      if (video) {
        const vt = video.duration && Number.isFinite(video.duration) ? t % video.duration : t
        await seekVideo(video, vt)
        renderer.uploadVideoFrame(video)
      }

      const offlineFrame = offlineFrames[i]
      if (offlineFrame) renderer.setSpectrum(offlineFrame.viz)
      const s = useApp.getState()
      const stack = resolveStackForTime(s.scenesEnabled, s.scenes, s.effects, t)
      const resolved = resolveEffects(stack, offlineFrame?.signals ?? EMPTY_SIGNALS)
      const px = renderer.renderToPixels(resolved, t, w, h)
      const frame = new VideoFrame(px, {
        format: 'RGBA',
        codedWidth: w,
        codedHeight: h,
        timestamp: Math.round((i * 1e6) / fps),
        duration: Math.round(1e6 / fps),
      })
      videoEncoder.encode(frame, { keyFrame: i % 60 === 0 })
      frame.close()
      onProgress(i + 1, total)

      // 完全に同期のまま回すと React が exporting/exportProgress の更新を一度も
      // 描画できず、進捗バーが出ないまま完了してしまう。毎フレーム軽く yield して
      // ブラウザに描画機会を与える(encodeQueueSize が詰まっていればその分長く待つ)。
      if (videoEncoder.encodeQueueSize > 4) {
        await new Promise((r) => setTimeout(r))
      } else {
        await new Promise((r) => setTimeout(r, 0))
      }
    }
    if (encoderError) throw encoderError as Error

    await videoEncoder.flush()
    await audioEncoder.flush()
    muxer.finalize()
    return new Blob([muxer.target.buffer], { type: 'video/mp4' })
  } finally {
    videoEncoder.close()
    audioEncoder.close()
    if (video && wasPlaying) void video.play()
  }
}

function avcCodec(h: number): string {
  if (h <= 720) return 'avc1.64001f'
  if (h <= 1080) return 'avc1.640028'
  return 'avc1.640033'
}

function seekVideo(video: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - t) < 1 / 120) {
      resolve()
      return
    }
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked)
      resolve()
    }
    video.addEventListener('seeked', onSeeked)
    video.currentTime = t
  })
}

function encodeAudio(buffer: AudioBuffer, encoder: AudioEncoder, start: number, end: number) {
  const sr = buffer.sampleRate
  const nCh = buffer.numberOfChannels
  const startFrame = Math.floor(start * sr)
  const endFrame = Math.min(Math.ceil(end * sr), buffer.length)
  const chunkFrames = 4096
  for (let offset = startFrame; offset < endFrame; offset += chunkFrames) {
    const frames = Math.min(chunkFrames, endFrame - offset)
    const data = new Float32Array(frames * nCh)
    for (let ch = 0; ch < nCh; ch++) {
      data.set(buffer.getChannelData(ch).subarray(offset, offset + frames), ch * frames)
    }
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate: sr,
      numberOfFrames: frames,
      numberOfChannels: nCh,
      timestamp: Math.round(((offset - startFrame) / sr) * 1e6),
      data,
    })
    encoder.encode(audioData)
    audioData.close()
  }
}
