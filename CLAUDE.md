# DesignVisual

写真・動画をレトロ/グリッチ系エフェクトで加工し、オーディオに反応させて PNG / MP4 に書き出す、完全クライアントサイドの Web ツール。要件は [REQUIREMENTS.md](REQUIREMENTS.md)、フェーズ別の詳細設計は [docs/PHASE2_DESIGN.md](docs/PHASE2_DESIGN.md)(実装済み)/ [docs/PHASE3_DESIGN.md](docs/PHASE3_DESIGN.md)(実装済み)/ [docs/PHASE4_DESIGN.md](docs/PHASE4_DESIGN.md)(時間経過エフェクト、実装済み)を参照。

## 環境の注意(重要)

- このマシンの Node.js は `~/.local/node` に手動インストールされており **PATH に入っていない**。
  Bash でコマンドを実行する際は必ず先頭に付ける:
  ```bash
  export PATH="$HOME/.local/node/bin:$PATH"
  ```
- dev サーバーは `.claude/launch.json` 設定済み。preview_start(name: `designvisual`)で起動できる(ポート 5173)。
- 型チェック: `npx tsc --noEmit`。コミット前・動作確認前に必ず通すこと。

## 技術スタック

Vite + React 19 + TypeScript / Zustand / WebGL2(素の API、ライブラリなし)/ Web Audio API。
UI は日本語。ダークテーマ、アクセント色は `--accent: #e8b04b`(styles.css の CSS 変数を使う)。

## アーキテクチャ

```
src/
  effects/index.ts      エフェクト定義(GLSLフラグメントシェーダー + パラメータ仕様)
  gl/renderer.ts         WebGL2 レンダラー。エフェクトをピンポンFBOで順に適用。
                         チェーン先頭に compose パス(cover-fit クロップ + テキスト合成)を暗黙挿入
  audio/engine.ts        オーディオ再生 + FFT解析 → low/mid/high/level/beat の5シグナル(0..1)。
                         BeatDetector、ビジュアライザ用 vizData(u_fft テクスチャ)もここ
  audio/offline.ts       書き出し用オフライン解析(自前FFT)。computeOfflineFrames() が
                         signals(5シグナル) + viz(FFTテクスチャデータ)をフレームごとに返す
  store.ts               Zustand ストア(エフェクトスタック、マッピング、テキストレイヤー、
                         書き出しサイズ/範囲、Undo/Redo履歴)+ resolveEffects()
  source.ts              画像/動画ソースの管理(<video> 要素の保持、duration 修復)
  text.ts                テキストレイヤーの Canvas 描画 → renderer.setOverlay()
  presets.ts              エフェクトスタックのプリセット保存/読み込み(localStorage)
  randomize.ts            エフェクトスタックのランダム生成
  demo.ts                 デモ素材生成(Canvas画像 / OfflineAudioContextビート / デモ動画 /
                         ジェネラティブ背景)
  export/video.ts         MP4 書き出し(WebCodecs + mp4-muxer、オフラインレンダリング)
  App.tsx                 素材読み込み・書き出し・レイアウト・キーボードショートカット
  components/
    PreviewCanvas.tsx   rAFループ。毎フレーム audio.update() → resolveEffects() → 描画
    EffectStackPanel.tsx エフェクトスタックUI(パラメータ・♪マッピング・テキスト・Undo/Redo)
    Transport.tsx       再生コントロール + メーター + 書き出し範囲(React再レンダを避けDOM直接更新)
```

データフロー: `EffectInstance`(base値 + mappings)→ `resolveEffects(effects, signals)` で
この瞬間の実効ユニフォーム値 `ResolvedEffect[]` に解決 → `renderer.renderToScreen()`。
書き出しは `renderer.renderToPixels()` で画面と独立した解像度でレンダリングする。

## 設計ルール

1. **完全クライアントサイド。** 素材を外部送信するコードを書かない。
2. **解像度非依存。** サイズ系シェーダーパラメータは高さ基準で正規化する
   (例: グレインは `u_resolution.y / 1080.0` でスケール、ハーフトーンは「高さ方向のセル数」)。
   プレビューと書き出しの見た目が一致することが品質要件。
3. **ユニフォーム命名。** パラメータ `key` は自動的に `u_<key>` の float ユニフォームとしてセットされる。
   シェーダー共通ヘッダーには `u_tex` / `u_resolution` / `u_time` / `v_uv` / `outColor` がある(renderer.ts の HEADER)。
4. **毎フレームの状態読みは `useApp.getState()`。** rAF ループ内で React の再レンダリングを起こさない。
   毎フレーム変わる表示(メーター、再生時間)は ref 経由で DOM を直接更新する。
5. **TypeScript strict。** TypedArray はジェネリクスに注意(`Uint8ClampedArray<ArrayBuffer>` 等)。

## エフェクトの追加手順(3ステップ)

1. `src/effects/index.ts` に `EffectDef` を追加(type / label(日本語) / frag / params)。
2. 同ファイルの `EFFECTS` と `EFFECT_ORDER` に登録。
3. 以上。renderer は EFFECTS を全走査してコンパイルし、UI も定義から自動生成される。

