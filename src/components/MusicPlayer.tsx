import { Disc3, ExternalLink, Music2, Pause, Play } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { broadcastLauncherViewport } from '../data/embed';
import { attachSameOriginHistoryListeners, IframeHistoryTracker, type FrameWindowLike } from '../data/iframeHistory';
import { ServiceTopBar } from './ServiceTopBar';

const MUSIC_PATH = '/sona/';
const MUSIC_APP = {
  name: 'SONA',
  url: MUSIC_PATH,
  iconName: 'Music2',
  gradient: 'from-violet-500 via-purple-500 to-fuchsia-600',
};

type Track = { title: string | null; artist: string; album?: string; artwork: string | null };
type MusicWindow = Window & { hd2MusicControls?: { toggle?: () => void; stop: () => void } };
type MusicContext = {
  track: Track | null;
  playing: boolean;
  position: number;
  duration: number;
  mounted: boolean;
  frame: RefObject<HTMLIFrameElement | null>;
  visible: boolean;
  open: () => void;
  minimize: () => void;
  toggle: () => void;
  pauseForApp: () => void;
  resumeAfterApp: () => void;
  stop: () => void;
  goBack: () => boolean;
  onFrameLoad: () => void;
  resetHistory: () => void;
};
const Context = createContext<MusicContext | null>(null);

export function isMusicApp(url: string) {
  try {
    const resolved = new URL(url, location.origin);
    const normalized = resolved.pathname.replace(/\/$/, '');
    return resolved.origin === location.origin && (normalized === '/sona' || normalized === '/hd2music');
  } catch { return false; }
}

export function useMusicLauncher() {
  const controls = useContext(Context);
  if (!controls) throw new Error('Missing Launcher music provider');
  return controls;
}

