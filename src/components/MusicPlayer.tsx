import { Disc3, Music2, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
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

type CatalogTrack = {
  id: string;
  title: string;
  artist: string;
  album?: string;
  audio: string;
  artwork: string | null;
  duration: number;
};

type Track = {
  id?: string;
  title: string | null;
  artist: string;
  album?: string;
  artwork: string | null;
};

type MusicWindow = Window & {
  hd2MusicControls?: {
    toggle?: () => void;
    stop: () => void;
    previous?: () => void;
    next?: () => void;
    seek?: (seconds: number) => void;
    handoff?: (trackId: string, position: number, autoplay: boolean) => void;
  };
};

type MusicContext = {
  track: Track | null;
  playing: boolean;
  position: number;
  duration: number;
  trackIndex: number;
  trackCount: number;
  canSeek: boolean;
  mounted: boolean;
  iframeSrc: string;
  frame: RefObject<HTMLIFrameElement | null>;
  visible: boolean;
  open: () => void;
  minimize: () => void;
  toggle: () => void;
  previous: () => void;
  next: () => void;
  seek: (seconds: number) => void;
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
  } catch {
    return false;
  }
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

function safeAudioUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (/^\/(sona|hd2music)\/api\/v1\/tracks\/[a-f0-9]{24}\/audio$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function parseCatalogTracks(data: unknown): CatalogTrack[] {
  if (!data || typeof data !== 'object') return [];
  const obj = data as { recommended?: unknown[]; workspaces?: Array<{ tracks?: unknown[] }> };
  const rawList: unknown[] = [
    ...(Array.isArray(obj.recommended) ? obj.recommended : []),
    ...(Array.isArray(obj.workspaces) ? obj.workspaces.flatMap((ws) => (Array.isArray(ws?.tracks) ? ws.tracks : [])) : []),
  ];
  const seen = new Set<string>();
  const result: CatalogTrack[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id : '';
    const audio = safeAudioUrl(rec.audio);
    if (!id || !audio || seen.has(id)) continue;
    seen.add(id);
    result.push({
      id,
      title: typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : '제목 없음',
      artist: typeof rec.artist === 'string' ? rec.artist.trim() : '',
      album: typeof rec.album === 'string' && rec.album.trim() ? rec.album.trim() : undefined,
      audio,
      artwork: cover(rec.cover),
      duration: typeof rec.duration === 'number' && Number.isFinite(rec.duration) && rec.duration > 0 ? rec.duration : 0,
    });
  }
  return result;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function stopIframePlayback(frame: HTMLIFrameElement | null) {
  try {
    (frame?.contentWindow as MusicWindow | null)?.hd2MusicControls?.stop();
  } catch {
    // Removing the frame also stops playback if its document is no longer reachable.
  }
}

function toggleIframePlayback(frame: HTMLIFrameElement | null): boolean {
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
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const trackerRef = useRef(new IframeHistoryTracker());

  const [playlist, setPlaylist] = useState<CatalogTrack[]>([]);
  const [trackIndex, setTrackIndex] = useState(0);
  const [track, setTrack] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);
  const [iframeSrc, setIframeSrc] = useState(MUSIC_PATH + '?embed=launcher');

  const playlistRef = useRef<CatalogTrack[]>([]);
  const trackRef = useRef<Track | null>(null);
  const trackIndexRef = useRef(0);
  const playingRef = useRef(false);
  const positionRef = useRef(0);
  const mountedRef = useRef(false);
  const iframeActiveRef = useRef(false);
  const handoffPendingRef = useRef(false);
  const handoffTimerRef = useRef<number | null>(null);
  const pausedByAppRef = useRef(false);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    playlistRef.current = playlist;
  }, [playlist]);

  useEffect(() => {
    trackRef.current = track;
  }, [track]);

  useEffect(() => {
    positionRef.current = position;
  }, [position]);

  useEffect(() => {
    trackIndexRef.current = trackIndex;
  }, [trackIndex]);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  useEffect(() => {
    mountedRef.current = mounted;
  }, [mounted]);

  const ensureAudio = useCallback(() => {
    if (!audioRef.current) {
      const audio = new Audio();
      audio.preload = 'metadata';
      audioRef.current = audio;
    }
    return audioRef.current;
  }, []);

  const pauseNativeAudio = useCallback(() => {
    const audio = audioRef.current;
    if (audio && !audio.paused) {
      audio.pause();
    }
  }, []);

  const loadAndPlayIndex = useCallback(
    (index: number, shouldPlay: boolean) => {
      const list = playlistRef.current;
      if (list.length === 0) return;
      const safeIndex = ((index % list.length) + list.length) % list.length;
      const item = list[safeIndex];
      const audio = ensureAudio();

      if (mountedRef.current) {
        stopIframePlayback(frame.current);
      }
      iframeActiveRef.current = false;

      setTrackIndex(safeIndex);
      trackIndexRef.current = safeIndex;
      setTrack({
        id: item.id,
        title: item.title,
        artist: item.artist,
        album: item.album,
        artwork: item.artwork,
      });
      setPosition(0);
      setDuration(item.duration);

      const resolvedSrc = new URL(item.audio, location.origin).href;
      if (audio.src !== resolvedSrc) {
        audio.src = resolvedSrc;
      } else {
        audio.currentTime = 0;
      }

      if (shouldPlay) {
        const playPromise = audio.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => {
            setPlaying(false);
          });
        }
      } else {
        audio.pause();
        setPlaying(false);
      }
    },
    [ensureAudio],
  );

  // Bind native <audio> lifecycle events once
  useEffect(() => {
    const audio = ensureAudio();
    const onPlay = () => {
      if (!iframeActiveRef.current) setPlaying(true);
    };
    const onPause = () => {
      if (!iframeActiveRef.current) setPlaying(false);
    };
    const onTimeUpdate = () => {
      if (!iframeActiveRef.current) {
        setPosition(audio.currentTime || 0);
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          setDuration(audio.duration);
        }
      }
    };
    const onLoadedMetadata = () => {
      if (!iframeActiveRef.current && Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    };
    const onEnded = () => {
      if (!iframeActiveRef.current && playlistRef.current.length > 0) {
        loadAndPlayIndex(trackIndexRef.current + 1, true);
      }
    };
    const onError = () => {
      if (!iframeActiveRef.current) setPlaying(false);
    };

    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    return () => {
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
      audio.pause();
    };
  }, [ensureAudio, loadAndPlayIndex]);

  const open = useCallback(() => {
    trackerRef.current.reset();
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    pausedByAppRef.current = false;

    const currentTrack = trackRef.current;
    const currentPos =
      !iframeActiveRef.current && audioRef.current && audioRef.current.src
        ? audioRef.current.currentTime || 0
        : positionRef.current || 0;
    const wasPlaying = playingRef.current;

    if (!iframeActiveRef.current && currentTrack?.id) {
      if (mountedRef.current) {
        const handoffFn = (frame.current?.contentWindow as MusicWindow | null)?.hd2MusicControls?.handoff;
        if (typeof handoffFn === 'function') {
          pauseNativeAudio();
          iframeActiveRef.current = true;
          handoffFn(currentTrack.id, currentPos, wasPlaying);
          setVisible(true);
          return;
        }
      }
      const qs = new URLSearchParams({
        embed: 'launcher',
        track: currentTrack.id,
        t: currentPos.toFixed(1),
        autoplay: wasPlaying ? '1' : '0',
      });
      setIframeSrc(`${MUSIC_PATH}?${qs.toString()}`);
      if (wasPlaying) {
        handoffPendingRef.current = true;
        if (handoffTimerRef.current !== null) window.clearTimeout(handoffTimerRef.current);
        handoffTimerRef.current = window.setTimeout(() => {
          handoffPendingRef.current = false;
          pauseNativeAudio();
        }, 4000);
      } else {
        pauseNativeAudio();
      }
    } else if (!iframeActiveRef.current) {
      pauseNativeAudio();
    }

    setMounted(true);
    setVisible(true);
  }, [pauseNativeAudio]);

  const minimize = useCallback(() => {
    trackerRef.current.reset();
    setVisible(false);
  }, []);

  const toggle = useCallback(() => {
    pausedByAppRef.current = false;
    if (iframeActiveRef.current && mountedRef.current && toggleIframePlayback(frame.current)) {
      return;
    }
    const list = playlistRef.current;
    if (list.length === 0) {
      open();
      return;
    }
    const audio = ensureAudio();
    const current = list[trackIndexRef.current] ?? list[0];
    const resolvedSrc = new URL(current.audio, location.origin).href;
    if (audio.src !== resolvedSrc) {
      loadAndPlayIndex(trackIndexRef.current, true);
      return;
    }
    if (audio.paused) {
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => setPlaying(false));
      }
    } else {
      audio.pause();
    }
  }, [ensureAudio, loadAndPlayIndex, open]);

  const previous = useCallback(() => {
    pausedByAppRef.current = false;
    if (iframeActiveRef.current && mountedRef.current) {
      const fn = (frame.current?.contentWindow as MusicWindow | null)?.hd2MusicControls?.previous;
      if (typeof fn === 'function') {
        fn();
        return;
      }
    }
    const audio = ensureAudio();
    if (!iframeActiveRef.current && audio.currentTime > 3) {
      audio.currentTime = 0;
      setPosition(0);
      return;
    }
    loadAndPlayIndex(trackIndexRef.current - 1, playingRef.current);
  }, [ensureAudio, loadAndPlayIndex]);

  const next = useCallback(() => {
    pausedByAppRef.current = false;
    if (iframeActiveRef.current && mountedRef.current) {
      const fn = (frame.current?.contentWindow as MusicWindow | null)?.hd2MusicControls?.next;
      if (typeof fn === 'function') {
        fn();
        return;
      }
    }
    loadAndPlayIndex(trackIndexRef.current + 1, playingRef.current);
  }, [loadAndPlayIndex]);

  const seek = useCallback(
    (seconds: number) => {
      if (!Number.isFinite(seconds)) return;
      if (iframeActiveRef.current && mountedRef.current) {
        const fn = (frame.current?.contentWindow as MusicWindow | null)?.hd2MusicControls?.seek;
        if (typeof fn === 'function') {
          fn(seconds);
        }
        return;
      }
      const audio = audioRef.current;
      if (!audio) return;
      const maxDur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
      const clamped = Math.max(0, Math.min(maxDur || seconds, seconds));
      audio.currentTime = clamped;
      setPosition(clamped);
    },
    [duration],
  );

  const pauseForApp = useCallback(() => {
    if (!playingRef.current) return;
    if (iframeActiveRef.current && mountedRef.current) {
      if (toggleIframePlayback(frame.current)) {
        pausedByAppRef.current = true;
      }
      return;
    }
    const audio = audioRef.current;
    if (audio && !audio.paused) {
      audio.pause();
      pausedByAppRef.current = true;
    }
  }, []);

  const resumeAfterApp = useCallback(() => {
    if (!pausedByAppRef.current) return;
    pausedByAppRef.current = false;
    if (playingRef.current) return;
    if (iframeActiveRef.current && mountedRef.current) {
      toggleIframePlayback(frame.current);
      return;
    }
    const audio = audioRef.current;
    if (audio && audio.src) {
      const p = audio.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  }, []);

  const stop = useCallback(() => {
    trackerRef.current.reset();
    pausedByAppRef.current = false;
    handoffPendingRef.current = false;
    if (handoffTimerRef.current !== null) {
      window.clearTimeout(handoffTimerRef.current);
      handoffTimerRef.current = null;
    }
    pauseNativeAudio();
    stopIframePlayback(frame.current);
    iframeActiveRef.current = false;
    setPlaying(false);
    setPosition(0);
    setVisible(false);
    setMounted(false);
    opener.current?.focus();
    opener.current = null;
  }, [pauseNativeAudio]);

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

  // Preload catalog playlist from /sona/api/v1/catalog for the Home widget
  useEffect(() => {
    const controller = new AbortController();
    fetch('/sona/api/v1/catalog', { cache: 'no-store', signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return;
        const data = await res.json();
        if (controller.signal.aborted) return;
        const tracks = parseCatalogTracks(data);
        if (tracks.length === 0) return;
        setPlaylist(tracks);
        playlistRef.current = tracks;
        const first = tracks[0];
        setTrack((previous) =>
          previous ?? {
            id: first.id,
            title: first.title,
            artist: first.artist,
            album: first.album,
            artwork: first.artwork,
          },
        );
        if (first.duration > 0) {
          setDuration((prev) => prev || first.duration);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  // Sync MediaSession API for mobile lock-screen / notification controls
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !track) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'SONA',
        artist: track.artist || 'HD2Lab',
        album: track.album || 'SONA',
        artwork: track.artwork
          ? [{ src: new URL(track.artwork, location.origin).href, sizes: '256x256', type: 'image/webp' }]
          : [],
      });
      navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
      navigator.mediaSession.setActionHandler('play', () => {
        if (!playingRef.current) toggle();
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        if (playingRef.current) toggle();
      });
      navigator.mediaSession.setActionHandler('previoustrack', previous);
      navigator.mediaSession.setActionHandler('nexttrack', next);
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (typeof details.seekTime === 'number') seek(details.seekTime);
      });
    } catch {
      /* ignore unsupported MediaSession actions */
    }
  }, [track, playing, toggle, previous, next, seek]);

  // Keep listening while SONA iframe is mounted so background playback updates the Home widget in real time.
  useEffect(() => {
    if (!mounted) return;
    const receive = (event: MessageEvent) => {
      const message = event.data;
      if (event.origin !== location.origin || event.source !== frame.current?.contentWindow || message?.type !== 'hd2music:state') return;
      const isPlaying = Boolean(message.playing);
      if (isPlaying) {
        if (handoffTimerRef.current !== null) {
          window.clearTimeout(handoffTimerRef.current);
          handoffTimerRef.current = null;
        }
        handoffPendingRef.current = false;
        pauseNativeAudio();
        iframeActiveRef.current = true;
      } else if (handoffPendingRef.current && message.ready && !message.loading) {
        // SONA finished loading the handed-off track (e.g. autoplay paused by browser policy).
        if (handoffTimerRef.current !== null) {
          window.clearTimeout(handoffTimerRef.current);
          handoffTimerRef.current = null;
        }
        handoffPendingRef.current = false;
        pauseNativeAudio();
        iframeActiveRef.current = true;
      }
      if (!iframeActiveRef.current && !isPlaying) return;
      const trackId = typeof message.trackId === 'string' ? message.trackId : undefined;
      const title = typeof message.title === 'string' ? message.title : null;
      const artist = typeof message.artist === 'string' ? message.artist : '';
      const artwork = cover(message.artwork);
      setPlaying(isPlaying);
      if (typeof message.position === 'number' && Number.isFinite(message.position)) {
        setPosition(message.position);
      }
      if (typeof message.duration === 'number' && Number.isFinite(message.duration)) {
        setDuration(message.duration);
      }
      setTrack((previous) =>
        previous && previous.id === trackId && previous.title === title && previous.artist === artist && previous.artwork === artwork
          ? previous
          : { id: trackId, title, artist, album: previous?.album, artwork },
      );
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [mounted, pauseNativeAudio]);

  return (
    <Context.Provider
      value={{
        track,
        playing,
        position,
        duration,
        trackIndex,
        trackCount: playlist.length,
        canSeek: duration > 0,
        mounted,
        iframeSrc,
        frame,
        visible,
        open,
        minimize,
        toggle,
        previous,
        next,
        seek,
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
  const { mounted, visible, iframeSrc, frame, stop, onFrameLoad, resetHistory } = useMusicLauncher();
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
          stopIframePlayback(frame.current);
          setReloadSeq((sequence) => sequence + 1);
        }}
      />
      <iframe
        key={reloadSeq}
        ref={frame}
        onLoad={onFrameLoad}
        title="SONA"
        src={iframeSrc}
        className="min-h-0 w-full flex-1 border-0"
        allow="autoplay"
        sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups"
      />
    </section>
  );
}

export function MusicWidget() {
  const { track, playing, position, duration, trackIndex, trackCount, canSeek, open, toggle, previous, next, seek } = useMusicLauncher();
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
        <div className="flex w-full min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={open}
            aria-label="SONA 전체 플레이어 열기"
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl text-left transition hover:opacity-95 focus-visible:outline-2 focus-visible:outline-violet-300"
          >
            {hasArt ? (
              <img
                src={track!.artwork!}
                alt=""
                onError={() => setImgFailed(true)}
                className={`size-12 shrink-0 rounded-xl object-cover shadow-lg ring-1 ${
                  playing ? 'ring-violet-400/60' : 'ring-white/15'
                }`}
              />
            ) : (
              <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-violet-600/80 via-purple-700/80 to-indigo-900/90 text-violet-100 shadow-lg ring-1 ring-white/15">
                <Disc3 className={`size-5 ${playing ? 'animate-spin' : ''}`} style={playing ? { animationDuration: '4s' } : undefined} aria-hidden />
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
                ) : trackCount > 0 ? (
                  <span className="text-[10px] text-slate-400">
                    {trackIndex + 1} / {trackCount}
                  </span>
                ) : null}
              </span>
              <strong className="mt-0.5 block truncate text-sm font-semibold text-white">
                {track?.title || '음악 보관함'}
              </strong>
              <span className="block truncate text-xs text-slate-300">
                {subline || 'SONA에서 음악 감상하기'}
              </span>
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            {trackCount > 1 && (
              <button
                type="button"
                onClick={previous}
                aria-label="이전 곡"
                className="grid size-8 place-items-center rounded-full text-slate-200 transition hover:bg-white/15 hover:text-white active:scale-95 focus-visible:outline-2 focus-visible:outline-violet-300"
              >
                <SkipBack className="size-4 fill-current" aria-hidden />
              </button>
            )}
            <button
              type="button"
              onClick={toggle}
              aria-label={playing ? '일시정지' : '재생'}
              className="grid size-10 place-items-center rounded-full bg-gradient-to-br from-violet-500 to-fuchsia-500 text-white shadow-md shadow-violet-950/50 transition hover:brightness-110 active:scale-95 focus-visible:outline-2 focus-visible:outline-violet-300"
            >
              {playing ? <Pause className="size-4 fill-current" aria-hidden /> : <Play className="size-4 translate-x-[1px] fill-current" aria-hidden />}
            </button>
            {trackCount > 1 && (
              <button
                type="button"
                onClick={next}
                aria-label="다음 곡"
                className="grid size-8 place-items-center rounded-full text-slate-200 transition hover:bg-white/15 hover:text-white active:scale-95 focus-visible:outline-2 focus-visible:outline-violet-300"
              >
                <SkipForward className="size-4 fill-current" aria-hidden />
              </button>
            )}
          </div>
        </div>

        {/* Interactive Playback Progress Bar */}
        <div className="flex items-center gap-2 px-0.5">
          <span className="w-8 shrink-0 font-mono text-[10px] text-slate-300">
            {formatTime(position)}
          </span>
          <div className="relative flex h-4 flex-1 items-center">
            <div className="h-1 w-full overflow-hidden rounded-full bg-white/15">
              <div
                className="h-full rounded-full bg-gradient-to-r from-violet-400 to-fuchsia-400 transition-[width] duration-150"
                style={{ width: `${pct}%` }}
              />
            </div>
            {canSeek && (
              <input
                type="range"
                min={0}
                max={duration}
                step={0.5}
                value={Math.min(duration, position)}
                aria-label="재생 위치 탐색"
                onChange={(e) => seek(Number(e.target.value))}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
            )}
          </div>
          <span className="w-8 shrink-0 text-right font-mono text-[10px] text-slate-400">
            {duration > 0 ? formatTime(duration) : '--:--'}
          </span>
        </div>
      </div>
    </div>
  );
}
