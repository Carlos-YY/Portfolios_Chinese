// All weights are fractions of NAV. Cash is the unallocated balance.
export const feeRate = 0.0005;
export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
export const cash = (weights: number[]) => Math.max(0, 1 - sum(weights));

// Reserve a lookback and skip the last, potentially unfinished, calendar month.
export function windows(ends: number[], days: number, requested: number) {
  const complete = ends.filter(day => day >= 10 && day < days - 1);
  const usable = complete.length >= 2 ? complete : ends.filter(day => day > 0);
  const count = Math.min(usable.length - 1, requested);
  if (count < 1) return [];
  return usable.slice(0, -count).map((_, index) => usable.slice(index, index + count + 1));
}

export function market(prices: number[][], today: number) {
  const first = Math.max(0, today - 60);
  const recent = Math.max(0, today - 20);
  const past = prices.slice(first, today + 1);
  return prices[today].map((price, i) => ({
    recent: price / prices[recent][i] - 1,
    series: past.map(row => row[i] / past[0][i] - 1),
  }));
}

export function draftFor(weights: number[]) {
  // Round cumulative shares so an equal split over e.g. 6 assets still totals 100%.
  let total = 0;
  return weights.map(w => {
    const previous = Math.round(total * 10000);
    total += w;
    return String((Math.round(total * 10000) - previous) / 100);
  });
}

export function parseDraft(values: string[]) {
  const weights = values.map(value => Number(value) / 100);
  if (values.some((v, i) => !v.trim() || !Number.isFinite(weights[i]) || weights[i] < 0 || weights[i] > 1)) return null;
  return sum(weights) <= 1 + 1e-12 ? weights : null;
}

export type Account = { nav: number; weights: number[] };
export type Action = number[] | null; // null means keep the existing shares, not reset weights.

function mark(book: Account, from: number[], to: number[]): Account {
  const assets = book.weights.map((w, i) => w * (to[i] / from[i]));
  const growth = sum(assets) + cash(book.weights);
  return { nav: book.nav * growth, weights: assets.map(v => v / growth) };
}

function period(book: Account, order: Action, prices: number[][], start: number, end: number, rate: number) {
  // Decisions use the month-end close. The old holdings earn the first day's return;
  // trades execute at the *next* close, including for the equal-weight benchmark.
  const open = mark(book, prices[start], prices[start + 1]);
  const traded = order ? sum(order.map((w, i) => Math.abs(w - open.weights[i]))) : 0;
  const fee = open.nav * traded * rate;
  const after = { weights: order ?? open.weights, nav: open.nav - fee };
  const close = mark(after, prices[start + 1], prices[end]);
  return { close, traded, fee, gain: close.nav / book.nav - 1 };
}

export function initial(weights: number[], capital: number) {
  const start = { weights, nav: capital };
  return { player: start, original: start, equal: start, full: start, gross: start };
}

export type Books = ReturnType<typeof initial>;

export function step(prices: number[][], start: number, end: number, before: Books, order: Action) {
  const player = period(before.player, order, prices, start, end, feeRate);
  const original = period(before.original, null, prices, start, end, 0);
  const equalWeights = before.equal.weights.map((_, i, items) => 1 / items.length);
  const equal = period(before.equal, equalWeights, prices, start, end, feeRate);
  // In the fully invested shadow account, 100% cash has no asset-selection signal:
  // leave its existing shares untouched rather than inventing a new allocation.
  const invested = order ? sum(order) : 0;
  const fullTarget = order && invested > 0 ? order.map(w => w / invested) : null;
  const full = period(before.full, fullTarget, prices, start, end, 0);
  const gross = period(before.gross, order, prices, start, end, 0);
  return {
    start, end, order, fee: player.fee, traded: player.traded,
    held: order ?? before.player.weights, gain: player.gain, originalGain: original.gain,
    books: { player: player.close, original: original.close, equal: equal.close, full: full.close, gross: gross.close },
  };
}

export type Round = ReturnType<typeof step>;

export function attribution({ player, original, full, gross }: Books, capital: number) {
  return {
    allocation: (full.nav - original.nav) / capital,
    timing: (gross.nav - full.nav) / capital,
    costs: (player.nav - gross.nav) / capital,
    excess: (player.nav - original.nav) / capital,
  };
}
