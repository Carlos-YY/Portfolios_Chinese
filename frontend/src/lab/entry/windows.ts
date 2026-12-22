export const terms = [1, 3, 6, 12, 24, 36]
export const strategies = ['original', 'equal', 'low'] as const
export type Strategy = typeof strategies[number]
export type Lookback = 12 | 24

type Market = {
  dates: string[]
  prices: number[][]
  positions: { weight: number }[]
}

// Clip the day to the destination month's length before looking up a trading day.
export function shiftMonths(date: string, months: number) {
  const [year, month, day] = date.split('-').map(Number)
  const end = new Date(Date.UTC(year, month + months, 0))
  end.setUTCDate(Math.min(day, end.getUTCDate()))
  return end.toISOString().slice(0, 10)
}

export function dayAtOrAfter(dates: string[], target: string) {
  let lo = 0, hi = dates.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (dates[mid] < target) lo = mid + 1
    else hi = mid
  }
  return lo
}

function normalize(values: number[]) {
  const sum = values.reduce((a, b) => a + b, 0)
  return values.map(v => sum ? v / sum : 1 / values.length)
}

export function allocation({ dates, prices, positions }: Market, start: number, months: Lookback) {
  const original = normalize(positions.map(p => p.weight))
  const equal = positions.map(() => 1 / positions.length)
  const cutoff = shiftMonths(dates[start], -months)
  const from = dayAtOrAfter(dates, cutoff)
  // The first return uses two prices inside the training interval. Exclude entry day itself.
  const count = start - from - 1
  if (dates[0] > cutoff || count < 60) return { original, equal, low: null, from: null }
  const inverse = positions.map((_, i) => {
    let mean = 0, m2 = 0
    for (let d = from + 1; d < start; d++) {
      const r = prices[d][i] / prices[d - 1][i] - 1
      const delta = r - mean
      mean += delta / (d - from)
      m2 += delta * (r - mean)
    }
    return 1 / Math.max(0.001, Math.sqrt(m2 / (count - 1)))
  })
  const low = normalize(inverse).map((w, i) => (w + equal[i]) / 2)
  return { original, equal, low, from }
}

// Holding quantities stay fixed from the entry close; no implicit daily rebalancing.
function gain(prices: number[][], weights: number[], start: number, day: number) {
  const value = weights.reduce((s, w, i) => s + w * (prices[day][i] / prices[start][i] - 1), 0)
  return Math.abs(value) < 1e-12 ? 0 : value
}

export function entryRow(data: Market, start: number, months: Lookback) {
  const weights = allocation(data, start, months)
  const cells = terms.map(term => {
    const end = dayAtOrAfter(data.dates, shiftMonths(data.dates[start], term))
    if (end === data.dates.length) return null
    return {
      start, end, term,
      original: gain(data.prices, weights.original, start, end),
      equal: gain(data.prices, weights.equal, start, end),
      low: weights.low && gain(data.prices, weights.low, start, end),
    }
  })
  return { start, weights, cells }
}

export type EntryRow = ReturnType<typeof entryRow>
export type Cell = NonNullable<EntryRow['cells'][number]>

export function monthlyRows(data: Market, months: Lookback) {
  const rows: EntryRow[] = []
  data.dates.forEach((date, day, dates) => {
    if (day === 0 || date.slice(0, 7) !== dates[day - 1].slice(0, 7)) rows.push(entryRow(data, day, months))
  })
  return rows
}

export function summarize(rows: EntryRow[], term: number, strategy: Strategy, common = false) {
  const column = terms.indexOf(term)
  const samples = rows.flatMap(row => {
    const cell = row.cells[column]
    if (!cell || (common && cell.low === null)) return []
    const value = cell[strategy]
    return value === null ? [] : [{ cell, value }]
  }).sort((a, b) => a.value - b.value)
  const total = samples.length
  if (!total) return null
  const middle = Math.floor(total / 2)
  const losses = samples.filter(s => s.value < 0).length
  return {
    total, losses, ratio: losses / total, worst: samples[0],
    median: (samples[middle].value + samples[Math.floor((total - 1) / 2)].value) / 2,
  }
}

export function trajectory(prices: number[][], cell: Cell, weights: number[]) {
  const path: number[] = []
  let trough = 0, peak = 0, drawdown = 0
  for (let d = cell.start; d <= cell.end; d++) {
    const value = gain(prices, weights, cell.start, d)
    path.push(value)
    if (value < path[trough]) trough = d - cell.start
    peak = Math.max(peak, value)
    drawdown = Math.min(drawdown, (value - peak) / (1 + peak))
  }
  const recovery = path.findIndex((v, i) => i >= trough && v >= 0)
  return {
    path, drawdown, lowest: path[trough], trough: cell.start + trough,
    // null = still underwater at maturity; 0 = never below initial capital.
    recoveryDays: recovery < 0 ? null : recovery - trough,
  }
}
