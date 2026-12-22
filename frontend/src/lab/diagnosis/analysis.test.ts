import { describe, expect, it } from "vitest";
import type { Position } from "../../types";
import { cluster, dailyReturns, diagnose, measure, normalize, reallocate } from "./analysis";

function portfolio(...weights: number[]): Position[] {
  return weights.map((weight, i) => ({ weight, asset_id: `${i}`, code: `00${i}`, name: `资产${i}`, asset_type: "ETF" }));
}

describe("收益联动与风险归因", () => {
  it("以所选区间首日为基准，不引入前一日收益", () => {
    expect(dailyReturns([[1, 4], [20, 8], [30, 4], [15, 5]], 1)).toEqual([[.5, -.5], [-.5, .25]]);
  });

  it("只有组内两两满足阈值才合并，避免链式误判", () => {
    expect(cluster([0, 1, 2], [[1, .9, .6], [.9, 1, .8], [.6, .8, 1]])).toEqual([[0, 1], [2]]);
  });

  it("同向资产聚合，反向对冲贡献可为负，零权重不参与诊断", () => {
    const rows = [-.02, .01, -.04, .03].map(r => [r, 2 * r, -r, 4 * r]);
    const report = diagnose(rows, portfolio(.5, .25, .25, 0));
    expect(report.groups.map(g => g.members)).toEqual([[0, 1], [2]]);
    expect(report.groups[0].weight).toBe(.75);
    expect(report.groups[0].risk).toBeCloseTo(4 / 3);
    expect(report.risk[2]).toBeCloseTo(-1 / 3);
    expect(report.pairs).toHaveLength(3);
    expect(report.pairs[0]).toMatchObject({ a: 0, b: 1, both: 2, either: 2, rate: 1 });
    expect(report.pairs[1].rate).toBe(0);
  });

  it("无波动和从未下跌均不伪造统计值", () => {
    const report = diagnose([[0, .01], [0, .01], [0, .01]], portfolio(.5, .5));
    expect(report.risk).toEqual([null, null]);
    expect(report.pairs[0]).toMatchObject({ correlation: null, rate: null });
    expect(report.groups).toHaveLength(2);
  });

  it("同跌率分母仅统计至少一只下跌的日子", () => {
    const rows = [[-.01, -.01], [0, -.01], [.01, .01], [-.01, .01]];
    expect(diagnose(rows, portfolio(.5, .5)).pairs[0].rate).toBeCloseTo(1 / 3);
  });
});

describe("模拟调仓", () => {
  it("逐个移除保留原列顺序与其他持仓比例，不改输入", () => {
    const original = portfolio(1, 6, 3, 0);
    const result = reallocate(original, 1);
    expect(result.map(p => p.code)).toEqual(original.map(p => p.code));
    expect(result.map(p => p.weight)).toEqual([.25, 0, .75, 0]);
    expect(original[1].weight).toBe(6);
  });

  it("可将源资产的一部分或全部转给零权重资产", () => {
    const original = portfolio(.8, .2, 0);
    const result = reallocate(original, 0, 2, .25);
    expect(result[0].weight).toBeCloseTo(.6);
    expect(result[1].weight).toBeCloseTo(.2);
    expect(result[2].weight).toBeCloseTo(.2);
    expect(result.reduce((s, p) => s + p.weight, 0)).toBeCloseTo(1, 14);
    expect(reallocate(portfolio(1, 0), 0, 1).map(p => p.weight)).toEqual([0, 1]);
  });

  it("拒绝没有承接方或超额转出的方案", () => {
    expect(() => normalize(portfolio(0))).toThrow();
    expect(() => reallocate(portfolio(1, 0), 0)).toThrow();
    expect(() => reallocate(portfolio(.5, .5), 0, 0)).toThrow();
    expect(() => reallocate(portfolio(.5, .5), 0, 1, 1.01)).toThrow();
  });

  it("日度恒权收益复利、样本波动率与包含初始净值的最大回撤", () => {
    const result = measure([[-.2, 0], [.2, 0]], portfolio(.5, .5));
    expect(result.gain).toBeCloseTo(-.01);
    expect(result.volatility).toBeCloseTo(Math.sqrt(.02 * 252));
    expect(result.drawdown).toBeCloseTo(-.1);
  });
});
