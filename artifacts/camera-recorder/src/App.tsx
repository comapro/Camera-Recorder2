import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import { Camera, CameraOff, Check, CircleHelp, Download, FlipHorizontal2, LockKeyhole, Mic2, RotateCcw, ShieldCheck, Video } from 'lucide-react';
import {
  Route,
  Switch,
  useLocation,
  Router as WouterRouter,
} from 'wouter';


const queryClient = new QueryClient();

type SavedRecording = { id: number; blob: Blob; mimeType: string; createdAt: number; duration: number };
const DB_NAME = 'kiroku-recordings';
const DB_STORE = 'recordings';
const MAX_RECORDINGS = 50;
function openRecordingDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(DB_STORE)) request.result.createObjectStore(DB_STORE, { keyPath: 'id', autoIncrement: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function getSavedRecordings(): Promise<SavedRecording[]> {
  const db = await openRecordingDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).getAll();
    request.onsuccess = () => { db.close(); resolve((request.result as SavedRecording[]).sort((a,b) => b.createdAt-a.createdAt)); };
    request.onerror = () => { db.close(); reject(request.error); };
  });
}
async function saveRecording(blob: Blob, mimeType: string, duration: number): Promise<void> {
  const db = await openRecordingDb();
  await new Promise<void>((resolve,reject) => {
    const tx=db.transaction(DB_STORE,'readwrite'), store=tx.objectStore(DB_STORE), all=store.getAll();
    all.onsuccess=()=>{ const records=(all.result as SavedRecording[]).sort((a,b)=>a.createdAt-b.createdAt); for(const old of records.slice(0,Math.max(0,records.length-MAX_RECORDINGS+1)))store.delete(old.id); store.add({blob,mimeType,duration,createdAt:Date.now()}); };
    tx.oncomplete=()=>resolve(); tx.onerror=()=>reject(tx.error); tx.onabort=()=>reject(tx.error);
  });
  db.close();
}
async function deleteSavedRecording(id:number):Promise<void>{
  const db=await openRecordingDb();
  await new Promise<void>((resolve,reject)=>{const tx=db.transaction(DB_STORE,'readwrite');tx.objectStore(DB_STORE).delete(id);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});
  db.close();
}
function fileExtension(mimeType:string):string { return mimeType.includes('quicktime')?'mov':mimeType.includes('mp4')?'mp4':'webm'; }

function outputDimensions(quality: '480p'|'720p'|'1080p'|'4k', sourceWidth?: number, sourceHeight?: number) {
  const base = quality === '480p' ? { width: 854, height: 480 }
    : quality === '720p' ? { width: 1280, height: 720 }
    : quality === '1080p' ? { width: 1920, height: 1080 }
    : { width: 3840, height: 2160 };
  // Keep the recording orientation aligned with the camera sensor.
  return sourceWidth && sourceHeight && sourceHeight > sourceWidth
    ? { width: base.height, height: base.width }
    : base;
}


