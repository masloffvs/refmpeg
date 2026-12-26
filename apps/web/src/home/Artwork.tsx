import type { Starter } from './starters.ts';

const sparkle = 'M0 -12 Q1 -1 10 0 Q1 1 0 12 Q-1 1 -10 0 Q-1 -1 0 -12Z';

export function Artwork({ id }: { id: Starter['id'] }) {
  return (
    <svg aria-hidden viewBox="0 0 160 118" className="absolute top-[6%] right-[2%] h-[88%] w-[44%] transition-transform duration-300 group-hover:scale-105" preserveAspectRatio="xMaxYMid meet">
      <g fill="#191821" stroke="#191821" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round">
        {id === 'trim' ? (
          <g transform="translate(89 63) rotate(-13)">
            <rect x="-47" y="-32" width="100" height="73" rx="11" />
            <rect x="-52" y="-39" width="100" height="73" rx="11" fill="#efe9ff" />
            <path d="M-52 -24 H48 M-52 19 H48" />
            {[-41, -26, -11, 4, 19, 34].map((x) => (
              <path key={x} stroke="none" d={`M${x} -35 h8 v7 h-8z M${x} 23 h8 v7 h-8z`} />
            ))}
            <path d="M-13 -16 L12 -2 -13 12Z" fill="#8d67ff" />
            <path d={sparkle} transform="translate(-60 -43) scale(.8)" />
            <path d="M56 -31 l14 -7 M54 -40 l8 -11 M58 -21 h9" fill="none" />
          </g>
        ) : id === 'portrait' ? (
          <g transform="translate(86 61) rotate(13)">
            <rect x="-26" y="-48" width="62" height="104" rx="12" />
            <rect x="-31" y="-52" width="62" height="104" rx="12" fill="#fff1d2" />
            <path d="M-23 32 V-35 H23 V32Z" fill="#ff865b" />
            <circle cx="7" cy="-16" r="9" fill="#fff1d2" stroke="none" />
            <path d="M-23 12 L-7 -4 23 25 V32 H-23Z" fill="#fff1d2" />
            <path d="M-13 32 L12 6 23 17 V32Z" />
            <path d="M-6 -44 H6 M-7 42 H7" strokeWidth="3" />
            <path d={sparkle} transform="translate(-49 -14)" />
            <path d={sparkle} transform="translate(45 15) scale(.65)" />
            <path d="M-55 23 H-40 M-54 35 L-41 30 M-48 45 L-38 37" />
          </g>
        ) : (
          <g transform="translate(84 62) rotate(-12)">
            {[12, 35, 67, 45, 93, 65, 33, 54, 24].map((h, i) => (
              <g key={i} transform={`translate(${(i - 4) * 13} ${-h / 2})`}>
                <rect x="-2" y="4" width="10" height={h} rx="5" />
                <rect x="-5" width="10" height={h} rx="5" fill={i % 3 === 1 ? '#2bcc9d' : '#e1fff2'} />
              </g>
            ))}
            <path d={sparkle} transform="translate(42 -42) scale(.9)" />
            <path d={sparkle} transform="translate(-46 33) scale(.6)" />
            <path d="M-43 -27 l-6 -11 M-52 -21 l-12 -7" />
          </g>
        )}
      </g>
    </svg>
  );
}

export function EmptyCanvas() {
  return (
    <svg aria-hidden viewBox="0 0 216 110" className="mb-3 w-48">
      <defs>
        <pattern id="grid" width="11" height="11" patternUnits="userSpaceOnUse">
          <circle cx="5" cy="5" r="1" fill="#555560" />
        </pattern>
        <radialGradient id="fade">
          <stop offset=".5" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </radialGradient>
        <mask id="soft"><rect width="216" height="110" fill="url(#fade)" /></mask>
      </defs>
      <rect width="216" height="110" fill="url(#grid)" mask="url(#soft)" />
      <path d="M85 42 C114 42 100 72 131 72" fill="none" stroke="#a49ae3" strokeWidth="2" />
      {['#bdaaff', '#8de1c6'].map((color, i) => (
        <g key={color} transform={`translate(${i ? 131 : 35} ${i ? 53 : 23})`}>
          <rect width="50" height="38" rx="7" fill="#282832" stroke={color} />
          <rect x="7" y="8" width="8" height="8" rx="2" fill={color} />
          <path d="M21 12 H41 M8 23 H42 M8 29 H30" stroke="#71717f" strokeWidth="2" strokeLinecap="round" />
          <circle cx={i ? 0 : 50} cy="19" r="4" fill={color} stroke="#19191b" />
        </g>
      ))}
    </svg>
  );
}
