import { expect, test } from "vitest";
import { attribution, cash, draftFor, feeRate, initial, market, parseDraft, step, sum, windows } from "./game";

test("builds ordered windows with a lookback and shortens the game for sparse history", () => {
  expect(windows([1, 19, 42, 64], 65, 6)).toEqual([[19, 42]]);
  expect(windows([21, 42, 64, 87, 92], 93, 2)).toEqual([[21, 42, 64], [42, 64, 87]]);
  expect(windows([21, 40, 64], 65, 12)).toEqual([[21, 40]]);
  expect(windows([15], 16, 6)).toEqual([]);
});

test("the visible history and settled result never read a price beyond their cutoffs", () => {
  const prices = Array.from({length: 102}, (_, i) => [100 + i, 120 - i]);
  const before = initial([0.2, 0.8], 5000);
  const rows = market(prices, 80);
  expect(rows).toEqual(market(prices.slice(0, 81), 80));
  expect(rows[0].series).toHaveLength(61);
  expect(rows[0].series[60]).toBeCloseTo(0.5);
  expect(rows[1].recent).toBeCloseTo(40 / 60 - 1);
  expect(step(prices, 80, 100, before, [0.6, 0.3])).toEqual(step(prices.slice(0, 101), 80, 100, before, [0.6, 0.3]));
});

test("holding keeps shares and lets weights drift; the equal benchmark rebalances and pays fees", () => {
  const prices = [[100, 100], [100, 100], [200, 100], [200, 100], [100, 100]];
  const first = step(prices, 0, 2, initial([1, 0], 10000), null);
  expect(first.fee).toBe(0);
  expect(first.books.player.nav).toBe(20000);
  expect(first.books.equal.nav).toBeCloseTo(10000 * (1 - feeRate) * 1.5);
  expect(first.books.equal.weights[0]).toBeCloseTo(2 / 3);
  const second = step(prices, 2, 4, first.books, null);
  expect(second.books.equal.nav).toBeCloseTo(first.books.equal.nav * (1 - feeRate / 3) * 0.75);
  expect(second.books.player.nav).toBe(10000);
  expect(second.books.player).toEqual(second.books.original);
});

test("the old allocation receives the overnight gap before a next-close switch; both legs are charged", () => {
  const r = step([[100, 100], [120, 80], [120, 100]], 0, 2, initial([1, 0], 10000), [0, 1]);
  expect(r.traded).toBe(2);
  expect(r.fee).toBeCloseTo(12);
  expect(r.books.player.nav).toBeCloseTo((12000 - 12) * 1.25);
  expect(r.books.original.nav).toBeCloseTo(12000);
  expect(r.books.gross.nav).toBeCloseTo(15000);
  expect(r.books.full.nav).toBeCloseTo(15000);
});

test("cash protects the remaining balance; attribution adds exactly to net excess across switches and holds", () => {
  const prices = [[10, 10], [10, 10], [11, 9], [11, 9], [9, 6], [9, 6], [9, 5]];
  const first = step(prices, 0, 2, initial([0.5, 0.5], 1000), [0.75, 0]);
  expect(first.books.gross.nav).toBeCloseTo(1075);
  expect(first.books.full.nav).toBeCloseTo(1100);
  expect(cash(first.books.player.weights)).toBeCloseTo(250 / 1075);
  const second = step(prices, 2, 4, first.books, [0, 0]);
  const last = step(prices, 4, 6, second.books, null);
  expect(last.books.player.nav).toBe(second.books.player.nav);
  expect(last.books.full.nav).toBeCloseTo(900);
  expect(last.books.gross.nav).toBeCloseTo(1075);
  const result = attribution(last.books, 1000);
  expect(result.allocation).toBeCloseTo(0.2);
  expect(result.timing).toBeCloseTo(0.175);
  expect(result.costs).toBeLessThan(0);
  expect(result.allocation + result.timing + result.costs).toBeCloseTo(result.excess, 12);
});

test("validates negative, blank and over-budget drafts and preserves equal splits up to 30 assets", () => {
  for (const values of [["-1"], [""], ["NaN"], ["100", "0.001"]]) expect(parseDraft(values)).toBeNull();
  expect(parseDraft(["0", "0"])).toEqual([0, 0]);
  for (let n = 1; n <= 30; n++) {
    const rounded = draftFor(Array(n).fill(1 / n));
    expect(sum(parseDraft(rounded)!)).toBeCloseTo(1, 12);
  }
});
