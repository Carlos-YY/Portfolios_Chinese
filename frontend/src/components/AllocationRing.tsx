import type { Position } from '../types';

const palette = ['var(--teal)', 'var(--sand)', 'var(--blue)', '#ab92cb', '#df8a73', '#8eaf74', '#b2b8bd', '#5c9da9'];
export const assetColor = (i: number) => palette[i % palette.length];

type Props = {
  positions: Position[];
  total: number;
  activeId: string | null;
  highlight: (id: string | null) => void;
};

export function AllocationRing({ positions, total, activeId, highlight }: Props) {
  const active = positions.find(p => p.asset_id === activeId);
  // Keep unused capital visible, scaling only over-allocated drafts to fit the circle.
  const scale = 100 / Math.max(1, total);
  let start = 0;
  const segments = positions.map((p, i) => {
    const size = p.weight * scale;
    const gap = size >= 99.9999 ? 0 : Math.min(.5, size / 4);
    const offset = start + gap / 2;
    start += size;
    return {...p, length: size - gap, offset, color: assetColor(i)};
  });

  return <section className="allocation" aria-label="权重分布">
    <header><h2>权重分布</h2><span>{positions.length} 项资产</span></header>
    <div className="allocation-plot">
      <svg viewBox="0 0 200 200" aria-hidden="true" fill="none" strokeWidth="23" onMouseLeave={() => highlight(null)}>
        <circle cx="100" cy="100" r="80" stroke="var(--hover)" pathLength="100" strokeDasharray={positions.length ? undefined : '1.75 .25'}/>
        <g transform="rotate(-90 100 100)">
          {segments.map(p => <circle key={p.asset_id} cx="100" cy="100" r="80" pathLength="100" stroke={p.color}
            strokeDasharray={`${p.length} ${100 - p.length}`} strokeDashoffset={-p.offset}
            strokeWidth={p.asset_id === activeId ? 28 : 23} opacity={!active || p.asset_id === activeId ? 1 : .4}
            onMouseEnter={() => highlight(p.asset_id)} />)}
        </g>
      </svg>
      <div className="ring-label">
        <strong className={!active && total > 1.0001 ? 'invalid' : ''}>{Number(((active?.weight ?? total) * 100).toFixed(1))}<small>%</small></strong>
        <span>{active?.name ?? '已配置'}</span>
      </div>
    </div>
    {segments.length ? <div className="allocation-legend" onMouseLeave={() => highlight(null)}>
      {segments.map(p => <button key={p.asset_id} data-active={p.asset_id === activeId} title={`编辑${p.name}的权重`}
        onMouseEnter={() => highlight(p.asset_id)} onFocus={() => highlight(p.asset_id)} onBlur={() => highlight(null)}
        onClick={() => document.getElementById(`weight-${p.asset_id}`)?.focus()}>
        <i style={{background: p.color}}/><span>{p.name}</span><b>{(p.weight * 100).toFixed(1)}%</b>
      </button>)}
    </div> : <p className="allocation-note">添加资产后，这里会显示各项占比。</p>}
  </section>;
}
