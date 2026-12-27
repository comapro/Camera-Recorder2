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

function Home() {
  const [status, setStatus] = useState<'idle' | 'requesting' | 'live' | 'recording' | 'review' | 'error' | 'unsupported'>('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [videoUrl, setVideoUrl] = useState('');
  const [videoType, setVideoType] = useState('');
  const [cameraCount, setCameraCount] = useState(0);
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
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
      const videoConstraints: MediaTrackConstraints = preferred
        ? { deviceId: { exact: preferred.deviceId } }
        : { facingMode: { ideal: nextFacing }, width: { ideal: 1280 }, height: { ideal: 720 } };
      const stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: true });
      streamRef.current = stream;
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
  }, [facing, stopTracks]);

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

  useEffect(() => () => {
    stopTracks();
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
  }, [stopTracks]);

  const startRecording = () => {
    const stream = streamRef.current;
    if (!stream) return;
    if (!window.MediaRecorder) {
      stopTracks();
      setStatus('unsupported');
      setErrorMessage('このブラウザは録画に対応していません。最新のChrome、Safari、Firefoxのいずれかをお試しください。');
      return;
    }
    const supportedTypes = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
    const mimeType = supportedTypes.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
    try {
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      recorderRef.current = recorder;
      setElapsed(0);
      startedAtRef.current = Date.now();
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        setErrorMessage('録画中に問題が発生しました。カメラを確認して、もう一度お試しください。');
        stopTracks();
        setStatus('error');
      };
      recorder.onstop = () => {
        setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000));
        const type = recorder.mimeType || mimeType || 'video/webm';
        const recording = new Blob(chunksRef.current, { type });
        if (recording.size > 0) {
          if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
          objectUrlRef.current = URL.createObjectURL(recording);
          setVideoUrl(objectUrlRef.current);
          setVideoType(type);
          setStatus('review');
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
    const extension = videoType.includes('mp4') ? 'mp4' : 'webm';
    const link = document.createElement('a');
    link.href = videoUrl;
    link.download = `kiroku-${new Date().toISOString().slice(0, 10)}.${extension}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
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
              style={{ display: isLive ? 'block' : 'none' }}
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
                <button className="btn btn-primary" type="button" onClick={startRecording} data-testid="button-start-recording">
                  <span className="status-dot recording" />録画をはじめる
                </button>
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
