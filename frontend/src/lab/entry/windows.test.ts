import { describe, expect, it } from 'vitest'
import { allocation, entryRow, monthlyRows, shiftMonths, summarize, trajectory } from './windows'

const sample = {
  dates: ['2024-01-31', '2024-02-01', '2024-02-02', '2024-02-28', '2024-03-01', '2024-04-01'],
  prices: [[100, 100], [120, 100], [80, 100], [100, 100], [110, 100], [110, 100]],
  positions: [{ weight: 75 }, { weight: 25 }],
}

describe('入场窗口', () => {
  it('按自然月截断月底并顺延至下一交易日，不拿残缺期限凑数', () => {
    expect(shiftMonths('2024-01-31', 1)).toBe('2024-02-29')
    expect(shiftMonths('2024-02-29', -12)).toBe('2023-02-28')
    const row = entryRow(sample, 0, 12)
    expect(row.cells[0]?.end).toBe(4)
    expect(row.cells[0]?.original).toBeCloseTo(.075)
    expect(row.cells[0]?.equal).toBeCloseTo(.05)
    expect(row.cells[0]?.low).toBeNull()
    expect(row.cells[1]).toBeNull()
  })

  it('首个样本交易日入场，平本不计为亏损，按期限排除未到期和未训练窗口', () => {
    const rows = monthlyRows(sample, 12)
    expect(rows.map(r => r.start)).toEqual([0, 1, 4, 5])
    const stats = summarize(rows, 1, 'original')
    expect(stats).toMatchObject({ total: 3, losses: 1, median: 0, ratio: 1 / 3 })
    expect(stats?.worst.cell.start).toBe(1)
    expect(summarize(rows, 1, 'original', true)).toBeNull()
    expect(summarize(rows, 3, 'equal')).toBeNull()
  })

  it('每日按买入份额计价，区分低点后回本、期末未回本和未破本', () => {
    const rows = monthlyRows(sample, 12)
    const paths = rows.slice(0, 3).map(row => trajectory(sample.prices, row.cells[0]!, row.weights.original))
    expect(paths[0].trough).toBe(2)
    expect(paths[0].drawdown).toBeCloseTo(.85 / 1.15 - 1)
    expect(paths[0].path.at(-1)).toBeCloseTo(.075)
    expect(paths.map(p => p.recoveryDays)).toEqual([1, null, 0])
  })

  it('仅使用入场日前回看区间内的数据，未来价格和窗口前价格均不影响配权', () => {
    const dates = Array.from({ length: 850 }, (_, i) => new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10))
    const prices = dates.map((_, i) => [100 + (i % 2) * 6, 100])
    const data = { dates, prices, positions: sample.positions }
    const start = 800
    const before = allocation(data, start, 12)
    expect(before.low![1]).toBeGreaterThan(.5)
    expect(before.low![0] + before.low![1]).toBeCloseTo(1)
    expect(allocation(data, 500, 24).low).toBeNull()
    expect(allocation(data, start, 24).from).toBeLessThan(before.from!)
    for (let i = 0; i < dates.length; i++) {
      if (i < before.from! || i >= start) prices[i][1] *= (i % 2 ? 300 : 4)
    }
    expect(allocation(data, start, 12)).toEqual(before)
    prices[start - 1][1] *= 300
    expect(allocation(data, start, 12).low).not.toEqual(before.low)
    const rows = monthlyRows(data, 12)
    expect(summarize(rows, 1, 'original', true)?.total).toBe(summarize(rows, 1, 'low')?.total)
  })
})