function Home() {
  const [status, setStatus] = useState<'idle' | 'requesting' | 'live' | 'recording' | 'review' | 'error' | 'unsupported'>('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [videoUrl, setVideoUrl] = useState('');
  const [videoType, setVideoType] = useState('');
  const [formatChoice, setFormatChoice] = useState<'mp4'|'mov'>('mp4');
  const [savedRecordings, setSavedRecordings] = useState<SavedRecording[]>([]);
  const [libraryError, setLibraryError] = useState('');
  const [cameraCount, setCameraCount] = useState(0);
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [zoom, setZoom] = useState(1);
  const [quality, setQuality] = useState<'480p'|'720p'|'1080p'|'4k'>('1080p');
  const [qualityMessage, setQualityMessage] = useState('');
  const drawFrameRef = useRef<number | null>(null);
  const frameCancelRef = useRef<(() => void) | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const zoomRef = useRef(1);
  zoomRef.current = zoom;
  const liveVideoRef = useRef<HTMLVideoElement>(null);
  const playbackRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const startedAtRef = useRef(0);
  const objectUrlRef = useRef('');

  const stopTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const requestCamera = useCallback(async (nextFacing: 'user' | 'environment' = facing) => {
    setErrorMessage('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus('unsupported');
      setErrorMessage('このブラウザではカメラを利用できません。最新のブラウザで開き直してください。');
      return;
    }
    stopTracks();
    setZoom(1);
    setStatus('requesting');
    try {
      const devices = await navigator.mediaDevices
        .enumerateDevices()
        .catch((): MediaDeviceInfo[] => []);
      const cameras = devices.filter((device) => device.kind === 'videoinput');
      setCameraCount(cameras.length);
      const preferred = cameras.length > 1
        ? cameras.find((device) => nextFacing === 'user'
          ? /front|前面|user/i.test(device.label)
          : /back|rear|environment|背面/i.test(device.label))
        : undefined;
      const dimensions = quality === '480p' ? { width: 854, height: 480 }
        : quality === '720p' ? { width: 1280, height: 720 }
        : quality === '1080p' ? { width: 1920, height: 1080 }
        : { width: 3840, height: 2160 };
      const videoConstraints: MediaTrackConstraints = {
        ...(preferred ? { deviceId: { exact: preferred.deviceId } } : { facingMode: { ideal: nextFacing } }),
        width: { ideal: dimensions.width },
        height: { ideal: dimensions.height },
        frameRate: { ideal: 60 }
      };
      const stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: true });
      streamRef.current = stream;
      const actualFps = stream.getVideoTracks()[0]?.getSettings().frameRate;
      setQualityMessage(actualFps && actualFps < 55
        ? `カメラ側の上限は約${Math.round(actualFps)}fpsです。端末が対応する範囲で録画します。`
        : '60fpsを目標に撮影します（端末・ブラウザの性能により変動します）。');
      setFacing(nextFacing);
      setStatus('live');
      const freshDevices = await navigator.mediaDevices
        .enumerateDevices()
        .catch((): MediaDeviceInfo[] => []);
      setCameraCount(freshDevices.filter((device) => device.kind === 'videoinput').length);
    } catch (error) {
      stopTracks();
      const issue = error as DOMException;
      if (issue.name === 'NotAllowedError' || issue.name === 'SecurityError') {
        setErrorMessage('カメラまたはマイクへのアクセスが許可されていません。ブラウザの設定で許可してから、もう一度お試しください。');
      } else if (issue.name === 'NotFoundError' || issue.name === 'DevicesNotFoundError') {
        setErrorMessage('利用できるカメラまたはマイクが見つかりません。デバイスを接続してからお試しください。');
      } else if (issue.name === 'NotReadableError' || issue.name === 'TrackStartError') {
        setErrorMessage('カメラをほかのアプリが使用しているようです。使用中のアプリを閉じてからお試しください。');
      } else {
        setErrorMessage('カメラを起動できませんでした。ページが安全な接続で開かれているか確認してください。');
      }
      setStatus('error');
    }
  }, [facing, stopTracks, quality]);

  useEffect(() => {
    if (liveVideoRef.current && streamRef.current) {
      liveVideoRef.current.srcObject = streamRef.current;
      void liveVideoRef.current.play().catch(() => undefined);
    }
  }, [status]);

  useEffect(() => {
    if (status !== 'recording') return;
    const timer = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 250);
    return () => window.clearInterval(timer);
  }, [status]);

  useEffect(() => {
    if (playbackRef.current && videoUrl) playbackRef.current.load();
  }, [videoUrl]);

  const refreshLibrary = useCallback(async () => {
    try { setSavedRecordings(await getSavedRecordings()); setLibraryError(''); }
    catch { setLibraryError('このブラウザでは録画ライブラリを利用できません。'); }
  }, []);
  useEffect(() => { void refreshLibrary(); }, [refreshLibrary]);

  useEffect(() => () => {
    stopTracks();
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
  }, [stopTracks]);

  const startRecording = () => {
    const cameraStream = streamRef.current;
    if (!cameraStream) return;
    if (!window.MediaRecorder) {
      stopTracks();
      setStatus('unsupported');
      setErrorMessage('このブラウザは録画に対応していません。最新のChrome、Safari、Firefoxのいずれかをお試しください。');
      return;
    }
    const requestedTypes = formatChoice === 'mov' ? ['video/quicktime'] : ['video/mp4'];
    const mimeType = requestedTypes.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
    if (!mimeType) {
      setErrorMessage(formatChoice === 'mov'
        ? 'このブラウザはMOV形式の直接録画に対応していません。MP4を選んでください。'
        : 'このブラウザはMP4形式の直接録画に対応していません。別のブラウザでお試しください。');
      setStatus('error');
      return;
    }
    try {
      const sourceVideo = liveVideoRef.current;
      let recordingStream = cameraStream;
      const canvas = document.createElement('canvas');
      const dimensions = outputDimensions(quality, sourceVideo?.videoWidth, sourceVideo?.videoHeight);
      canvas.width = dimensions.width;
      canvas.height = dimensions.height;
      canvasRef.current = canvas;
      const context = canvas.getContext('2d');
      if (sourceVideo && context && typeof canvas.captureStream === 'function') {
        const videoWithFrameCallback = sourceVideo as HTMLVideoElement & {
          requestVideoFrameCallback?: (callback: (now: number, metadata: unknown) => void) => number;
          cancelVideoFrameCallback?: (handle: number) => void;
        };
        const draw = () => {
          if (sourceVideo.videoWidth && sourceVideo.videoHeight) {
            const currentZoom = zoomRef.current;
            const sourceW = sourceVideo.videoWidth / currentZoom;
            const sourceH = sourceVideo.videoHeight / currentZoom;
            const sx = (sourceVideo.videoWidth - sourceW) / 2;
            const sy = (sourceVideo.videoHeight - sourceH) / 2;
            context.save();
            if (facing === 'user') { context.translate(canvas.width, 0); context.scale(-1, 1); }
            context.drawImage(sourceVideo, sx, sy, sourceW, sourceH, 0, 0, canvas.width, canvas.height);
            context.restore();
          }
          if (videoWithFrameCallback.requestVideoFrameCallback) {
            drawFrameRef.current = videoWithFrameCallback.requestVideoFrameCallback(draw);
          } else {
            drawFrameRef.current = requestAnimationFrame(draw);
          }
        };
        if (videoWithFrameCallback.requestVideoFrameCallback) {
          drawFrameRef.current = videoWithFrameCallback.requestVideoFrameCallback(draw);
          frameCancelRef.current = () => {
            if (drawFrameRef.current !== null) videoWithFrameCallback.cancelVideoFrameCallback?.(drawFrameRef.current);
          };
        } else {
          drawFrameRef.current = requestAnimationFrame(draw);
          frameCancelRef.current = () => {
            if (drawFrameRef.current !== null) cancelAnimationFrame(drawFrameRef.current);
          };
        }
        const canvasStream = canvas.captureStream(60);
        cameraStream.getAudioTracks().forEach(track => canvasStream.addTrack(track));
        recordingStream = canvasStream;
      } else {
        setQualityMessage('このブラウザでは録画映像へのズーム反映に制限があります。');
      }
      const recorder = new MediaRecorder(recordingStream, { mimeType });
      chunksRef.current = [];
      recorderRef.current = recorder;
      setElapsed(0);
      startedAtRef.current = Date.now();
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        frameCancelRef.current?.();
        frameCancelRef.current = null;
        drawFrameRef.current = null;
        setErrorMessage('録画中に問題が発生しました。カメラを確認して、もう一度お試しください。');
        stopTracks();
        setStatus('error');
      };
      recorder.onstop = () => {
        frameCancelRef.current?.();
        frameCancelRef.current = null;
        drawFrameRef.current = null;
        setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000));
        const type = recorder.mimeType || mimeType;
        const recording = new Blob(chunksRef.current, { type });
        if (recording.size > 0) {
          if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
          objectUrlRef.current = URL.createObjectURL(recording);
          setVideoUrl(objectUrlRef.current);
          setVideoType(type);
          setStatus('review');
          void saveRecording(recording, type, Math.floor((Date.now() - startedAtRef.current) / 1000))
            .then(refreshLibrary)
            .catch(() => setLibraryError('録画をWeb内に保存できませんでした。端末の空き容量を確認してください。'));
        } else {
          setErrorMessage('動画を保存できませんでした。もう一度録画してください。');
          setStatus('error');
        }
        stopTracks();
      };
      recorder.start(250);
      setStatus('recording');
    } catch {
      setErrorMessage('録画を開始できませんでした。ブラウザの録画対応状況をご確認ください。');
      stopTracks();
      setStatus('error');
    }
  };

  const stopRecording = () => {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
  };

  const changeQuality = async (next: '480p'|'720p'|'1080p'|'4k') => {
    setQuality(next);
    setQualityMessage('');
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const sourceVideo = liveVideoRef.current;
    const dimensions = outputDimensions(next, sourceVideo?.videoWidth, sourceVideo?.videoHeight);
    if (canvasRef.current) { canvasRef.current.width = dimensions.width; canvasRef.current.height = dimensions.height; }
    try {
      await track.applyConstraints({ width: { ideal: dimensions.width }, height: { ideal: dimensions.height } });
      const actual = track.getSettings();
      if (actual.width && actual.height && (actual.width < dimensions.width * 0.8 || actual.height < dimensions.height * 0.8)) {
        setQualityMessage(`カメラの上限により、実際は ${actual.width}×${actual.height} で撮影します。`);
      } else setQualityMessage(`撮影画質を ${next.toUpperCase()} に設定しました。`);
    } catch { setQualityMessage('このカメラでは選択した画質に変更できませんでした。'); }
  };

  const recordAgain = () => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    objectUrlRef.current = '';
    setVideoUrl('');
    setElapsed(0);
    void requestCamera(facing);
  };

  const switchCamera = () => {
    const next = facing === 'user' ? 'environment' : 'user';
    void requestCamera(next);
  };

  const downloadRecording = () => {
    if (!videoUrl) return;
    const extension = fileExtension(videoType);
    const link = document.createElement('a');
    link.href = videoUrl;
    link.download = `kiroku-${new Date().toISOString().slice(0, 10)}.${extension}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const downloadSaved = (record:SavedRecording) => {
    const url=URL.createObjectURL(record.blob), link=document.createElement('a');
    link.href=url; link.download=`kiroku-${new Date(record.createdAt).toISOString().replace(/[:.]/g,'-')}.${fileExtension(record.mimeType)}`;
    document.body.appendChild(link); link.click(); link.remove(); window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  const removeSaved = async (id:number) => {
    try { await deleteSavedRecording(id); await refreshLibrary(); }
    catch { setLibraryError('録画を削除できませんでした。'); }
  };
  const isLive = status === 'live' || status === 'recording';
  const isRecording = status === 'recording';
  const isReview = status === 'review';
  const canSwitch = cameraCount > 1 && status === 'live';
  const formatTime = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

  return (
    <div className="recorder-page">
      <header className="topbar">
        <a className="brand" href={import.meta.env.BASE_URL} data-testid="link-home">
          <span className="brand-mark" aria-hidden="true"><Video size={19} strokeWidth={1.8} /></span>
          <span className="brand-name">きろく</span>
        </a>
        <div className="privacy-pill"><LockKeyhole aria-hidden="true" /><span>動画はこの端末の外に送信されません</span></div>
      </header>

      <main className="main-shell fade-in">
        <section className="intro" aria-labelledby="page-title">
          <span className="eyebrow">YOUR PRIVATE RECORDING BOOTH</span>
          <h1 id="page-title">いまの自分を、そっと残す。</h1>
          <p>準備ができたら、カメラに向かって話してみてください。</p>
        </section>

        <section className="booth" aria-label="カメラ録画">
          <div className="booth-head">
            <div className="booth-label">
              <span className={`status-dot ${isRecording ? 'recording' : isLive ? 'live' : ''}`} />
              <span>{isRecording ? '録画中' : isReview ? '録画を確認' : isLive ? 'カメラ準備完了' : status === 'requesting' ? '接続しています' : '録画スペース'}</span>
            </div>
            <span className="booth-label"><ShieldCheck size={15} aria-hidden="true" />プライベート</span>
          </div>
          <div className="camera-area" data-testid="camera-preview">
            <video
              ref={liveVideoRef}
              className={`camera-video ${facing === 'user' ? 'mirrored' : ''}`}
              autoPlay
              muted
              playsInline
              aria-label="カメラのライブ映像"
              style={{ display: isLive ? 'block' : 'none', transform: `${facing === 'user' ? 'scaleX(-1) ' : ''}scale(${zoom})` }}
              data-testid="video-live-preview"
            />
            {isReview && videoUrl && (
              <video
                ref={playbackRef}
                className="playback-video"
                src={videoUrl}
                controls
                playsInline
                aria-label="録画した動画のプレビュー"
                data-testid="video-recording-playback"
              />
            )}
            {isLive && <div className="camera-shade" />}
            {isRecording && <div className="rec-state" aria-live="polite"><span className="status-dot recording" />録画中</div>}
            {isRecording && <div className="timer" aria-label={`録画時間 ${formatTime(elapsed)}`} data-testid="text-recording-time">{formatTime(elapsed)}</div>}
            {!isLive && !isReview && (
              <div className="camera-placeholder">
                <span className="placeholder-icon" aria-hidden="true">
                  {status === 'error' || status === 'unsupported' ? <CameraOff /> : status === 'requesting' ? <Camera /> : <Camera />}
                </span>
                <h2>{status === 'requesting' ? 'カメラを準備しています' : status === 'error' ? 'カメラに接続できませんでした' : status === 'unsupported' ? 'このブラウザでは利用できません' : 'あなたのペースで、はじめましょう'}</h2>
                <p>
                  {status === 'requesting'
                    ? 'カメラとマイクへのアクセスを確認しています。'
                    : status === 'error' || status === 'unsupported'
                      ? '設定を確認して、もう一度お試しください。'
                      : '映像はこのページ内だけで扱われます。録画を始めるときに、カメラとマイクの使用を確認します。'}
                </p>
                {(status === 'error' || status === 'unsupported') && (
                  <div className="error-note" role="alert">{errorMessage}</div>
                )}
              </div>
            )}
            {isLive && (
              <div className="camera-tools" aria-label="ズーム調整">
                <span>ズーム {zoom.toFixed(1)}×</span>
                <button type="button" onClick={() => setZoom(value => Math.max(1, Math.round((value - 0.1) * 10) / 10))} disabled={zoom <= 1} aria-label="ズームアウト">−</button>
                <input aria-label="ズーム倍率" type="range" min="1" max="10" step="0.1" value={zoom} onChange={event => setZoom(Number(event.target.value))} />
                <button type="button" onClick={() => setZoom(value => Math.min(10, Math.round((value + 0.1) * 10) / 10))} disabled={zoom >= 10} aria-label="ズームイン">＋</button>
                <div className="zoom-presets" aria-label="ズーム倍率プリセット">
                  {[1,1.5,2,3,5,10].map(value => <button key={value} type="button" className={zoom === value ? 'active' : ''} onClick={() => setZoom(value)}>{value}×</button>)}
                </div>
              </div>
            )}
            {isLive && cameraCount > 1 && (
              <button className="camera-switch" type="button" onClick={switchCamera} disabled={!canSwitch} aria-label="前面カメラと背面カメラを切り替える" title="カメラを切り替え" data-testid="button-switch-camera">
                <FlipHorizontal2 size={19} />
              </button>
            )}
          </div>

          <div className="controls">
            <div className="control-help">
              <Mic2 aria-hidden="true" />
              <span>{isRecording ? '落ち着いて話してください。停止すると再生できます。' : '音声もいっしょに録画します'}</span>
            </div>
            <div className="actions">
              {!isLive && !isReview && (
                <button className="btn btn-primary" type="button" onClick={() => void requestCamera()} disabled={status === 'requesting'} data-testid="button-start-camera">
                  <Camera size={16} />{status === 'requesting' ? '接続中…' : status === 'error' || status === 'unsupported' ? 'もう一度試す' : 'カメラを開く'}
                </button>
              )}
              {status === 'live' && (
                <>
                  <label className="format-choice">撮影画質
                    <select value={quality} onChange={event => void changeQuality(event.target.value as '480p'|'720p'|'1080p'|'4k')}>
                      <option value="480p">480p（軽量）</option><option value="720p">720p（標準）</option><option value="1080p">1080p（高画質）</option><option value="4k">4K（対応カメラのみ）</option>
                    </select>
                  </label>
                  <label className="format-choice">保存形式
                    <select value={formatChoice} onChange={(event) => setFormatChoice(event.target.value as 'mp4'|'mov')}>
                      <option value="mp4">MP4</option>
                      <option value="mov">MOV（対応ブラウザのみ）</option>
                    </select>
                  </label>
                  <button className="btn btn-primary" type="button" onClick={startRecording} data-testid="button-start-recording">
                    <span className="status-dot recording" />録画をはじめる
                  </button>
                </>
              )}
              {isRecording && (
                <label className="format-choice recording-quality">画質
                  <select value={quality} onChange={event => void changeQuality(event.target.value as '480p'|'720p'|'1080p'|'4k')}>
                    <option value="480p">480p</option><option value="720p">720p</option><option value="1080p">1080p</option><option value="4k">4K</option>
                  </select>
                </label>
              )}
              {isRecording && (
                <button className="btn btn-stop" type="button" onClick={stopRecording} data-testid="button-stop-recording">
                  <span className="status-dot" />録画を終了
                </button>
              )}
              {isReview && (
                <>
                  <button className="btn btn-secondary" type="button" onClick={recordAgain} data-testid="button-record-again">
                    <RotateCcw size={16} />撮り直す
                  </button>
                  <button className="btn btn-download" type="button" onClick={downloadRecording} data-testid="button-download-recording">
                    <Download size={16} />端末に保存
                  </button>
                </>
              )}
            </div>
            {qualityMessage && <p className="quality-message" role="status">{qualityMessage}</p>}
            <div className="controls-right">
              {isLive && !isRecording && (
                <button className="subtle-link" type="button" onClick={() => { stopTracks(); setStatus('idle'); }} data-testid="button-close-camera">
                  カメラを閉じる
                </button>
              )}
              {isReview && <span className="control-help"><Check size={15} />動画は端末内にあります</span>}
            </div>
          </div>
        </section>

        <section className="library-section" aria-label="保存した録画">
          <div className="library-heading"><div><span className="eyebrow">YOUR RECORDINGS</span><h2>保存した録画</h2></div><span className="library-count">{savedRecordings.length} / {MAX_RECORDINGS} 件</span></div>
          <p className="library-note">録画はこの端末のブラウザ内に保存されます。他の端末とは同期されません。最大50件まで保存し、上限を超えると古い録画から自動で整理します。</p>
          {libraryError && <p className="library-error" role="alert">{libraryError}</p>}
          {savedRecordings.length===0 ? <p className="library-empty">まだ保存された録画はありません。録画を終了すると、ここに自動保存されます。</p> : (
            <div className="recording-list">{savedRecordings.map(record=>(
              <article className="recording-item" key={record.id}>
                <div><strong>{new Date(record.createdAt).toLocaleString('ja-JP')}</strong><span>{fileExtension(record.mimeType).toUpperCase()} ・ {formatTime(record.duration)}</span></div>
                <div className="recording-actions">
                  <button type="button" className="subtle-link" onClick={()=>downloadSaved(record)}>ダウンロード</button>
                  <button type="button" className="subtle-link delete-link" onClick={()=>void removeSaved(record.id)}>削除</button>
                </div>
              </article>
            ))}</div>
          )}
        </section>
        <section className="below-grid" aria-label="安心してお使いいただくために">
          <article className="info-card">
            <span className="info-icon"><LockKeyhole aria-hidden="true" /></span>
            <div><h3>あなたの端末の中だけで</h3><p>映像や音声がサーバーへ送られることはありません。保存するまで、このページを閉じると録画は消えます。</p></div>
          </article>
          <article className="info-card">
            <span className="info-icon"><CircleHelp aria-hidden="true" /></span>
            <div><h3>いつでも撮り直せます</h3><p>録画を確認してから、保存するか撮り直すかを選べます。保存は「端末に保存」から行えます。</p></div>
          </article>
        </section>
      </main>
      <footer className="page-foot"><span>きろく — あなたのための、小さな録画室</span><span>LOCAL RECORDING · NO UPLOAD</span></footer>
      <div className="sr-only" role="status" aria-live="polite">{isRecording ? `録画中 ${formatTime(elapsed)}` : isReview ? '録画の確認ができます' : status === 'live' ? 'カメラの準備ができました' : ''}</div>
    </div>
  );
}

function Router() {
  return (
    // Keep a shared shell (sidebar, navbar) outside the boundary so it
    // survives a page crash.
    <RoutedErrorBoundary>
      <Switch>
        <Route path="/" component={Home} />
        <Route component={NotFound} />
      </Switch>
    </RoutedErrorBoundary>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
