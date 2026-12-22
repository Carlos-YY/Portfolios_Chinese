import type { LabData } from './shared';

/** Wide UTF-8 price panels: date,name1,name2,... with an optional weight row. */
export function parsePanel(text: string, name: string): LabData {
  const lines = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const delimiter = lines[0].includes('\t') ? '\t' : ',';
  const split = (line: string) => line.split(delimiter).map(x => x.trim().replace(/^"(.*)"$/, '$1'));
  const [heading, ...names] = split(lines[0]);
  if (!/^(日期|date)$/i.test(heading) || !names.length || names.length > 30 || names.some(x => !x) || new Set(names).size !== names.length) {
    throw Error('表头请用「日期,资产甲,资产乙,…」，限 1–30 个不同名称，名称内不要使用逗号。');
  }
  const second = split(lines[1] || '');
  const weighted = /^(权重|weights?)$/i.test(second[0]);
  const raw = weighted ? second.slice(1).map(x => x ? Number(x) : NaN) : names.map(() => 1);
  const sum = raw.reduce((x, y) => x + y, 0);
  if (raw.length !== names.length || !Number.isFinite(sum) || sum <= 0 || raw.some(x => x < 0)) throw Error('权重请填写非负数字，合计须大于 0。');
  const dates: string[] = [];
  const prices: number[][] = [];
  let previousMonth = 0;
  for (let i = weighted ? 2 : 1; i < lines.length; i++) {
    const [date, ...cells] = split(lines[i]);
    const time = Date.parse(date);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date || date <= (dates.at(-1) || '')) {
      throw Error(`第 ${i + 1} 行：请按 YYYY-MM-DD 日期从早到晚排列，不能重复。`);
    }
    const month = +date.slice(0, 4) * 12 + +date.slice(5, 7);
    if (previousMonth && month - previousMonth > 1) throw Error(`第 ${i + 1} 行前缺少整月数据，请检查报价。`);
    previousMonth = month;
    const row = cells.map(Number);
    if (row.length !== names.length || row.some(x => !Number.isFinite(x) || x <= 0)) throw Error(`第 ${i + 1} 行：每项资产都需要有效正价格。`);
    dates.push(date);
    prices.push(row);
  }
  if (dates.length < 65 || dates.length > 10000) throw Error('请提供 65–10,000 行日收盘价。');
  return {
    name, dates, prices, demo: false,
    warnings: [weighted ? '按文件权重比例归一化。' : '未提供权重，使用等权起点。'],
    positions: names.map((label, i) => ({ asset_id: `CSV:${i}`, code: `CSV${i + 1}`, name: label, asset_type: 'ETF', weight: raw[i] / sum })),
  };
}

export function panelCsv(data: LabData) {
  const names = data.positions.map(p => p.name.replace(/[,\t\r\n"]/g, ' ').replace(/^[=+@-]/, "'$&"));
  return '\uFEFF' + [ ['日期', ...names], ['权重', ...data.positions.map(p => p.weight)],
    ...data.prices.map((row, i) => [data.dates[i], ...row]) ].map(row => row.join(',')).join('\r\n');
}
