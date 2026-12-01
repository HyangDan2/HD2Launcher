import { Activity, ChevronDown, ChevronRight, Images, Pause, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { MusicWidget } from './MusicPlayer';
import type { PatchChange, PatchNote } from '../types/launcher';

const BASE = import.meta.env.BASE_URL;
const photoThumb1 = BASE + 'wallpapers/thumbs/photo-1.webp';
const photoThumb2 = BASE + 'wallpapers/thumbs/photo-2.webp';
const GRAM_REFRESH_MS = 60_000;
const PHOTO_REFRESH_MS = 60_000;
const PATCH_REFRESH_MS = 300_000;

const tile = 'min-w-0 rounded-2xl border border-white/20 bg-slate-950/85 p-3 text-white shadow-lg backdrop-blur-md';
const control = 'inline-flex min-h-9 items-center justify-center gap-1 rounded-lg px-2 text-xs text-slate-100 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-violet-300';
const heading = 'flex min-w-0 items-center gap-2 text-sm font-semibold';
const pending = 'shrink-0 text-[11px] text-violet-200';

export function WidgetHome({ active, onOpenLog, onOpenApps, onOpenMoments, onOpenPhotos }: {
  active: boolean;
  onOpenLog: () => void;
  onOpenApps: () => void;
  onOpenMoments: () => void;
  onOpenPhotos: () => void;
}) {
  const [changes, setChanges] = useState<PatchChange[]>([]);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [loading, setLoading] = useState(true);
  const [gram, setGram] = useState<{ caption: string; image: string; alt: string } | null>(null);
  const [gramStatus, setGramStatus] = useState<'loading' | 'empty' | 'error' | 'ready'>('loading');
  const [photoThumbs, setPhotoThumbs] = useState<Array<{ thumbUrl: string; title: string; createdAt?: string }>>([]);
  const [photoTotal, setPhotoTotal] = useState<number>(0);
  const gramFetchedAtRef = useRef(0);
  const photoFetchedAtRef = useRef(0);
  const patchFetchedAtRef = useRef(0);

  useEffect(() => {
    if (!active) return;
    if (photoFetchedAtRef.current > 0 && Date.now() - photoFetchedAtRef.current < PHOTO_REFRESH_MS) return;
    const controller = new AbortController();
    fetch('/hd2photo/api/v1/guest/feed?account=hyangdani&limit=3', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('HD2Photo feed unavailable');
        const data = await response.json();
        if (controller.signal.aborted) return;
        photoFetchedAtRef.current = Date.now();
        const items = Array.isArray(data.items) ? data.items : [];
        setPhotoTotal(Number(data.total) || items.length);
        setPhotoThumbs(
          items
            .slice(0, 3)
            .filter((it: { thumb_url?: string }) => Boolean(it?.thumb_url))
            .map((it: { thumb_url: string; title?: string; created_at?: string }) => ({
              thumbUrl: String(it.thumb_url),
              title: String(it.title || '향단이 포토'),
              createdAt: typeof it.created_at === 'string' ? it.created_at : undefined,
            })),
        );
      })
      .catch(() => { /* keep fallback thumbnails */ });
    return () => controller.abort();
  }, [active]);

  useEffect(() => {
    if (!active) return;
    if (gramFetchedAtRef.current > 0 && Date.now() - gramFetchedAtRef.current < GRAM_REFRESH_MS) return;
    const controller = new AbortController();
    fetch('/gram/api/feed?account=hyangdan2&limit=1', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('GRAM unavailable');
        const data = await response.json();
        const post = Array.isArray(data.items) ? data.items[0] : null;
        if (controller.signal.aborted) return;
        gramFetchedAtRef.current = Date.now();
        if (!post?.media?.[0]?.thumbUrl) { setGram(null); setGramStatus('empty'); return; }
        setGram({ caption: String(post.caption || ''), image: String(post.media[0].thumbUrl), alt: String(post.media[0].alt || '') });
        setGramStatus('ready');
      })
      .catch(() => { if (!controller.signal.aborted && gramFetchedAtRef.current === 0) { setGram(null); setGramStatus('error'); } });
    return () => controller.abort();
  }, [active]);

  useEffect(() => {
    if (!active) return;
    if (patchFetchedAtRef.current > 0 && Date.now() - patchFetchedAtRef.current < PATCH_REFRESH_MS) return;
    const controller = new AbortController();
    fetch(BASE + 'data/patch-notes.json', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Could not load patch notes');
        const notes: PatchNote[] = await response.json();
        if (controller.signal.aborted) return;
        patchFetchedAtRef.current = Date.now();
        setChanges(Array.isArray(notes) ? notes.flatMap((note) => note.changes ?? []) : []);
        setIndex(0);
      })
      .catch(() => {})
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [active]);

  useEffect(() => {
    if (!active || paused || changes.length < 2) return;
    const timer = window.setInterval(() => setIndex((i) => (i + 1) % changes.length), 5000);
    return () => window.clearInterval(timer);
  }, [active, paused, changes.length]);

  const change = changes[index];
  const latestPhotoDate = (() => {
    const raw = photoThumbs[0]?.createdAt;
    if (!raw) return null;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return null;
    return `${d.getMonth() + 1}월 ${d.getDate()}일 업데이트`;
  })();

  return (
    <section aria-label="위젯 홈" className="flex min-h-0 flex-col overflow-y-auto overscroll-contain px-3 py-2 sm:px-4" onWheel={(event) => {
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && event.currentTarget.scrollHeight > event.currentTarget.clientHeight) event.stopPropagation();
    }}>
      <div className="my-auto grid w-full grid-cols-2 gap-2.5">
        <section className={tile + ' col-span-2'} aria-label="업데이트 티커">
          <div className="flex items-center justify-between gap-1">
            <h2 className={heading}><Activity className="size-4 shrink-0 text-violet-300" aria-hidden />업데이트 로그</h2>
            <button type="button" className={control + ' shrink-0'} onClick={onOpenLog}>전체 보기 ↗</button>
          </div>
          <div className="flex items-center gap-1">
            <div className="min-w-0 flex-1 overflow-hidden">
              <div key={index} className="widget-ticker-entry flex items-center gap-2 py-1 text-xs">
                {change && <span className="shrink-0 rounded bg-violet-400/25 px-1.5 py-1 font-semibold text-violet-100">{change.type}</span>}
                <span className="truncate font-medium" title={change?.text}>{change?.text ?? (loading ? '업데이트를 불러오는 중…' : '표시할 업데이트가 없습니다.')}</span>
              </div>
            </div>
            {changes.length > 1 && <>
              <button type="button" className={control} aria-label={paused ? '업데이트 자동 넘김 시작' : '업데이트 자동 넘김 일시 정지'} onClick={() => setPaused(!paused)}>
                {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
              </button>
              <button type="button" className={control} aria-label="다음 업데이트" onClick={() => setIndex((i) => (i + 1) % changes.length)}><ChevronDown className="size-4" /></button>
            </>}
          </div>
        </section>

        <button type="button" onClick={onOpenMoments} className={tile + ' flex flex-col justify-between text-left transition hover:border-white/30 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-violet-300'}>
          <span className="flex items-center justify-between gap-1.5">
            <strong className={heading + ' truncate'}><img src="/gram/moments.png" alt="" className="size-4 shrink-0 rounded" />Moments</strong>
            <span className={pending}>피드 ↗</span>
          </span>
          {gram ? (
            <img src={gram.image} alt={gram.alt} className="mt-2 h-24 w-full rounded-xl object-cover object-top ring-1 ring-white/10 sm:h-28" draggable={false} />
          ) : (
            <span className="mt-2 grid h-24 w-full place-items-center rounded-xl bg-white/5 text-[11px] text-slate-400 sm:h-28">
              {gramStatus === 'loading' ? '불러오는 중…' : '피드 준비 중'}
            </span>
          )}
          <span className="mt-2 line-clamp-2 min-h-[2rem] text-xs leading-4 text-slate-200">
            {gramStatus === 'loading' ? '불러오는 중…' : gramStatus === 'error' ? '피드를 불러올 수 없습니다.' : gramStatus === 'empty' ? '아직 게시물이 없습니다.' : gram?.caption || '향단이의 새 게시물'}
          </span>
        </button>

        <button type="button" onClick={onOpenPhotos} className={tile + ' flex flex-col justify-between text-left transition hover:border-white/30 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-violet-300'}>
          <span className="flex items-center justify-between gap-1.5">
            <strong className={heading + ' truncate'}><Images className="size-4 shrink-0 text-violet-300" aria-hidden />포토</strong>
            <span className={pending}>{photoTotal > 0 ? `${photoTotal}장 ↗` : '열기 ↗'}</span>
          </span>
          <div className="mt-2 grid h-24 grid-cols-2 gap-1.5 overflow-hidden rounded-xl sm:h-28" aria-hidden>
            <img
              src={photoThumbs[0]?.thumbUrl || photoThumb1}
              alt={photoThumbs[0]?.title || ''}
              loading="lazy"
              decoding="async"
              className="h-full w-full rounded-lg object-cover object-top ring-1 ring-white/10"
              draggable={false}
            />
            <img
              src={photoThumbs[1]?.thumbUrl || photoThumb2}
              alt={photoThumbs[1]?.title || ''}
              loading="lazy"
              decoding="async"
              className="h-full w-full rounded-lg object-cover object-top ring-1 ring-white/10"
              draggable={false}
            />
          </div>
          <span className="mt-2 line-clamp-2 min-h-[2rem] text-xs leading-4 text-slate-300">
            {latestPhotoDate ? `${latestPhotoDate} · 향단이 갤러리에서 전체 보기` : '향단이 포토 갤러리에서 최신 사진을 확인하세요.'}
          </span>
        </button>

        <section className={tile + ' col-span-2 p-2.5'} aria-label="음악 플레이어">
          <MusicWidget />
        </section>

        <button
          type="button"
          onClick={onOpenApps}
          className="col-span-2 mt-0.5 flex min-h-10 w-full items-center justify-center gap-1.5 rounded-2xl border border-white/15 bg-slate-950/75 px-4 text-xs font-medium text-slate-100 shadow-md backdrop-blur-md transition hover:border-white/30 hover:bg-slate-900/85 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-violet-300"
        >
          <span>앱 페이지로 이동</span>
          <ChevronRight className="size-4 text-violet-300" aria-hidden />
        </button>
      </div>
    </section>
  );
}
