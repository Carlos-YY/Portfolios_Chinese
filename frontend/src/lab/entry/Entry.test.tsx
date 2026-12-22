import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { exampleMarket } from '../shared'
import { Entry } from './Entry'
import { monthlyRows, summarize } from './windows'

vi.mock('echarts-for-react', () => ({ default: () => <div>收益图</div> }))

it('最差格、热力图、指定日与策略联动，并能跳转至持仓拆解', () => {
  const data = exampleMarket()
  const onDiagnose = vi.fn()
  const worst = summarize(monthlyRows(data, 12), 12, 'original')!.worst.cell
  render(<Entry data={data} capital={100000} onDiagnose={onDiagnose} onApply={vi.fn()} onBlind={vi.fn()} />)
  const date = screen.getByLabelText('入场日期') as HTMLInputElement
  expect(date.value).toBe(data.dates[worst.start])
  fireEvent.click(screen.getAllByRole('button', { name: /入场，持有 3 个月/ })[0])
  expect(screen.getByText('持有 3 个月的收益路径')).toBeTruthy()
  fireEvent.change(date, { target: { value: '2019-01-12' } })
  expect(screen.getByText(/顺延至 2019-01-14/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText('持有期限'), { target: { value: '12' } })
  expect(date.value).toBe('2019-01-12')
  fireEvent.change(date, { target: { value: data.dates.at(-1) } })
  expect(screen.getByText(/入场尚不足/)).toBeTruthy()
  fireEvent.click(screen.getByText('定位最差格'))
  expect(date.value).toBe(data.dates[worst.start])
  fireEvent.click(screen.getByRole('button', { name: '分散低波' }))
  fireEvent.change(screen.getByLabelText('低波回看'), { target: { value: '24' } })
  expect(date.value).toBe(data.dates[summarize(monthlyRows(data, 24), 12, 'low')!.worst.cell.start])
  fireEvent.click(screen.getByText('去拆解持仓'))
  expect(onDiagnose).toHaveBeenCalledOnce()
})
