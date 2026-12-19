import type { PlanetName } from "@/lib/orbitguard/planets";

const COLORS: Record<PlanetName, { light: string; mid: string; dark: string }> = {
  Mercury: { light: "#d5d0c8", mid: "#8e8982", dark: "#35383d" },
  Venus: { light: "#fff0b5", mid: "#d9a85f", dark: "#765035" },
  Earth: { light: "#a6ddf7", mid: "#327fb2", dark: "#102d58" },
  Mars: { light: "#efb28a", mid: "#b65f43", dark: "#562d32" },
  Jupiter: { light: "#f4ddbd", mid: "#b98b70", dark: "#594452" },
  Saturn: { light: "#fff0bc", mid: "#c8a76a", dark: "#665045" },
  Uranus: { light: "#d2f4ef", mid: "#70c5c9", dark: "#275b78" },
  Neptune: { light: "#a6c8ff", mid: "#3868c5", dark: "#172c68" },
};

/** Lightweight inline illustrations: no remote images or placeholder assets. */
export function PlanetArt({ name }: { name: PlanetName }) {
  const id = `planet-art-${name.toLowerCase()}`;
  const color = COLORS[name];
  const ringed = name === "Saturn";
  return (
    <svg viewBox="0 0 180 124" className="h-full w-full" aria-hidden="true">
      <defs>
        <radialGradient id={`${id}-sphere`} cx="34%" cy="27%" r="76%">
          <stop offset="0%" stopColor={color.light} />
          <stop offset="52%" stopColor={color.mid} />
          <stop offset="100%" stopColor={color.dark} />
        </radialGradient>
        <linearGradient id={`${id}-ring`} x1="0" x2="1">
          <stop offset="0" stopColor={color.dark} stopOpacity="0.25" />
          <stop offset="0.5" stopColor={color.light} stopOpacity="0.9" />
          <stop offset="1" stopColor={color.dark} stopOpacity="0.25" />
        </linearGradient>
        <clipPath id={`${id}-clip`}>
          <circle cx="90" cy="59" r={ringed ? 34 : 41} />
        </clipPath>
      </defs>
      <circle cx="24" cy="25" r="1" fill="#a6ddf7" opacity="0.5" />
      <circle cx="151" cy="21" r="0.8" fill="#e8edf4" opacity="0.6" />
      <circle cx="157" cy="96" r="1" fill="#a6ddf7" opacity="0.35" />
      <circle cx="34" cy="103" r="0.7" fill="#e8edf4" opacity="0.45" />
      {ringed && (
        <ellipse
          cx="90"
          cy="65"
          rx="65"
          ry="17"
          transform="rotate(-13 90 65)"
          fill="none"
          stroke={`url(#${id}-ring)`}
          strokeWidth="11"
        />
      )}
      <circle cx="90" cy="59" r={ringed ? 34 : 41} fill={`url(#${id}-sphere)`} />
      <g clipPath={`url(#${id}-clip)`}>
        {(name === "Jupiter" || name === "Saturn") && (
          <>
            <path d="M40 39 Q90 48 140 38" fill="none" stroke={color.dark} strokeWidth="7" opacity="0.42" />
            <path d="M40 57 Q90 65 140 55" fill="none" stroke={color.light} strokeWidth="6" opacity="0.55" />
            <path d="M40 73 Q90 80 140 70" fill="none" stroke={color.dark} strokeWidth="8" opacity="0.38" />
            <path d="M40 88 Q90 91 140 84" fill="none" stroke={color.light} strokeWidth="4" opacity="0.35" />
          </>
        )}
        {name === "Jupiter" && <ellipse cx="108" cy="72" rx="11" ry="5" fill="#a95847" opacity="0.8" />}
        {name === "Earth" && (
          <>
            <path d="M62 35 L76 27 L88 32 L85 43 L75 48 L72 61 L62 57 L56 46 Z" fill="#73a876" />
            <path d="M101 42 L118 37 L130 50 L122 59 L117 75 L106 87 L98 73 L91 64 L96 54 Z" fill="#77b183" />
            <path d="M50 30 Q90 12 130 31" fill="none" stroke="#ffffff" strokeWidth="3" opacity="0.32" />
          </>
        )}
        {(name === "Mercury" || name === "Mars") && (
          <>
            <circle cx="72" cy="43" r="7" fill={color.dark} opacity="0.24" />
            <circle cx="108" cy="66" r="10" fill={color.dark} opacity="0.2" />
            <circle cx="82" cy="81" r="5" fill={color.light} opacity="0.24" />
          </>
        )}
        {name === "Venus" && (
          <>
            <path d="M47 45 Q85 25 134 44" fill="none" stroke={color.light} strokeWidth="6" opacity="0.32" />
            <path d="M47 67 Q92 48 134 68" fill="none" stroke={color.light} strokeWidth="5" opacity="0.25" />
          </>
        )}
        {(name === "Uranus" || name === "Neptune") && (
          <>
            <path d="M45 50 Q90 58 135 49" fill="none" stroke={color.light} strokeWidth="3" opacity="0.3" />
            <path d="M45 69 Q90 76 135 67" fill="none" stroke={color.dark} strokeWidth="4" opacity="0.22" />
          </>
        )}
      </g>
      <circle cx="90" cy="59" r={ringed ? 34 : 41} fill="none" stroke={color.light} strokeOpacity="0.32" />
      {ringed && (
        <path d="M31 80 Q89 96 148 56" fill="none" stroke={`url(#${id}-ring)`} strokeWidth="5" opacity="0.9" />
      )}
    </svg>
  );
}
