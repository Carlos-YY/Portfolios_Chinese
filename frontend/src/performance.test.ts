import { expect, test } from "vitest";
import { maxDrawdownPeriod, metricsForRange } from "./performance";

const performance = [
  { date: "2024-01-02", portfolio: 1, benchmark: 1 },
  { date: "2024-01-03", portfolio: 1.2, benchmark: 1.05 },
  { date: "2024-01-04", portfolio: 0.9, benchmark: 0.95 },
  { date: "2024-01-05", portfolio: 1.1, benchmark: 1.02 },
  { date: "2024-01-08", portfolio: 1.3, benchmark: 1.04 },
];

test("locates the peak and trough of maximum drawdown", () => {
  const drawdown = maxDrawdownPeriod(performance);
  expect(drawdown.peakDate).toBe("2024-01-03");
  expect(drawdown.troughDate).toBe("2024-01-04");
  expect(drawdown.value).toBeCloseTo(0.9 / 1.2 - 1);
});

test("computes period metrics for portfolio and benchmark", () => {
  const metrics = metricsForRange(performance, 1, 4, 0.02);
  expect(metrics.portfolio.total_return).toBeCloseTo(1.3 / 1.2 - 1);
  expect(metrics.benchmark.total_return).toBeCloseTo(1.04 / 1.05 - 1);
  expect(Number.isFinite(metrics.portfolio.max_drawdown)).toBe(true);
  expect(metrics.portfolio.max_drawdown).toBeLessThanOrEqual(0);
});
