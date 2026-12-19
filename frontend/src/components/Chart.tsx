import { useEffect, useRef } from 'react';
import { createChart, type IChartApi, type UTCTimestamp } from 'lightweight-charts';

type LinePoint = { t: number; value: number };
type Candle = { ts: number; open: number; high: number; low: number; close: number };

function uniqueTime<T extends { time: UTCTimestamp }>(rows: T[]): T[] {
  const map = new Map<number, T>();
  for (const row of rows) map.set(row.time, row);
  return [...map.values()].sort((a, b) => a.time - b.time);
}

export function LineChart({ points, height = 280 }: { points: LinePoint[]; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const chart: IChartApi = createChart(ref.current, {
      height,
      layout: { background: { color: '#ffffff' }, textColor: '#536471', fontFamily: 'Inter, sans-serif' },
      grid: { vertLines: { color: '#EFF3F4' }, horzLines: { color: '#EFF3F4' } },
      rightPriceScale: { borderColor: '#EFF3F4' },
      timeScale: {
        borderColor: '#EFF3F4',
        tickMarkFormatter: (time: number) =>
          new Date(time * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
      },
    });
    const series = chart.addLineSeries({ color: '#11A046', lineWidth: 2 });
    series.setData(uniqueTime(points.map((point) => ({ time: point.t as UTCTimestamp, value: point.value }))));
    chart.timeScale().fitContent();
    const resize = () => chart.applyOptions({ width: ref.current?.clientWidth || 600 });
    resize();
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      chart.remove();
    };
  }, [points, height]);
  return <div ref={ref} className="w-full" />;
}

export function CandleChart({ candles, height = 360 }: { candles: Candle[]; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const chart = createChart(ref.current, {
      height,
      layout: { background: { color: '#ffffff' }, textColor: '#536471', fontFamily: 'Inter, sans-serif' },
      grid: { vertLines: { color: '#EFF3F4' }, horzLines: { color: '#EFF3F4' } },
      rightPriceScale: { borderColor: '#EFF3F4' },
      timeScale: { borderColor: '#EFF3F4', timeVisible: true },
    });
    const series = chart.addCandlestickSeries({
      upColor: '#11A046',
      downColor: '#DC2626',
      borderVisible: false,
      wickUpColor: '#11A046',
      wickDownColor: '#DC2626',
    });
    series.setData(
      uniqueTime(
        candles.map((candle) => ({
          time: candle.ts as UTCTimestamp,
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
        })),
      ),
    );
    chart.timeScale().fitContent();
    const resize = () => chart.applyOptions({ width: ref.current?.clientWidth || 600 });
    resize();
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      chart.remove();
    };
  }, [candles, height]);
  return <div ref={ref} className="w-full" />;
}
