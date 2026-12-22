import { forwardRef, useSyncExternalStore } from 'react';
import ReactECharts, { type EChartsReactProps } from 'echarts-for-react';
import { useTheme } from '../theme';

const palettes = {
  dark: {
    paper: '#191a1a', ink: '#f1f3f3', muted: '#a4a9aa', line: '#343636',
    portfolio: '#27c4b6', benchmark: '#dfbd86', original: '#8aa9d0', investment: '#c5a6ff',
    positive: '#f77c78', negative: '#50be88', heat: ['#226747', '#292c2c', '#923e41'],
  },
  light: {
    paper: '#ffffff', ink: '#1b2525', muted: '#626e70', line: '#e4e9e9',
    portfolio: '#007d73', benchmark: '#ac7729', original: '#557caf', investment: '#7941bc',
    positive: '#c94342', negative: '#168158', heat: ['#8acbad', '#f3f5f5', '#f09c97'],
  },
};

export function useChartColors() {
  return palettes[useTheme()];
}

const motion = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined;
function subscribe(notify: () => void) {
  motion?.addEventListener?.('change', notify);
  return () => motion?.removeEventListener?.('change', notify);
}
const reducedMotion = () => motion?.matches ?? false;

// ECharts accepts either a single component option or an array of options.
function styleComponents(value: EChartsReactProps['option'], style: (item: EChartsReactProps['option']) => object) {
  if (!value) return value;
  return Array.isArray(value) ? value.map(style) : style(value);
}

// Changing the React wrapper's `theme` prop disposes its instance. Update colors
// through setOption instead, keeping zoom, brushes and legend choices intact.
const StudioChart = forwardRef<ReactECharts, EChartsReactProps>(function StudioChart({option, ...props}, ref) {
  const c = useChartColors();
  const reduced = useSyncExternalStore(subscribe, reducedMotion, () => true);
  const axis = (item: EChartsReactProps['option']) => ({
    ...item,
    nameTextStyle: { color: c.muted, ...item.nameTextStyle },
    axisLabel: { color: c.muted, fontSize: 11, hideOverlap: true, ...item.axisLabel },
    axisTick: { show: false, ...item.axisTick },
    axisLine: { ...item.axisLine, lineStyle: { color: c.line, ...item.axisLine?.lineStyle } },
    splitLine: { ...item.splitLine, lineStyle: { color: c.line, opacity: .65, ...item.splitLine?.lineStyle } },
  });
  return <ReactECharts ref={ref} {...props} option={{
    color: [c.portfolio, c.benchmark, c.original, '#ac8ec4', '#da896c', '#81a258'],
    ...option,
    darkMode: c === palettes.dark,
    animation: !reduced && option.animation !== false,
    animationDuration: reduced ? 0 : option.animationDuration ?? 360,
    animationDurationUpdate: reduced ? 0 : option.animationDurationUpdate ?? 165,
    animationEasing: 'cubicOut', animationEasingUpdate: 'quadraticOut',
    stateAnimation: {duration: reduced ? 0 : 110},
    textStyle: {fontFamily: 'Helvetica Neue, PingFang SC, Microsoft YaHei, sans-serif', color: c.ink, ...option.textStyle},
    xAxis: styleComponents(option.xAxis, axis),
    yAxis: styleComponents(option.yAxis, axis),
    legend: styleComponents(option.legend, item => ({
      type: 'scroll', itemWidth: 16, itemHeight: 9, itemGap: 18, pageIconSize: 10,
      pageIconColor: c.muted, pageTextStyle: { color: c.muted },
      ...item, textStyle: { color: c.ink, fontSize: 12, ...item.textStyle },
    })),
    tooltip: styleComponents(option.tooltip, item => ({
      confine: true, padding: [9, 12], borderWidth: 1, borderColor: c.line, backgroundColor: c.paper,
      extraCssText: 'font-variant-numeric:tabular-nums;box-shadow:0 3px 14px #0002;border-radius:7px;',
      ...item, textStyle: {color: c.ink, fontSize: 12, ...item.textStyle},
      transitionDuration: reduced ? 0 : .08,
      axisPointer: {
        animation: false, lineStyle: {color: c.muted, type: 'dashed'},
        shadowStyle: {color: c.muted + '18'}, ...item.axisPointer,
      },
    })),
    visualMap: styleComponents(option.visualMap, item => ({
      ...item, textStyle: { color: c.muted, ...item.textStyle },
    })),
  }} />;
});

export default StudioChart;
