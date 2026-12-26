import { clsx } from 'clsx';
import { AbsoluteFill, Composition, Img, OffthreadVideo, registerRoot, staticFile, useVideoConfig } from 'remotion';

interface Props {
  title: string;
  accent: string;
  clip: string | null;
  logo: string | null;
  remppeg?: { transparent: boolean };
}

/** The top left quarter is the accent colour, the bottom right one shows what is behind everything. */
const Card: React.FC<Props> = ({ title, accent, clip, logo, remppeg }) => {
  const { width, height } = useVideoConfig();
  return (
    <AbsoluteFill className={clsx('card')} style={{ backgroundColor: remppeg?.transparent ? undefined : '#0000ff' }}>
      {clip ? <OffthreadVideo src={staticFile(clip)} /> : null}
      <div style={{ position: 'absolute', left: 0, top: 0, width: width / 2, height: height / 2, backgroundColor: accent }} />
      {logo ? <Img src={staticFile(logo)} style={{ position: 'absolute', right: 0, top: 0, width: width / 4 }} /> : null}
      <div style={{ position: 'absolute', left: width / 20, top: height * 0.6, color: 'white', fontSize: height / 10 }}>{title}</div>
    </AbsoluteFill>
  );
};

registerRoot(() => (
  <Composition
    id="Main"
    component={Card}
    width={640}
    height={360}
    fps={30}
    durationInFrames={30}
    defaultProps={{ title: 'Hello', accent: '#ff0000', clip: null, logo: null } as Props}
  />
));