シェーダー本体は `void main()` を含む GLSL ES 3.00 の断片のみを書く(ヘッダーは自動付与)。

## 動作確認の手順

1. `npx tsc --noEmit` を通す。
2. preview_start で起動 → 空状態の「デモ素材で試す」をクリック。
   デモ画像+8秒ビートが読み込まれ、音に合わせてエフェクトが脈動すれば正常。
3. スクリーンショットを2枚(数秒空けて)撮り、グレイン量や色収差が変化していることを確認。
4. コンソールエラーがゼロであることを確認(未処理の Promise 拒否もここに出る)。
5. クリック座標はウィンドウリサイズでずれるため、read_page の ref でクリックする。

## ハマりどころ(過去に踏んだもの・仕様上の罠)

- `npm` 直呼びは exit 127(PATH 問題。上記 export を忘れている)。
- テクスチャの上下反転: `HTMLImageElement` / `HTMLVideoElement` / Canvas は
  `UNPACK_FLIP_Y_WEBGL` が効くが、**`ImageBitmap` では無視される**。画像読み込みに
  createImageBitmap を使わないこと(現状は Image 要素経由で統一)。
- `readPixels` の結果は下から上の行順。書き出し時は行反転が必要(renderToPixels 実装済み)。
- AnalyserNode はユーザー操作起点でないと AudioContext が resume されない。
  再生系の処理は必ずクリックハンドラから呼ぶ。
- `requestAnimationFrame` はタブが非表示(`document.hidden`)になると**呼ばれなくなる**
  (ブラウザ検証ツールがバックグラウンドタブとして扱うことがあり、rAF 依存のループが
  無期限に止まって見える)。ユーザーの操作を待たない一度きりの処理(デモ素材生成など)は
  `setTimeout` ループで書くこと。プレビューの毎フレーム描画ループ(PreviewCanvas)は
  タブが見えている間だけ動けばよいので rAF のままでよい。
- `MediaRecorder` が生成する webm は `duration` メタデータが書き込まれず 0 や Infinity に
  なることがあり、その `<video>` は `currentTime` が進まず再生が "waiting" のまま止まる。
  `video.currentTime = 1e10` へシークして `durationchange` を待ってから `0` に戻すと直る
  (`src/source.ts` の `fixBrokenDuration` に実装済み。壊れていない通常の動画ファイルには
  影響しない)。
- WebGL の feedback effect(前フレーム参照)を実装する際、同じテクスチャを
  読み込み元(サンプラー)と描画先(フレームバッファのアタッチメント)に同時に使うと
  feedback loop エラー/未定義動作になる。`renderer.ts` では前フレーム更新専用の
  `blit()`(`u_prev` を一切バインドしない)を用意して分離している。
- 動作確認中にブラウザコンソールから `await import('/src/xxx.ts')` で未解決の
  新しいモジュールパスを叩くと、Vite の依存プリバンドル(`node_modules/.vite`)が
  再スキャン・再構築され、裏で **ページの暗黙のフルリロード**が起きることがある
  (`[vite] server connection lost. Polling for restart...` がコンソールに出る)。
  このとき `PreviewCanvas.tsx` の `rendererRef` のような module-scope の
  シングルトンが新旧2系統に分裂し、「画面には映っているのに `rendererRef.current`
  経由では `hasSource: false`」という矛盾した状態になる(実際に一度これで
  MP4 書き出しがハングして見えた)。デバッグで動的 import を使う場合は
  すでに静的 import 済みのモジュールに限る。疑わしいときは
  `rm -rf node_modules/.vite` 後にサーバー再起動 → フルリロードでやり直す。
- 書き出しループ(`export/video.ts`)は `await` が挟まらないと**完全に同期的**に
  回ってしまい、React が `exporting`/`exportProgress` の更新を一度も画面に
  ペイントできないまま処理が終わることがある(進捗バーが一切表示されずに
  完了して見える)。`encodeQueueSize` が詰まっていない限り yield 機会がないため、
  ループ末尾で常に `await new Promise(r => setTimeout(r, 0))` を挟んでいる。
- 低域(20-250Hz)ベースの突出検出(`BeatDetector`)は、**低域バンド内で鳴っている
  他の楽器のタイミング**に敏感に誤反応する。`demo.ts` の旧ベースラインはキックから
  半拍(オフビート)遅れて鳴っていたため、低域だけを見るとキックと同等の山が
  半拍ごとに(本来のビート周期の半分の間隔で)でき、ビート検出が倍の頻度で
  誤発火した。対策として `makeDemoAudio` のベースはキックと同時(ビートの頭)に
  鳴らし、次のビートより先に減衰しきるようゲイン・ディケイを調整してある
  (`beat*0.55` で `0.001` まで減衰)。低域に新しい音を追加するときは、
  他の低域楽器と拍のタイミングがズレていないか、`audio/offline.ts` の
  `computeOfflineSignals` を直接呼んで `signals.beat` のピーク間隔が
  期待するビート周期(フレーム数)と一致するか確認すること。
