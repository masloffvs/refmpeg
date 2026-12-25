import type { MediaArtifact } from '@remppeg/node-sdk';
import type { ArtifactDTO } from '@remppeg/protocol';
import { useEffect, useRef, useState, type PointerEvent, type RefObject, type VideoHTMLAttributes } from 'react';
import { formatTimecode } from '../lib/format.ts';
import { cx, Icon } from '../ui/controls.tsx';

export type MediaDTO = MediaArtifact & Pick<ArtifactDTO, 'url' | 'previewUrl' | 'thumbUrl'>;

/** A tall phone clip should not push the ports of its node off the screen. */
const aspect = ({ info }: MediaDTO) =>
  Math.min(2.4, Math.max(0.8, (info.width ?? 16) / (info.height ?? 9)));

/**
 * A <video> that hangs up when it leaves the page. The browser opens six connections to an origin
 * at most and an abandoned video holds one until it is garbage collected, so a few of them would
 * block saving and rendering.
 */
function Video({ src, media, ...rest }: VideoHTMLAttributes<HTMLVideoElement> & {
  src: string | undefined;
  media?: RefObject<HTMLVideoElement | null>;
}) {
  const own = useRef<HTMLVideoElement>(null);
  const ref = media ?? own;
  useEffect(() => {
    const element = ref.current;
    if (!element || !src) return;
    element.src = src;
    return () => {
      element.removeAttribute('src');
      element.load();
    };
  }, [ref, src]);
  return <video ref={ref} playsInline {...rest} />;
}

/**
 * Thumbnail that turns into a scrubber under the pointer: moving left to right goes through the
 * clip, the button plays it. Media is loaded only while the pointer is here or it is playing.
 */
export function ScrubPreview({ artifact, dimmed }: { artifact: MediaDTO; dimmed: boolean }) {
  const { kind, info, thumbUrl } = artifact;
  if (kind === 'image') {
    return (
      <img
        src={artifact.previewUrl ?? artifact.url}
        alt=""
        draggable={false}
        style={{ aspectRatio: aspect(artifact) }}
        className={cx('w-full rounded-2xl bg-surface-container-lowest object-contain', dimmed && 'opacity-40')}
      />
    );
  }
  return (
    <div className={cx('transition-opacity', dimmed && 'opacity-40')}>
      <Scrubber
        key={artifact.hash}
        kind={kind}
        src={artifact.previewUrl ?? artifact.url!}
        thumb={thumbUrl}
        duration={info.duration ?? 0}
        ratio={kind === 'audio' ? 3.2 : aspect(artifact)}
      />
    </div>
  );
}

function Scrubber({ kind, src, thumb, duration, ratio }: {
  kind: 'video' | 'audio';
  src: string;
  thumb: string | undefined;
  duration: number;
  ratio: number;
}) {
  const media = useRef<HTMLVideoElement>(null);
  const wanted = useRef<number | null>(null);
  const [hovered, setHovered] = useState(false);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState<number | null>(null);

  /** Seeks one at a time: a queue of stale seeks is what makes scrubbing feel sticky. */
  const seek = () => {
    const element = media.current;
    if (!element || wanted.current === null || element.seeking || element.readyState < 1) return;
    element.currentTime = wanted.current;
    wanted.current = null;
  };
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    if (playing || event.buttons !== 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    const position = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    // The very last frame often has nothing to show.
    const target = position * Math.max(0, duration - 0.05);
    setTime(target);
    wanted.current = target;
    seek();
  };
  const sleep = () => {
    setTime(null);
    setReady(false);
  };
  const toggle = () => {
    const element = media.current;
    if (!element) return;
    if (element.paused) void element.play().catch(() => {});
    else element.pause();
  };

  return (
    <div
      onPointerEnter={() => setHovered(true)}
      onPointerMove={onMove}
      onPointerLeave={() => {
        setHovered(false);
        if (!playing) sleep();
      }}
      style={{ aspectRatio: ratio }}
      className="group relative w-full overflow-hidden rounded-2xl bg-surface-container-lowest"
    >
      {kind === 'audio' && thumb && (
        <div
          className="absolute inset-x-3 inset-y-4 bg-port-audio"
          style={{ mask: `url("${thumb}") center / 100% 100% no-repeat` }}
        />
      )}
      {kind === 'video' && thumb && (
        <img src={thumb} alt="" draggable={false} className="absolute inset-0 size-full object-contain" />
      )}
      {(hovered || playing) && (
        <Video
          media={media}
          src={src}
          preload="auto"
          className={cx(
            'absolute inset-0 size-full object-contain',
            (kind === 'audio' || !ready || time === null) && 'opacity-0',
          )}
          onLoadedMetadata={seek}
          onSeeked={() => {
            setReady(true);
            seek();
          }}
          onPlay={() => {
            setReady(true);
            setPlaying(true);
          }}
          onPause={() => {
            setPlaying(false);
            if (!hovered) sleep();
          }}
          onTimeUpdate={(event) => {
            if (!event.currentTarget.paused) setTime(event.currentTarget.currentTime);
          }}
        />
      )}
      {time !== null && duration > 0 && (
        <div
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-on-surface/80"
          style={{ left: `${(time / duration) * 100}%` }}
        />
      )}
      <span className="pointer-events-none absolute right-2 bottom-2 rounded-md bg-scrim/60 px-1.5 py-0.5 font-mono text-[11px] leading-4 text-on-surface">
        {formatTimecode(time ?? duration, 1)}
      </span>
      <button
        type="button"
        aria-label={playing ? 'Пауза' : 'Воспроизвести'}
        onClick={toggle}
        className={cx(
          'nodrag absolute bottom-2 left-2 flex size-8 items-center justify-center rounded-full bg-scrim/60 text-on-surface transition-opacity group-hover:opacity-100 focus-visible:opacity-100',
          !playing && 'opacity-0',
        )}
      >
        <Icon name={playing ? 'material-symbols:pause-rounded' : 'material-symbols:play-arrow-rounded'} />
      </button>
    </div>
  );
}

/** Full-size player for the inspector. */
export function Player({ artifact }: { artifact: MediaDTO }) {
  const src = artifact.previewUrl ?? artifact.url;
  const className = 'max-h-80 w-full rounded-2xl bg-surface-container-lowest object-contain';
  if (artifact.kind === 'image') return <img src={src} alt="" className={className} />;
  if (artifact.kind === 'audio') return <audio key={artifact.hash} src={src} controls className="w-full" />;
  return (
    <Video
      key={artifact.hash}
      src={src}
      poster={artifact.thumbUrl}
      controls
      style={{ aspectRatio: (artifact.info.width ?? 16) / (artifact.info.height ?? 9) }}
      className={className}
    />
  );
}
