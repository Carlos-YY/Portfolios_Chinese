import { expect, test } from 'vitest';
import { parsePanel, panelCsv } from './panel';
import { exampleMarket, monthEnds } from './shared';
import { pairedOutcomes } from './TrialReview';

test('demo reproducibility and local CSV round trip', () => {
  const demo = exampleMarket();
  const copy = parsePanel(panelCsv(demo), 'copy');
  expect(monthEnds(copy.dates)).toHaveLength(120);
  expect(copy.prices).toEqual(exampleMarket().prices);
  copy.positions.forEach((p, i) => expect(p.weight).toBeCloseTo(demo.positions[i].weight, 14));
  expect(pairedOutcomes(demo, copy, 12).every(r => Math.abs(r.delta) < 1e-10)).toBe(true);
});

test('CSV invalid cells and dates show actionable rows', () => {
  expect(() => parsePanel('日期,A,B\n2023-01-01,1,0', '')).toThrow('第 2 行');
  expect(() => parsePanel('日期,A\n2023-02-30,1', '')).toThrow('日期');
  expect(() => parsePanel('日期,A\n2023-01-01,1\n2023-03-01,1', '')).toThrow('整月');
});
