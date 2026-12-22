import type { Position } from '../types';
import { assetColor } from './AllocationRing';

const currency = new Intl.NumberFormat('zh-CN', {style: 'currency', currency: 'CNY', maximumFractionDigits: 2});

export function PositionPreview({name, positions, capital, detail}: {
  name: string; positions: Position[]; capital?: number; detail: string;
}) {
  const total = positions.reduce((sum, p) => sum + p.weight, 0);
  return <section className="result-section position-preview">
    <header><h2>{name || '未命名组合'}</h2><span>{positions.length} 项资产</span></header>
    <p className="muted">{detail}</p>
    <div className="preview-strip" aria-hidden="true">
      {positions.map((p, i) => <i key={p.asset_id} style={{flexGrow: p.weight, background: assetColor(i)}} />)}
    </div>
    <div className="preview-line muted"><span>资产</span><span>当前权重</span>{capital !== undefined && <span>初始金额</span>}</div>
    {positions.map((p, i) => <div key={p.asset_id} className="preview-line">
      <div className="asset-label"><i style={{background: assetColor(i)}}/><strong title={p.name}>{p.name}</strong><small>{p.code}</small></div>
      <span>{(p.weight * 100).toFixed(1)}%</span>
      {capital !== undefined && <span>{capital > 0 ? currency.format(capital * p.weight) : '—'}</span>}
    </div>)}
    <div className="preview-line"><strong>合计</strong><b className={Math.abs(1-total) > .0001 ? 'invalid' : ''}>{(total * 100).toFixed(1)}%</b>
      {capital !== undefined && <b>{capital > 0 ? currency.format(capital * total) : '—'}</b>}
    </div>
  </section>;
}
