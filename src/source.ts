// 素材ソース(画像/動画)の管理。
// 動画は React ツリー外で <video> 要素として保持し、毎フレーム WebGL テクスチャへアップロードする。

export type SourceKind = 'image' | 'video'

export const sourceState: { kind: SourceKind | null; video: HTMLVideoElement | null } = {
  kind: null,
  video: null,
}

function disposeVideo() {
  if (sourceState.video) {
    sourceState.video.pause()
    sourceState.video.removeAttribute('src')
    sourceState.video.load()
    sourceState.video = null
  }
}

export function setImageSource() {
  disposeVideo()
  sourceState.kind = 'image'
}

export async function loadVideoFile(file: File): Promise<HTMLVideoElement> {
  disposeVideo()
  const video = document.createElement('video')
  video.muted = true
  video.loop = true
  video.playsInline = true
  video.src = URL.createObjectURL(file)
  await new Promise<void>((res, rej) => {
    video.onloadeddata = () => res()
    video.onerror = () => rej(new Error('動画を読み込めませんでした'))
  })
  await fixBrokenDuration(video)
  sourceState.kind = 'video'
  sourceState.video = video
  await video.play()
  return video
}

// MediaRecorder が生成する webm は Duration メタデータが書き込まれず 0 や Infinity になることがあり、
// その場合 currentTime が全く進まず再生が "waiting" のまま止まる。末尾へシークして durationchange を
// 発火させてから 0 へ戻すことで修復する(壊れていないファイルには触れない)。
async function fixBrokenDuration(video: HTMLVideoElement) {
  if (Number.isFinite(video.duration) && video.duration > 0.5) return
  await new Promise<void>((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      video.removeEventListener('durationchange', finish)
      clearTimeout(timer)
      video.currentTime = 0
      resolve()
    }
    const timer = setTimeout(finish, 1000)
    video.addEventListener('durationchange', finish)
    video.currentTime = 1e10
  })
}