function cover(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (/^data:image\/(png|jpeg|gif|webp);base64,[a-z\d+/=]+$/i.test(trimmed) && trimmed.length <= 330000) return trimmed;
  if (/^\/(sona|hd2music)\/api\/v1\/covers\/[a-f0-9]{24}(\?w=\d+)?$/.test(trimmed)) {
    return trimmed.includes('?') ? trimmed : `${trimmed}?w=256`;
  }
  if (/^\/(sona|hd2music)\/api\/v1\/tracks\/[a-f0-9]{24}\/cover(\?w=\d+)?$/.test(trimmed)) {
    return trimmed.includes('?') ? trimmed : `${trimmed}?w=256`;
  }
  return null;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function stopPlayback(frame: HTMLIFrameElement | null) {
  try {
    (frame?.contentWindow as MusicWindow | null)?.hd2MusicControls?.stop();
  } catch {
    // Removing the frame also stops playback if its document is no longer reachable.
  }
}

function togglePlayback(frame: HTMLIFrameElement | null): boolean {
  try {
    const fn = (frame?.contentWindow as MusicWindow | null)?.hd2MusicControls?.toggle;
    if (typeof fn === 'function') {
      fn();
      return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

export function MusicPlayerProvider({ children }: { children: ReactNode }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const trackerRef = useRef(new IframeHistoryTracker());
  const [track, setTrack] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);
  const playingRef = useRef(false);
  const mountedRef = useRef(false);
  const pausedByAppRef = useRef(false);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  useEffect(() => {
    mountedRef.current = mounted;
  }, [mounted]);

  const open = useCallback(() => {
    trackerRef.current.reset();
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    pausedByAppRef.current = false;
    setMounted(true);
    setVisible(true);
  }, []);

  const minimize = useCallback(() => {
    trackerRef.current.reset();
    setVisible(false);
  }, []);

  const toggle = useCallback(() => {
    pausedByAppRef.current = false;
    if (mountedRef.current && togglePlayback(frame.current)) return;
    open();
  }, [open]);

  const pauseForApp = useCallback(() => {
    if (!mountedRef.current || !playingRef.current) return;
    if (togglePlayback(frame.current)) {
      pausedByAppRef.current = true;
    }
  }, []);

  const resumeAfterApp = useCallback(() => {
    if (!mountedRef.current || !pausedByAppRef.current) return;
    pausedByAppRef.current = false;
    if (!playingRef.current) {
      togglePlayback(frame.current);
    }
  }, []);

  const stop = useCallback(() => {
    trackerRef.current.reset();
    pausedByAppRef.current = false;
    stopPlayback(frame.current);
    setPlaying(false);
    setPosition(0);
    setVisible(false);
    setMounted(false);
    opener.current?.focus();
    opener.current = null;
  }, []);

  const resetHistory = useCallback(() => {
    trackerRef.current.reset();
  }, []);

  const onFrameLoad = useCallback(() => {
    trackerRef.current.onLoadCleared();
    broadcastLauncherViewport(frame.current);
    const win = frame.current?.contentWindow as FrameWindowLike | null | undefined;
    if (!win) return;
    try {
      const href = win.location.href;
      trackerRef.current.recordSameOriginUrl(href);
      attachSameOriginHistoryListeners(win, trackerRef.current);
    } catch {
      trackerRef.current.recordCrossOriginLoad();
    }
  }, []);

  const goBack = useCallback(() => {
    const win = frame.current?.contentWindow as FrameWindowLike | null | undefined;
    return trackerRef.current.goBack(win, window);
  }, []);

  // Preload first recommended track from /sona/api/v1/catalog for the Home widget
  useEffect(() => {
    const controller = new AbortController();
    fetch('/sona/api/v1/catalog', { cache: 'no-store', signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return;
        const data = await res.json();
        const first = Array.isArray(data?.recommended) ? data.recommended[0] : null;
        if (!first || controller.signal.aborted) return;
        const title = typeof first.title === 'string' ? first.title : null;
        const artist = typeof first.artist === 'string' ? first.artist : '';
        const album = typeof first.album === 'string' ? first.album : undefined;
        const artwork = cover(first.cover);
        if (typeof first.duration === 'number' && first.duration > 0) {
          setDuration((prev) => prev || first.duration);
        }
        setTrack((previous) => previous ?? { title, artist, album, artwork });
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  // Keep listening while mounted so background playback updates the Home widget in real time.
  useEffect(() => {
    if (!mounted) return;
    const receive = (event: MessageEvent) => {
      const message = event.data;
      if (event.origin !== location.origin || event.source !== frame.current?.contentWindow || message?.type !== 'hd2music:state') return;
      const title = typeof message.title === 'string' ? message.title : null;
      const artist = typeof message.artist === 'string' ? message.artist : '';
      const artwork = cover(message.artwork);
      setPlaying(Boolean(message.playing));
      if (typeof message.position === 'number' && Number.isFinite(message.position)) {
        setPosition(message.position);
      }
      if (typeof message.duration === 'number' && Number.isFinite(message.duration)) {
        setDuration(message.duration);
      }
      setTrack((previous) => previous && previous.title === title && previous.artist === artist && previous.artwork === artwork
        ? previous
        : { title, artist, album: previous?.album, artwork });
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [mounted]);

  return (
    <Context.Provider
      value={{
        track,
        playing,
        position,
        duration,
        mounted,
        frame,
        visible,
        open,
        minimize,
        toggle,
        pauseForApp,
        resumeAfterApp,
        stop,
        goBack,
        onFrameLoad,
        resetHistory,
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function MusicPlayerSurface({ desktop = false }: { desktop?: boolean }) {
  const { mounted, visible, frame, stop, onFrameLoad, resetHistory } = useMusicLauncher();
  const [reloadSeq, setReloadSeq] = useState(0);
  const surface = useRef<HTMLElement>(null);
  useEffect(() => {
    if (visible) surface.current?.focus({ preventScroll: true });
  }, [visible]);

  if (!mounted) return null;
  return (
    <section
      ref={surface}
      tabIndex={-1}
      aria-label="SONA 플레이어"
      aria-hidden={!visible}
      className={
        visible
          ? 'absolute inset-0 z-[25] flex flex-col bg-slate-950 text-white md:z-40'
          : 'pointer-events-none invisible absolute inset-0 -z-10 flex flex-col bg-slate-950 text-white'
      }
    >
      <ServiceTopBar
        app={MUSIC_APP}
        onClose={desktop ? stop : undefined}
        onReload={() => {
          resetHistory();
          stopPlayback(frame.current);
          setReloadSeq((sequence) => sequence + 1);
        }}
      />
      <iframe
        key={reloadSeq}
        ref={frame}
        onLoad={onFrameLoad}
        title="SONA"
        src={MUSIC_PATH + '?embed=launcher'}
        className="min-h-0 w-full flex-1 border-0"
        allow="autoplay"
        sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups"
      />
    </section>
  );
}

export function MusicWidget() {
  const { track, playing, position, duration, mounted, open, toggle } = useMusicLauncher();
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [track?.artwork]);

  const hasArt = Boolean(track?.artwork) && !imgFailed;
  const pct = duration > 0 ? Math.min(100, Math.max(0, (position / duration) * 100)) : 0;
  const subline = [track?.artist, track?.album].filter(Boolean).join(' · ');

  return (
    <div className="relative overflow-hidden rounded-xl">
      {hasArt && (
        <img
          src={track!.artwork!}
          alt=""
          aria-hidden
          className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-25 blur-2xl"
        />
      )}
      <div className="relative z-10 flex flex-col gap-2.5 p-1">
        <div className="flex w-full min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={open}
            aria-label="SONA 전체 플레이어 열기"
            className="group flex min-w-0 flex-1 items-center gap-3 rounded-xl text-left transition hover:opacity-95 focus-visible:outline-2 focus-visible:outline-violet-300"
          >
            {hasArt ? (
              <img
                src={track!.artwork!}
                alt=""
                onError={() => setImgFailed(true)}
                className={`size-13 shrink-0 rounded-xl object-cover shadow-lg ring-1 ${
                  playing ? 'ring-violet-400/60' : 'ring-white/15'
                }`}
              />
            ) : (
              <span className="grid size-13 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-violet-600/80 via-purple-700/80 to-indigo-900/90 text-violet-100 shadow-lg ring-1 ring-white/15">
                <Disc3 className={`size-6 ${playing ? 'animate-spin' : ''}`} style={playing ? { animationDuration: '4s' } : undefined} aria-hidden />
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-[11px] font-medium text-violet-200/90">
                <Music2 className="size-3 shrink-0" aria-hidden />
                <span>SONA</span>
                {playing ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                    <span className="size-1.5 animate-pulse rounded-full bg-emerald-400" />
                    재생 중
                  </span>
                ) : (
                  <span className="text-[10px] text-slate-400">추천 트랙</span>
                )}
              </span>
              <strong className="mt-0.5 block truncate text-sm font-semibold text-white">
                {track?.title || '음악 보관함'}
              </strong>
              <span className="block truncate text-xs text-slate-300">
                {subline || 'SONA에서 음악 감상하기'}
              </span>
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={toggle}
              aria-label={mounted ? (playing ? '일시정지' : '재생') : 'SONA 열기'}
              className="grid size-10 place-items-center rounded-full bg-gradient-to-br from-violet-500 to-fuchsia-500 text-white shadow-md shadow-violet-950/50 transition hover:brightness-110 active:scale-95 focus-visible:outline-2 focus-visible:outline-violet-300"
            >
              {playing ? <Pause className="size-4 fill-current" aria-hidden /> : <Play className="size-4 translate-x-[1px] fill-current" aria-hidden />}
            </button>
            <button
              type="button"
              onClick={open}
              aria-label="SONA 열기"
              title="SONA 열기"
              className="grid size-9 place-items-center rounded-full border border-white/15 bg-white/5 text-slate-200 transition hover:bg-white/15 hover:text-white active:scale-95 focus-visible:outline-2 focus-visible:outline-violet-300"
            >
              <ExternalLink className="size-3.5" aria-hidden />
            </button>
          </div>
        </div>

        {/* Progress / Status Bar */}
        <div className="flex items-center gap-2 px-0.5">
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/15">
            <div
              className="h-full rounded-full bg-gradient-to-r from-violet-400 to-fuchsia-400 transition-[width] duration-300"
              style={{ width: `${duration > 0 ? pct : playing ? 35 : 0}%` }}
            />
          </div>
          <span className="shrink-0 font-mono text-[10px] text-slate-300">
            {duration > 0 ? `${formatTime(position)} / ${formatTime(duration)}` : 'SONA ↗'}
          </span>
        </div>
      </div>
    </div>
  );
}
