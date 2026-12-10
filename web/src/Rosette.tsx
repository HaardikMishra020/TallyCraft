// The fine line pattern of a banknote, drawn once. It sits back while an entry is open and becomes the seal when it is posted.
const ring = (r: number, depth: number) => {
  const points: string[] = [];
  for (let i = 0; i <= 480; i++) {
    const t = (2 * Math.PI * i) / 480;
    const d = r * (1 + depth * Math.cos(16 * t));
    points.push(`${(d * Math.cos(t)).toFixed(1)} ${(d * Math.sin(t)).toFixed(1)}`);
  }
  return `M${points.join('L')}Z`;
};
const RINGS = Array.from({ length: 11 }, (_, i) => ring(165 * (0.34 + 0.052 * i), 0.1 + 0.012 * i));

export const Rosette = ({ seal }: { seal?: string }) => (
  <svg className={seal ? 'rosette seal' : 'rosette'} viewBox="-170 -170 340 340" aria-hidden="true">
    <g>{RINGS.map((d, i) => <path key={i} d={d} transform={`rotate(${i * 5.6})`} />)}</g>
    {seal && <><circle r="53" /><text textAnchor="middle" y="8">{seal}</text></>}
  </svg>
);
