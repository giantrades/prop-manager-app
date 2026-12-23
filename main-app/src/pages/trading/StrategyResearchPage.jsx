import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  CandlestickSeries,
  HistogramSeries,
  createChart,
} from 'lightweight-charts';
import {
  AlertTriangle, Download, ExternalLink, Flag, ImageDown, Minus, MousePointer2, RefreshCw, Save, Trash2, TrendingUp,
} from 'lucide-react';
import { useFinance, bridgePrefs } from '@apps/state';
import { QuantowerAdapter } from '@apps/utils/adapters/quantowerAdapter.js';
import { captureResearchWindow, createResearchAiPacket, createResearchCatalogPacket, researchFileStem } from '@apps/lib/db';
import { buildContractShortcuts } from '@apps/utils/researchContracts.js';
import {
  RESEARCH_FIB_RATIOS,
  fibLevelForRatio,
  fibLevelLabel,
  fibLevelPrice,
} from '@apps/utils/researchFib.js';
import { useToast } from '@apps/ui/Toast';
import ModuleTabs from '../../ModuleTabs';
import './strategyResearch.css';

const TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
const OUTCOMES = [
  ['unreviewed', 'Não revisado'],
  ['winner', 'Vencedora'],
  ['loser', 'Perdedora'],
  ['breakeven', 'Breakeven'],
  ['opportunity', 'Oportunidade / não executada'],
  ['rejected', 'Rejeitada'],
];
const DIRECTIONS = [
  ['unknown', 'Não definida'],
  ['long', 'Long'],
  ['short', 'Short'],
];

function isoLabel(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('pt-BR');
}

function makeId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `research-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function parseNumericInput(value) {
  if (String(value ?? '').trim() === '') return undefined;
  const parsed = Number(String(value).trim().replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

const FIB_COLOR_KEY = '--yellow';
const LEVEL_COLOR_KEY = '--blue';
const MARKER_COLOR_KEY = '--brand';

function roundPrice(value) {
  return Math.round(Number(value) * 10000) / 10000;
}

function formatPrice(value) {
  return Number.isFinite(Number(value))
    ? Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 4 })
    : '—';
}

function snapToBarTime(bars, rawTime) {
  if (!Array.isArray(bars) || !bars.length || !Number.isFinite(rawTime)) return rawTime;
  let best = bars[0].time;
  let bestDistance = Math.abs(best - rawTime);
  for (let index = 1; index < bars.length; index += 1) {
    const distance = Math.abs(bars[index].time - rawTime);
    if (distance < bestDistance) {
      best = bars[index].time;
      bestDistance = distance;
    }
  }
  return best;
}

function DrawingNumberInput({ value, onCommit, ariaLabel }) {
  const [text, setText] = useState(String(value ?? ''));
  useEffect(() => { setText(String(value ?? '')); }, [value]);
  const commit = () => {
    const parsed = parseNumericInput(text);
    if (Number.isFinite(parsed)) onCommit(parsed);
    else setText(String(value ?? ''));
  };
  return (
    <input
      inputMode="decimal"
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => { if (event.key === 'Enter') commit(); }}
      aria-label={ariaLabel}
    />
  );
}

const ChartWorkspace = forwardRef(function ChartWorkspace(
  {
    bars,
    symbol,
    timeframe,
    onPickTime,
    plannedLevels,
    drawings,
    activeTool,
    selectedDrawingId,
    onAddDrawing,
    onUpdateDrawing,
    onSelectDrawing,
    onPlannedLevelChange,
  },
  ref,
) {
  const stageRef = useRef(null);
  const hostRef = useRef(null);
  const overlayRef = useRef(null);
  const chartRef = useRef(null);
  const candleRef = useRef(null);
  const volumeRef = useRef(null);
  const priceLinesRef = useRef([]);
  const onPickRef = useRef(onPickTime);
  const suppressClickRef = useRef(false);
  const rafRef = useRef(0);
  const drawOverlayRef = useRef(() => {});
  const scheduleDrawRef = useRef(() => {});
  const [pendingFib, setPendingFib] = useState(null);
  onPickRef.current = onPickTime;

  const latestRef = useRef({});
  latestRef.current = {
    bars,
    drawings: drawings || [],
    plannedLevels,
    activeTool,
    selectedDrawingId,
    pendingFib,
    onAddDrawing,
    onUpdateDrawing,
    onSelectDrawing,
    onPlannedLevelChange,
  };

  useEffect(() => {
    if (activeTool !== 'fib') setPendingFib(null);
  }, [activeTool]);
  useEffect(() => {
    setPendingFib(null);
  }, [symbol, timeframe]);

  function getPlotRight() {
    const chart = chartRef.current;
    const series = candleRef.current;
    const host = hostRef.current;
    if (!chart || !series || !host) return 0;
    const timeWidth = Number(chart.timeScale().width?.());
    if (Number.isFinite(timeWidth) && timeWidth > 20) return timeWidth;
    const priceWidth = Number(series.priceScale?.().width?.()) || 64;
    return Math.max(40, host.clientWidth - priceWidth);
  }

  function toChartCoords(time, price) {
    const chart = chartRef.current;
    const series = candleRef.current;
    if (!chart || !series) return null;
    const x = chart.timeScale().timeToCoordinate(time);
    const y = series.priceToCoordinate(price);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }

  function pointFromClient(clientX, clientY) {
    const host = hostRef.current;
    const chart = chartRef.current;
    const series = candleRef.current;
    if (!host || !chart || !series) return null;
    const rect = host.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const rawTime = chart.timeScale().coordinateToTime(x);
    const rawPrice = series.coordinateToPrice(y);
    if (rawTime == null || rawPrice == null || !Number.isFinite(Number(rawPrice))) return null;
    return {
      x,
      y,
      time: snapToBarTime(latestRef.current.bars, Number(rawTime)),
      price: roundPrice(Number(rawPrice)),
    };
  }

  function drawOverlay() {
    const canvas = overlayRef.current;
    const host = hostRef.current;
    const chart = chartRef.current;
    const series = candleRef.current;
    if (!canvas || !host || !chart || !series) return;
    const width = host.clientWidth;
    const height = host.clientHeight;
    if (!width || !height) return;
    const dpr = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);

    const css = getComputedStyle(document.documentElement);
    const token = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
    const color = {
      fib: token(FIB_COLOR_KEY, 'goldenrod'),
      level: token(LEVEL_COLOR_KEY, 'royalblue'),
      marker: token(MARKER_COLOR_KEY, 'blueviolet'),
      entry: token('--brand', 'blueviolet'),
      stop: token('--red', 'tomato'),
      target: token('--green', 'limegreen'),
      bg: token('--bg', 'black'),
      text: token('--text', 'white'),
    };
    const plotRight = getPlotRight();
    const { drawings: list = [], plannedLevels: levels, selectedDrawingId: selectedId } = latestRef.current;

    const tag = (label, x, y, stroke, opacity = 1) => {
      if (!label) return;
      context.save();
      context.font = `600 11px ui-sans-serif, system-ui, sans-serif`;
      const textWidth = context.measureText(label).width;
      const left = Math.min(Math.max(4, x), Math.max(4, width - textWidth - 14));
      const top = Math.min(Math.max(4, y - 15), height - 20);
      context.globalAlpha = 0.9 * opacity;
      context.fillStyle = color.bg;
      context.fillRect(left - 3, top - 2, textWidth + 10, 16);
      context.globalAlpha = opacity;
      context.fillStyle = stroke;
      context.fillText(label, left + 2, top + 10);
      context.restore();
    };
    const handle = (x, y, stroke, isActive, square = false) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      context.save();
      context.beginPath();
      context.arc(x, y, isActive ? 6 : 4.5, 0, Math.PI * 2);
      context.fillStyle = color.bg;
      context.fill();
      context.lineWidth = 2;
      context.strokeStyle = stroke;
      context.stroke();
      if (square) {
        context.fillStyle = stroke;
        context.fillRect(x - 1.5, y - 1.5, 3, 3);
      }
      context.restore();
    };
    const dashedLine = (x1, y1, x2, y2, stroke, alpha = 0.8) => {
      context.save();
      context.beginPath();
      context.setLineDash([4, 4]);
      context.globalAlpha = alpha;
      context.strokeStyle = stroke;
      context.lineWidth = 1;
      context.moveTo(x1, y1);
      context.lineTo(x2, y2);
      context.stroke();
      context.restore();
    };

    for (const drawing of list) {
      const selected = selectedId === drawing.id;
      if (drawing.type === 'fib') {
        const from = toChartCoords(drawing.from.time, drawing.from.price);
        const to = toChartCoords(drawing.to.time, drawing.to.price);
        if (!from && !to) continue;
        if (from && to) {
          dashedLine(from.x, from.y, to.x, to.y, color.fib, 0.55);
        }
        const anchorXs = [from?.x, to?.x].filter(Number.isFinite);
        let left = Math.min(...anchorXs);
        let right = Math.max(...anchorXs);
        if (right - left < 30) right = left + 30;
        left = Math.max(0, left);
        right = Math.min(plotRight, right);
        if (left < right) {
          // Always render the current level set so older drawings also move extensions
          // to the positive (>100%) side without requiring re-save.
          const ratios = RESEARCH_FIB_RATIOS;
          ratios.forEach((ratio) => {
            const price = fibLevelPrice(drawing.from.price, drawing.to.price, ratio);
            const y = series.priceToCoordinate(price);
            if (!Number.isFinite(y)) return;
            const meta = fibLevelForRatio(ratio);
            const tone = meta?.tone || 'main';
            const isNegative = tone === 'negative';
            const isExtension = tone === 'extension';
            context.save();
            context.beginPath();
            context.globalAlpha = isNegative ? 0.34 : isExtension ? 0.5 : ratio === 0 || ratio === 1 ? 0.9 : 0.62;
            context.strokeStyle = color.fib;
            context.lineWidth = isNegative || isExtension ? (selected ? 1.3 : 0.9) : selected ? 1.8 : 1.2;
            if (isNegative) context.setLineDash([3, 3]);
            context.moveTo(left, y);
            context.lineTo(right, y);
            context.stroke();
            context.restore();
            const levelLabel = `${fibLevelLabel(ratio)} ${formatPrice(price)}`;
            tag(levelLabel, left + 4, y, color.fib, isNegative ? 0.65 : isExtension ? 0.8 : 1);
          });
          tag(drawing.label || 'Fibonacci', left + 4, Math.min(from?.y ?? to?.y ?? 16, to?.y ?? 16) - 16, color.fib);
        }
        if (from) handle(from.x, from.y, color.fib, selected);
        if (to) handle(to.x, to.y, color.fib, selected);
      } else if (drawing.type === 'level') {
        const y = series.priceToCoordinate(drawing.price);
        if (!Number.isFinite(y)) continue;
        context.save();
        context.beginPath();
        context.strokeStyle = color.level;
        context.lineWidth = selected ? 2 : 1.4;
        context.setLineDash(selected ? [] : [7, 5]);
        context.moveTo(0, y);
        context.lineTo(plotRight, y);
        context.stroke();
        context.restore();
        tag(drawing.label || 'Nível', 8, y - 3, color.level);
        handle(plotRight - 8, y, color.level, selected);
      } else if (drawing.type === 'marker') {
        const x = chart.timeScale().timeToCoordinate(drawing.time);
        if (!Number.isFinite(x)) continue;
        context.save();
        context.beginPath();
        context.setLineDash([5, 4]);
        context.strokeStyle = color.marker;
        context.lineWidth = selected ? 2 : 1.3;
        context.moveTo(x, 0);
        context.lineTo(x, height - 24);
        context.stroke();
        context.restore();
        tag(drawing.text || 'Início do estudo', x + 8, 20, color.marker);
        handle(x, 18, color.marker, selected);
      }
    }

    const planHandles = [];
    if (Number.isFinite(levels?.entryPrice)) planHandles.push({ kind: 'plan', field: 'entryPrice', price: levels.entryPrice, stroke: color.entry });
    if (Number.isFinite(levels?.stopLossPrice)) planHandles.push({ kind: 'plan', field: 'stopLossPrice', price: levels.stopLossPrice, stroke: color.stop });
    levels?.targets?.forEach((price, index) => {
      if (Number.isFinite(price)) planHandles.push({ kind: 'plan', field: 'target', index, price, stroke: color.target });
    });
    planHandles.forEach((item) => {
      const y = series.priceToCoordinate(item.price);
      if (!Number.isFinite(y)) return;
      handle(plotRight - 8, y, item.stroke, false, true);
      tag(formatPrice(item.price), plotRight - 74, y - 3, item.stroke);
    });

    if (latestRef.current.pendingFib) {
      const point = toChartCoords(latestRef.current.pendingFib.time, latestRef.current.pendingFib.price);
      if (point) {
        handle(point.x, point.y, color.fib, true);
        tag('1º ponto do Fibonacci', point.x + 10, point.y - 4, color.fib);
      }
    }
  }
  drawOverlayRef.current = drawOverlay;

  const scheduleDraw = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      drawOverlayRef.current?.();
    });
  };
  scheduleDrawRef.current = scheduleDraw;

  function findHandle(x, y) {
    const chart = chartRef.current;
    const series = candleRef.current;
    if (!chart || !series) return null;
    const plotRight = getPlotRight();
    const threshold = 18;
    const candidates = [];
    const addCandidate = (candidate, px, py) => {
      if (!Number.isFinite(px) || !Number.isFinite(py)) return;
      const distance = Math.hypot(px - x, py - y);
      if (distance <= threshold) candidates.push({ ...candidate, distance });
    };
    const { drawings: list = [], plannedLevels: levels } = latestRef.current;
    list.forEach((drawing) => {
      if (drawing.type === 'fib') {
        const from = toChartCoords(drawing.from.time, drawing.from.price);
        const to = toChartCoords(drawing.to.time, drawing.to.price);
        if (from) addCandidate({ kind: 'fib', id: drawing.id, end: 'from' }, from.x, from.y);
        if (to) addCandidate({ kind: 'fib', id: drawing.id, end: 'to' }, to.x, to.y);
      } else if (drawing.type === 'level') {
        const py = series.priceToCoordinate(drawing.price);
        if (Number.isFinite(py)) {
          // Anywhere along the horizontal line is draggable; keep the right-edge grip too.
          const onLine = x >= 0 && x <= plotRight + 14 && Math.abs(y - py) <= 11;
          if (onLine) {
            candidates.push({ kind: 'level', id: drawing.id, distance: Math.abs(y - py) });
          } else {
            addCandidate({ kind: 'level', id: drawing.id }, plotRight - 8, py);
          }
        }
      } else if (drawing.type === 'marker') {
        const px = chart.timeScale().timeToCoordinate(drawing.time);
        addCandidate({ kind: 'marker', id: drawing.id }, px, 18);
      }
    });
    const addPlan = (field, index, price) => {
      if (!Number.isFinite(price)) return;
      const py = series.priceToCoordinate(price);
      addCandidate({ kind: 'plan', field, index }, plotRight - 8, py);
    };
    addPlan('entryPrice', 0, levels?.entryPrice);
    addPlan('stopLossPrice', 0, levels?.stopLossPrice);
    levels?.targets?.forEach((price, index) => addPlan('target', index, price));
    candidates.sort((a, b) => a.distance - b.distance);
    return candidates[0] || null;
  }

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    let drag = null;
    const markInteraction = () => {
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 280);
    };
    const onPointerDown = (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      const point = pointFromClient(event.clientX, event.clientY);
      const hit = point ? findHandle(point.x, point.y) : null;
      if (hit) {
        event.preventDefault();
        event.stopPropagation();
        markInteraction();
        drag = hit;
        if (hit.id) latestRef.current.onSelectDrawing?.(hit.id);
        if (hit.kind === 'plan') latestRef.current.onSelectDrawing?.(null);
        try { stage.setPointerCapture?.(event.pointerId); } catch { /* noop */ }
        return;
      }
      const tool = latestRef.current.activeTool;
      if (!tool || tool === 'select') return;
      const hitPoint = pointFromClient(event.clientX, event.clientY);
      if (!hitPoint) return;
      event.preventDefault();
      event.stopPropagation();
      markInteraction();
      if (tool === 'fib') {
        const pending = latestRef.current.pendingFib;
        if (!pending) {
          setPendingFib({ time: hitPoint.time, price: hitPoint.price });
        } else {
          latestRef.current.onAddDrawing?.({
            id: makeId(),
            type: 'fib',
            label: 'Fibonacci',
            from: pending,
            to: { time: hitPoint.time, price: hitPoint.price },
            levels: RESEARCH_FIB_RATIOS,
          });
          setPendingFib(null);
        }
      } else if (tool === 'level') {
        latestRef.current.onAddDrawing?.({
          id: makeId(),
          type: 'level',
          label: 'Nível',
          price: hitPoint.price,
        });
      } else if (tool === 'marker') {
        latestRef.current.onAddDrawing?.({
          id: makeId(),
          type: 'marker',
          time: hitPoint.time,
          text: 'Início do estudo — motivo',
        });
      }
    };
    const onPointerMove = (event) => {
      if (!drag) return;
      const point = pointFromClient(event.clientX, event.clientY);
      if (!point) return;
      event.preventDefault();
      const callbacks = latestRef.current;
      if (drag.kind === 'plan') {
        callbacks.onPlannedLevelChange?.(drag.field, drag.index, point.price);
      } else if (drag.kind === 'fib') {
        const drawing = callbacks.drawings.find((item) => item.id === drag.id);
        if (drawing?.type === 'fib') {
          callbacks.onUpdateDrawing?.(drag.id, {
            [drag.end]: { time: point.time, price: point.price },
          });
        }
      } else if (drag.kind === 'level') {
        callbacks.onUpdateDrawing?.(drag.id, { price: point.price });
      } else if (drag.kind === 'marker') {
        callbacks.onUpdateDrawing?.(drag.id, { time: point.time });
      }
      drawOverlayRef.current?.();
    };
    const onPointerUp = () => { drag = null; };
    stage.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove, { capture: true, passive: false });
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerUp, true);
    return () => {
      stage.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', onPointerUp, true);
    };
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const css = getComputedStyle(document.documentElement);
    const token = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
    const chart = createChart(host, {
      autoSize: true,
      layout: {
        background: { color: 'transparent' },
        textColor: token('--text', 'white'),
        fontSize: 12,
      },
      grid: {
        vertLines: { color: 'transparent' },
        horzLines: { color: 'transparent' },
      },
      rightPriceScale: { borderVisible: false },
      timeScale: {
        borderVisible: false,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 5,
      },
      crosshair: { mode: 0 },
      localization: { locale: 'pt-BR' },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: token('--green', 'limegreen'),
      downColor: token('--red', 'tomato'),
      borderVisible: false,
      wickUpColor: token('--green', 'limegreen'),
      wickDownColor: token('--red', 'tomato'),
      priceLineVisible: true,
    });
    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: 'volume',
      priceFormat: { type: 'volume' },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.78, bottom: 0 },
      borderVisible: false,
    });
    chart.subscribeClick((param) => {
      if (suppressClickRef.current) return;
      if (typeof param?.time === 'number') onPickRef.current?.(param.time);
    });
    const onRangeChange = () => scheduleDrawRef.current?.();
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRangeChange);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onRangeChange) : null;
    if (observer) observer.observe(host);
    chartRef.current = chart;
    candleRef.current = candles;
    volumeRef.current = volume;

    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRangeChange);
      if (observer) observer.disconnect();
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
    };
  }, []);

  useImperativeHandle(ref, () => ({
    captureImage() {
      drawOverlayRef.current?.();
      const host = hostRef.current;
      const chartCanvases = Array.from(host?.querySelectorAll('canvas') || []);
      const overlay = overlayRef.current;
      if (!chartCanvases.length) return null;
      const width = Math.max(...chartCanvases.map((canvas) => canvas.width));
      const height = Math.max(...chartCanvases.map((canvas) => canvas.height));
      if (!width || !height) return null;
      const output = document.createElement('canvas');
      output.width = width;
      output.height = height;
      const context = output.getContext('2d');
      if (!context) return null;
      const css = getComputedStyle(document.documentElement);
      context.fillStyle = css.getPropertyValue('--bg').trim() || 'black';
      context.fillRect(0, 0, width, height);
      for (const canvas of chartCanvases) context.drawImage(canvas, 0, 0);
      if (overlay && overlay.width && overlay.height) context.drawImage(overlay, 0, 0, width, height);
      return output.toDataURL('image/jpeg', 0.88);
    },
  }), []);

  useEffect(() => {
    const candleSeries = candleRef.current;
    const volumeSeries = volumeRef.current;
    const chart = chartRef.current;
    if (!candleSeries || !volumeSeries || !chart) return;

    candleSeries.setData(bars.map((bar) => ({
      time: bar.time,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
    })));

    const css = getComputedStyle(document.documentElement);
    const up = css.getPropertyValue('--green').trim() || 'limegreen';
    const down = css.getPropertyValue('--red').trim() || 'tomato';
    volumeSeries.setData(bars
      .filter((bar) => Number(bar.volume) > 0)
      .map((bar) => ({
        time: bar.time,
        value: bar.volume,
        color: bar.close >= bar.open ? up : down,
      })));
    chart.timeScale().fitContent();
    scheduleDrawRef.current?.();
  }, [bars, symbol, timeframe]);

  useEffect(() => {
    const series = candleRef.current;
    if (!series) return;
    for (const line of priceLinesRef.current) series.removePriceLine(line);
    priceLinesRef.current = [];

    const css = getComputedStyle(document.documentElement);
    const addLine = (price, title, color) => {
      if (!Number.isFinite(price)) return;
      priceLinesRef.current.push(series.createPriceLine({
        price,
        title,
        color: css.getPropertyValue(color).trim() || 'blueviolet',
        lineWidth: 2,
        axisLabelVisible: true,
        lineVisible: true,
      }));
    };
    addLine(plannedLevels?.entryPrice, 'ENTRY', '--brand');
    addLine(plannedLevels?.stopLossPrice, 'STOP', '--red');
    plannedLevels?.targets?.forEach((price, index) => addLine(price, `TP${index + 1}`, '--green'));
    scheduleDrawRef.current?.();
  }, [plannedLevels, bars, symbol, timeframe]);

  useEffect(() => {
    scheduleDrawRef.current?.();
  }, [drawings, selectedDrawingId, activeTool, pendingFib, symbol, timeframe]);

  const hint = activeTool === 'fib'
    ? (pendingFib
      ? 'Fibonacci: clique no segundo ponto para concluir.'
      : 'Fibonacci: clique no primeiro ponto (início do movimento) e depois no segundo.')
    : activeTool === 'level'
      ? 'Linha horizontal: clique no gráfico para criar.'
      : activeTool === 'marker'
        ? 'Início do estudo: clique no candle onde o estudo começa.'
        : '';

  return (
    <div className="sr-chart-stage" ref={stageRef}>
      <div className="sr-chart" ref={hostRef} aria-label={`Gráfico histórico de ${symbol || 'ativo'} em ${timeframe}`} />
      <canvas ref={overlayRef} className="sr-draw-layer" aria-hidden="true" />
      {hint && <div className="sr-chart-hint" role="status">{hint}</div>}
    </div>
  );
});

export default function StrategyResearchPage() {
  const finance = useFinance();
  const { toast } = useToast();
  const [searchParams] = useSearchParams();
  const preferredStrategyId = searchParams.get('strategy') || '';
  const chartRef = useRef(null);
  const [prefs] = useState(() => bridgePrefs());
  const adapter = useMemo(
    () => new QuantowerAdapter({ bridgeUrl: prefs.bridgeUrl, bridgeToken: prefs.bridgeToken }),
    [prefs],
  );

  const [connection, setConnection] = useState({ checking: true, online: false, error: '' });
  const [symbols, setSymbols] = useState([]);
  const [symbol, setSymbol] = useState('');
  const [timeframe, setTimeframe] = useState('5m');
  const [bars, setBars] = useState([]);
  const [volumeType, setVolumeType] = useState('');
  const [symbolType, setSymbolType] = useState('');
  const [loadingBars, setLoadingBars] = useState(false);
  const [chartError, setChartError] = useState('');
  const [examples, setExamples] = useState([]);
  const [strategies, setStrategies] = useState([]);
  const [strategyId, setStrategyId] = useState(preferredStrategyId);
  const [catalogStrategyFilter, setCatalogStrategyFilter] = useState(preferredStrategyId);
  const [catalogError, setCatalogError] = useState('');
  const [selectionStart, setSelectionStart] = useState(null);
  const [selectionEnd, setSelectionEnd] = useState(null);
  const [editing, setEditing] = useState(null);
  const [outcome, setOutcome] = useState('');
  const [direction, setDirection] = useState('unknown');
  const [entryOrderType, setEntryOrderType] = useState('limit');
  const [timeInForce, setTimeInForce] = useState('day');
  const [quantityUnit, setQuantityUnit] = useState('');
  const [entryPrice, setEntryPrice] = useState('');
  const [orderQuantity, setOrderQuantity] = useState('');
  const [stopPrice, setStopPrice] = useState('');
  const [targetPrices, setTargetPrices] = useState(['', '', '']);
  const [targetQuantities, setTargetQuantities] = useState(['', '', '']);
  const [notes, setNotes] = useState('');
  const [aiReview, setAiReview] = useState('');
  const [drawings, setDrawings] = useState([]);
  const [activeTool, setActiveTool] = useState('select');
  const [selectedDrawingId, setSelectedDrawingId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [deleteCandidate, setDeleteCandidate] = useState(null);

  const refreshConnection = useCallback(async () => {
    setConnection({ checking: true, online: false, error: '' });
    try {
      const status = await adapter.getStatus();
      if (!status.online) {
        setConnection({ checking: false, online: false, error: status.error || 'Bridge Quantower offline.' });
        setSymbols([]);
        return;
      }
      const available = await adapter.getSymbols().catch(() => []);
      setSymbols(available);
      setSymbol((current) => current || available[0]?.symbol || '');
      setConnection({ checking: false, online: true, error: '' });
    } catch (error) {
      setConnection({
        checking: false,
        online: false,
        error: error instanceof Error ? error.message : 'Não foi possível acessar o bridge.',
      });
    }
  }, [adapter]);

  useEffect(() => { refreshConnection(); }, [refreshConnection]);

  const loadExamples = useCallback(async () => {
    if (!finance?.ds) return;
    try {
      const [rows, strategyRows] = await Promise.all([
        finance.ds.researchExamples.list(),
        finance.ds.strategies.list(),
      ]);
      setExamples(rows.sort((a, b) => String(b.createdAt || b.updatedAt).localeCompare(String(a.createdAt || a.updatedAt))));
      setStrategies(strategyRows.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))));
      setCatalogError('');
    } catch (error) {
      setCatalogError(error instanceof Error ? error.message : 'Não foi possível carregar o catálogo local.');
    }
  }, [finance]);

  useEffect(() => { loadExamples(); }, [loadExamples]);
  useEffect(() => {
    if (!preferredStrategyId) return;
    setStrategyId(preferredStrategyId);
    setCatalogStrategyFilter(preferredStrategyId);
  }, [preferredStrategyId]);

  const loadHistory = useCallback(async (options = {}) => {
    const requestedSymbol = String(options.symbol || symbol || '').trim().toUpperCase();
    const requestedTimeframe = options.timeframe || timeframe;
    const preserveEditing = options.preserveEditing === true;
    if (!requestedSymbol) {
      setChartError('Informe um símbolo disponível no Quantower.');
      return;
    }
    setLoadingBars(true);
    setChartError('');
    setSelectionStart(null);
    setSelectionEnd(null);
    if (!preserveEditing) {
      setEditing(null);
      setDrawings([]);
      setSelectedDrawingId(null);
      setActiveTool('select');
    }
    setSymbol(requestedSymbol);
    setTimeframe(requestedTimeframe);
    try {
      const history = await adapter.getHistory(requestedSymbol, requestedTimeframe, 300);
      setBars(history.bars || []);
      setVolumeType(history.volumeType || '');
      setSymbolType(history.symbolType || '');
      if (!history.bars?.length) setChartError('O Quantower não retornou candles para este símbolo/timeframe.');
    } catch (error) {
      setBars([]);
      setChartError(error instanceof Error ? error.message : 'Falha ao carregar candles do Quantower.');
    } finally {
      setLoadingBars(false);
    }
  }, [adapter, symbol, timeframe]);

  const contracts = useMemo(() => buildContractShortcuts(symbols), [symbols]);

  const strategyNameById = useMemo(
    () => new Map(strategies.map((item) => [item.id, item.name])),
    [strategies],
  );
  const visibleExamples = useMemo(
    () => (catalogStrategyFilter
      ? examples.filter((example) => example.strategyId === catalogStrategyFilter)
      : examples),
    [examples, catalogStrategyFilter],
  );

  const counts = useMemo(() => {
    const result = Object.fromEntries(OUTCOMES.map(([key]) => [key, 0]));
    for (const example of visibleExamples) result[example.outcome] = (result[example.outcome] || 0) + 1;
    return result;
  }, [visibleExamples]);

  const captured = useMemo(() => {
    if (selectionStart == null || selectionEnd == null) return null;
    return captureResearchWindow(bars, selectionStart, selectionEnd);
  }, [bars, selectionStart, selectionEnd]);

  const plannedLevels = useMemo(() => ({
    entryPrice: parseNumericInput(entryPrice),
    stopLossPrice: parseNumericInput(stopPrice),
    targets: targetPrices.map(parseNumericInput),
  }), [entryPrice, stopPrice, targetPrices]);

  const pickTime = useCallback((time) => {
    if (selectionStart == null || selectionEnd != null) {
      setSelectionStart(time);
      setSelectionEnd(null);
      setEditing(null);
      return;
    }
    setSelectionEnd(time);
  }, [selectionStart, selectionEnd]);

  const addDrawing = useCallback((drawing) => {
    setDrawings((current) => [...current, drawing]);
    setSelectedDrawingId(drawing.id);
  }, []);
  const updateDrawing = useCallback((id, patch) => {
    setDrawings((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);
  const removeDrawing = useCallback((id) => {
    setDrawings((current) => current.filter((item) => item.id !== id));
    setSelectedDrawingId((current) => (current === id ? null : current));
  }, []);
  const clearDrawings = useCallback(() => {
    setDrawings([]);
    setSelectedDrawingId(null);
    setActiveTool('select');
  }, []);
  const updatePlannedLevel = useCallback((field, index, price) => {
    const value = String(Math.round(Number(price) * 10000) / 10000);
    if (field === 'entryPrice') setEntryPrice(value);
    else if (field === 'stopLossPrice') setStopPrice(value);
    else if (field === 'target') {
      setTargetPrices((current) => current.map((item, itemIndex) => (itemIndex === index ? value : item)));
    }
  }, []);

  const resetForm = useCallback(() => {
    setEditing(null);
    setOutcome('');
    setDirection('unknown');
    setEntryOrderType('limit');
    setTimeInForce('day');
    setQuantityUnit('');
    setEntryPrice('');
    setOrderQuantity('');
    setStopPrice('');
    setTargetPrices(['', '', '']);
    setTargetQuantities(['', '', '']);
    setNotes('');
    setAiReview('');
    setDrawings([]);
    setSelectedDrawingId(null);
    setActiveTool('select');
  }, []);

  const saveExample = useCallback(async () => {
    if (!finance?.ds) return;
    if (!outcome) {
      toast('Classifique o exemplo — incluindo perdedor, breakeven ou oportunidade, quando aplicável.', { type: 'warn' });
      return;
    }
    const existing = editing ? examples.find((item) => item.id === editing) : null;
    const window = captured || (existing ? {
      decisionTime: existing.decisionTime || existing.selectedFrom,
      selectedFrom: existing.selectedFrom,
      selectedTo: existing.selectedTo,
      contextFrom: existing.contextFrom,
      contextTo: existing.contextTo,
      preDecisionContext: existing.preDecisionContext || [],
      selectedBars: existing.selectedBars || existing.chartContext || [],
      postDecisionContext: existing.postDecisionContext || [],
      loadedBarCount: existing.loadedBarCount || existing.chartContext?.length || 0,
    } : null);
    if (!window) {
      toast('Clique em dois candles para marcar a região que deseja catalogar.', { type: 'warn' });
      return;
    }

    setSaving(true);
    try {
      const now = new Date().toISOString();
      const rawPlanFields = [entryPrice, orderQuantity, stopPrice, ...targetPrices, ...targetQuantities];
      const hasPlan = rawPlanFields.some((value) => String(value).trim() !== '');
      let orderPlan;
      if (hasPlan) {
        const entry = parseNumericInput(entryPrice);
        const quantity = parseNumericInput(orderQuantity);
        const stop = parseNumericInput(stopPrice);
        const parsedTargets = targetPrices.map((price, index) => ({
          price: parseNumericInput(price),
          quantity: parseNumericInput(targetQuantities[index]),
        })).filter((target) => target.price !== undefined || target.quantity !== undefined);
        if (
          !['long', 'short'].includes(direction)
          || !quantityUnit
          || !Number.isFinite(entry)
          || !Number.isFinite(quantity)
          || quantity <= 0
          || !Number.isFinite(stop)
          || parsedTargets.length === 0
          || parsedTargets.some((target) => (
            !Number.isFinite(target.price)
            || !Number.isFinite(target.quantity)
            || target.quantity <= 0
          ))
        ) {
          toast('Plano incompleto: defina lado, unidade e quantidade, entrada, stop e preço/quantidade de pelo menos um alvo.', { type: 'warn' });
          return;
        }
        const targets = parsedTargets.map((target) => ({ price: target.price, quantity: target.quantity }));
        const targetQuantity = targets.reduce((sum, target) => sum + target.quantity, 0);
        const levelsMatchSide = direction === 'long'
          ? stop < entry && targets.every((target) => target.price > entry)
          : stop > entry && targets.every((target) => target.price < entry);
        if (!levelsMatchSide) {
          toast('Confira os níveis: stop e alvos precisam estar do lado correto da entrada.', { type: 'warn' });
          return;
        }
        if (targetQuantity > quantity) {
          toast('A soma das quantidades dos alvos não pode superar a quantidade de entrada.', { type: 'warn' });
          return;
        }
        orderPlan = {
          status: 'proposed',
          side: direction,
          entryOrderType,
          timeInForce,
          quantityUnit,
          entryPrice: entry,
          quantity,
          stopLossPrice: stop,
          stopLossQuantity: quantity,
          targets,
        };
      }

      const currentChartMatchesExample = !existing
        || (symbol.trim().toUpperCase() === existing.symbol.toUpperCase() && timeframe === existing.timeframe);
      const chartImageDataUrl = (currentChartMatchesExample ? chartRef.current?.captureImage() : null)
        || existing?.chartImageDataUrl;
      await finance.ds.researchExamples.put({
        ...(existing || {}),
        id: existing?.id || makeId(),
        symbol: existing?.symbol || symbol.trim().toUpperCase(),
        timeframe: existing?.timeframe || timeframe,
        outcome,
        direction,
        strategyId: strategyId || undefined,
        ...window,
        orderPlan,
        drawings,
        chartImageDataUrl,
        volumeType: volumeType || existing?.volumeType,
        symbolType: symbolType || existing?.symbolType,
        loadedBarCount: window.loadedBarCount || bars.length || existing?.loadedBarCount || 0,
        notes: notes.trim() || undefined,
        aiReview: aiReview.trim() || undefined,
        aiReviewUpdatedAt: aiReview.trim()
          ? (existing?.aiReview?.trim() === aiReview.trim() ? existing.aiReviewUpdatedAt || now : now)
          : undefined,
        dataSource: 'quantower',
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        deviceId: finance.ds.deviceId,
        version: existing?.version || 0,
      });
      await loadExamples();
      toast(existing ? 'Exemplo de pesquisa atualizado.' : 'Região catalogada com contexto OHLCV.', { type: 'ok' });
      resetForm();
      setSelectionStart(null);
      setSelectionEnd(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao salvar o exemplo.', { type: 'error' });
    } finally {
      setSaving(false);
    }
  }, [
    finance, outcome, editing, examples, captured, symbol, timeframe, direction,
    strategyId, entryOrderType, timeInForce, quantityUnit, entryPrice, orderQuantity, stopPrice,
    targetPrices, targetQuantities, volumeType, symbolType, bars.length,
    notes, aiReview, drawings, loadExamples, toast, resetForm,
  ]);

  const editExample = (example) => {
    setEditing(example.id);
    setOutcome(example.outcome);
    setDirection(example.direction || 'unknown');
    setStrategyId(example.strategyId || '');
    const plan = example.orderPlan;
    setEntryOrderType(plan?.entryOrderType || 'limit');
    setTimeInForce(plan?.timeInForce || 'day');
    setQuantityUnit(plan?.quantityUnit || '');
    setEntryPrice(plan?.entryPrice == null ? '' : String(plan.entryPrice));
    setOrderQuantity(plan?.quantity == null ? '' : String(plan.quantity));
    setStopPrice(plan?.stopLossPrice == null ? '' : String(plan.stopLossPrice));
    setTargetPrices([
      plan?.targets?.[0]?.price == null ? '' : String(plan.targets[0].price),
      plan?.targets?.[1]?.price == null ? '' : String(plan.targets[1].price),
      plan?.targets?.[2]?.price == null ? '' : String(plan.targets[2].price),
    ]);
    setTargetQuantities([
      plan?.targets?.[0]?.quantity == null ? '' : String(plan.targets[0].quantity),
      plan?.targets?.[1]?.quantity == null ? '' : String(plan.targets[1].quantity),
      plan?.targets?.[2]?.quantity == null ? '' : String(plan.targets[2].quantity),
    ]);
    setNotes(example.notes || '');
    setAiReview(example.aiReview || '');
    setDrawings(Array.isArray(example.drawings) ? example.drawings : []);
    setSelectedDrawingId(null);
    setActiveTool('select');
    setSelectionStart(null);
    setSelectionEnd(null);
    loadHistory({
      symbol: example.symbol,
      timeframe: example.timeframe,
      preserveEditing: true,
    });
  };

  const removeExample = async (example) => {
    if (!finance?.ds) return;
    try {
      await finance.ds.researchExamples.remove(example.id);
      await loadExamples();
      if (editing === example.id) resetForm();
      setDeleteCandidate(null);
      toast('Exemplo removido.', { type: 'ok' });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao remover o exemplo.', { type: 'error' });
    }
  };

  const exportAiJson = (example) => {
    const stem = researchFileStem(example);
    const packet = createResearchAiPacket(
      example,
      example.chartImageDataUrl ? `${stem}.jpg` : null,
    );
    const blob = new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${stem}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('JSON de análise exportado. Baixe também a imagem do gráfico para enviar o pacote completo à IA.', { type: 'ok' });
  };

  const downloadChartImage = (example) => {
    if (!example.chartImageDataUrl) {
      toast('Este exemplo não tem imagem salva. Reabra-o com o gráfico carregado e salve uma revisão para capturar a imagem.', { type: 'warn' });
      return;
    }
    const anchor = document.createElement('a');
    anchor.href = example.chartImageDataUrl;
    anchor.download = `${researchFileStem(example)}.jpg`;
    anchor.click();
  };

  const exportAiCatalog = () => {
    if (!examples.length) {
      toast('Salve ao menos um exemplo antes de exportar o catálogo.', { type: 'warn' });
      return;
    }
    const packet = createResearchCatalogPacket(examples, undefined, strategies);
    const stamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
    const blob = new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `giantrades-research-catalog-${stamp}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Catálogo completo exportado para análise em lote da IA.', { type: 'ok' });
  };

  return (
    <div className="cmd-page sr-page">
      <div className="cmd-page-head">
        <div>
          <h1 className="cmd-page-title">Strategy Research</h1>
          <p className="sr-subtitle">Laboratório de pesquisa de setups, evidências e qualidade de execução.</p>
        </div>
        <div className={`sr-connection ${connection.online ? 'is-online' : 'is-offline'}`} role="status">
          <span aria-hidden="true" className="sr-status-dot" />
          {connection.checking ? 'Verificando Quantower…' : connection.online ? 'Quantower conectado' : 'Quantower offline'}
        </div>
      </div>
      <ModuleTabs module="trading" />

      <section className="card sr-notice" aria-label="Limites do MVP">
        <AlertTriangle size={18} aria-hidden="true" />
        <div>
          <strong>Pacote de análise para IA — ordens apenas planejadas, nunca enviadas</strong>
          <p>
            Cada exemplo pode guardar contexto de candles completos anteriores à decisão, a janela posterior
            para revisão, imagem do gráfico com níveis de preço e um plano de ordem estruturado. O plano é
            somente anotação: nada é enviado ao Quantower. Não é backtest nem evidência estatística de edge.
          </p>
        </div>
        <a className="sr-link" href="/quantower"><ExternalLink size={15} /> Configurar bridge</a>
      </section>

      <section className="card sr-start-guide" aria-label="Como iniciar a coleta de exemplos">
        <h2>Como começar a coletar exemplos</h2>
        <ol>
          <li>Confirme o status “Quantower conectado”; escolha o contrato exato de MGC, GC, MNQ ou NQ e carregue os candles.</li>
          <li>Clique no candle da decisão e depois no fim da janela que quer revisar. O contexto de entrada usa somente candles anteriores ao primeiro clique.</li>
          <li>Selecione a estratégia vinculada, classifique também perdas, breakevens, oportunidades não executadas e setups rejeitados. Registre a tese; plano de entrada/stop/alvos é opcional.</li>
          <li>Salve. O exemplo fica neste navegador. Para análise da IA, baixe o JSON e a imagem do mesmo registro (ou exporte o catálogo completo) e envie à IA.</li>
          <li>Cole a revisão recebida no campo “Revisão da IA” do exemplo e salve novamente: ela passa a acompanhar os próximos pacotes, mantendo o ciclo humano + IA rastreável.</li>
        </ol>
        <p>A IA ainda não está conectada ao app e nenhum backtest ou ordem é executado automaticamente. Use a análise para formular hipóteses; valide-as depois com dados históricos, regras determinísticas e somente então avalie automação.</p>
      </section>

      <section className="card sr-source-card" aria-label="Fonte de dados e controles do gráfico">
        <div className="sr-source-header">
          <div>
            <h2>Gráfico e seleção de contexto</h2>
            <p>O primeiro candle marca a decisão; o segundo delimita a janela de revisão. O contexto prévio exclui a barra da decisão.</p>
          </div>
          <button type="button" className="btn secondary sr-action" onClick={refreshConnection} disabled={connection.checking}>
            <RefreshCw size={16} aria-hidden="true" /> Atualizar conexão
          </button>
        </div>
        <div className="sr-toolbar">
          <label className="sr-field">
            <span>Ativo do Quantower</span>
            <input
              list="sr-symbol-options"
              value={symbol}
              onChange={(event) => setSymbol(event.target.value)}
              placeholder="Ex.: MNQ, EURUSD"
              aria-label="Ativo do Quantower"
            />
            <datalist id="sr-symbol-options">
              {symbols.map((item) => <option key={item.symbol} value={item.symbol} />)}
            </datalist>
          </label>
          <label className="sr-field sr-timeframe">
            <span>Timeframe</span>
            <select value={timeframe} onChange={(event) => setTimeframe(event.target.value)} aria-label="Timeframe">
              {TIMEFRAMES.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <button type="button" className="btn sr-action" onClick={() => loadHistory()} disabled={loadingBars || !connection.online}>
            {loadingBars ? 'Carregando…' : 'Carregar candles'}
          </button>
        </div>
        {contracts.length > 0 && (
          <div className="sr-contracts" aria-label="Ativos monitorados">
            <span>Atalhos disponíveis:</span>
            {contracts.map((contract) => (
              <button
                key={`${contract.market}-${contract.root}-${contract.symbol}`}
                type="button"
                className={`sr-contract-chip ${symbol.toUpperCase() === contract.symbol ? 'is-active' : ''}`}
                onClick={() => loadHistory({ symbol: contract.symbol })}
                disabled={loadingBars || !connection.online}
                aria-label={`Carregar ${contract.label} em ${contract.symbol}`}
              >
                {contract.label}
              </button>
            ))}
          </div>
        )}
        {connection.error && (
          <div className="sr-inline-error" role="alert">
            {connection.error} Confira URL/token em Sistema → Quantower.
          </div>
        )}
        {chartError && <div className="sr-inline-error" role="alert">{chartError}</div>}
        {bars.length > 0 ? (
          <>
            <div className="sr-drawing-toolbar" role="toolbar" aria-label="Ferramentas de desenho no gráfico">
              <button
                type="button"
                className={`sr-tool-button ${activeTool === 'select' ? 'is-active' : ''}`}
                onClick={() => setActiveTool('select')}
                aria-pressed={activeTool === 'select'}
              >
                <MousePointer2 size={15} aria-hidden="true" /> Selecionar/mover
              </button>
              <button
                type="button"
                className={`sr-tool-button ${activeTool === 'fib' ? 'is-active' : ''}`}
                onClick={() => setActiveTool('fib')}
                aria-pressed={activeTool === 'fib'}
              >
                <TrendingUp size={15} aria-hidden="true" /> Fibonacci
              </button>
              <button
                type="button"
                className={`sr-tool-button ${activeTool === 'level' ? 'is-active' : ''}`}
                onClick={() => setActiveTool('level')}
                aria-pressed={activeTool === 'level'}
              >
                <Minus size={15} aria-hidden="true" /> Linha horizontal
              </button>
              <button
                type="button"
                className={`sr-tool-button ${activeTool === 'marker' ? 'is-active' : ''}`}
                onClick={() => setActiveTool('marker')}
                aria-pressed={activeTool === 'marker'}
              >
                <Flag size={15} aria-hidden="true" /> Início do estudo
              </button>
              {drawings.length > 0 && (
                <button type="button" className="sr-text-button" onClick={clearDrawings}>Limpar anotações</button>
              )}
            </div>
            <div className="sr-chart-wrap">
              <ChartWorkspace
                ref={chartRef}
                bars={bars}
                symbol={symbol}
                timeframe={timeframe}
                onPickTime={pickTime}
                plannedLevels={plannedLevels}
                drawings={drawings}
                activeTool={activeTool}
                selectedDrawingId={selectedDrawingId}
                onAddDrawing={addDrawing}
                onUpdateDrawing={updateDrawing}
                onSelectDrawing={setSelectedDrawingId}
                onPlannedLevelChange={updatePlannedLevel}
              />
            </div>
            <div className="sr-chart-meta">
              <span>{bars.length} candles</span>
              <span>Volume: {volumeType || 'tipo não informado'}{symbolType ? ` · ${symbolType}` : ''}</span>
              <span>Janela: {isoLabel(new Date(bars[0].time * 1000).toISOString())} — {isoLabel(new Date(bars[bars.length - 1].time * 1000).toISOString())}</span>
              <span>Arraste os níveis ENTRY/STOP/TP ou os pontos do Fibo para editar no gráfico.</span>
            </div>
            {drawings.length > 0 && (
              <div className="sr-drawings-panel" aria-label="Anotações editáveis do gráfico">
                <div className="sr-drawings-head">
                  <strong>Anotações do gráfico ({drawings.length})</strong>
                  <span>Clique em uma anotação para destacar; arraste os pontos no gráfico ou edite os campos.</span>
                </div>
                <div className="sr-drawings-list">
                  {drawings.map((drawing) => (
                    <div
                      key={drawing.id}
                      className={`sr-drawing-item ${selectedDrawingId === drawing.id ? 'is-selected' : ''}`}
                      onClick={() => setSelectedDrawingId(drawing.id)}
                    >
                      <div className="sr-drawing-item-head">
                        <button
                          type="button"
                          className="sr-drawing-type"
                          onClick={() => setSelectedDrawingId(drawing.id)}
                          aria-label={`Selecionar anotação ${drawing.id}`}
                        >
                          {drawing.type === 'fib' ? 'Fibonacci' : drawing.type === 'level' ? 'Linha horizontal' : 'Início do estudo'}
                        </button>
                        <button
                          type="button"
                          className="sr-icon-button"
                          onClick={(event) => { event.stopPropagation(); removeDrawing(drawing.id); }}
                          aria-label="Remover anotação do gráfico"
                          title="Remover anotação"
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </div>
                      {drawing.type === 'fib' && (
                        <div className="sr-drawing-fields">
                          <label className="sr-field">
                            <span>Rótulo</span>
                            <input
                              value={drawing.label || ''}
                              onChange={(event) => updateDrawing(drawing.id, { label: event.target.value })}
                              aria-label="Rótulo do Fibonacci"
                            />
                          </label>
                          <label className="sr-field">
                            <span>Início — preço</span>
                            <DrawingNumberInput
                              value={drawing.from.price}
                              onCommit={(price) => updateDrawing(drawing.id, { from: { ...drawing.from, price } })}
                              ariaLabel="Preço do ponto inicial do Fibonacci"
                            />
                          </label>
                          <label className="sr-field">
                            <span>Fim — preço</span>
                            <DrawingNumberInput
                              value={drawing.to.price}
                              onCommit={(price) => updateDrawing(drawing.id, { to: { ...drawing.to, price } })}
                              ariaLabel="Preço do ponto final do Fibonacci"
                            />
                          </label>
                          <span className="sr-drawing-time">
                            {isoLabel(new Date(drawing.from.time * 1000).toISOString())} → {isoLabel(new Date(drawing.to.time * 1000).toISOString())}
                          </span>
                        </div>
                      )}
                      {drawing.type === 'level' && (
                        <div className="sr-drawing-fields">
                          <label className="sr-field">
                            <span>Rótulo</span>
                            <input
                              value={drawing.label || ''}
                              onChange={(event) => updateDrawing(drawing.id, { label: event.target.value })}
                              aria-label="Rótulo da linha horizontal"
                            />
                          </label>
                          <label className="sr-field">
                            <span>Preço</span>
                            <DrawingNumberInput
                              value={drawing.price}
                              onCommit={(price) => updateDrawing(drawing.id, { price })}
                              ariaLabel="Preço da linha horizontal"
                            />
                          </label>
                        </div>
                      )}
                      {drawing.type === 'marker' && (
                        <div className="sr-drawing-fields">
                          <label className="sr-field sr-notes-field">
                            <span>Motivo / início do estudo</span>
                            <input
                              value={drawing.text || ''}
                              onChange={(event) => updateDrawing(drawing.id, { text: event.target.value })}
                              aria-label="Texto do marcador de início do estudo"
                            />
                          </label>
                          <span className="sr-drawing-time">{isoLabel(new Date(drawing.time * 1000).toISOString())}</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="sr-chart-empty">
            {connection.online
              ? 'Escolha um ativo e carregue candles para começar a pesquisa.'
              : 'Conecte o Quantower e carregue candles históricos disponíveis pelo bridge.'}
          </div>
        )}
        <div className="sr-selection-bar" role="status" aria-live="polite">
          <span>
            {editing
              ? 'Revisando um exemplo salvo.'
              : selectionStart == null
                ? 'Seleção: clique no primeiro candle.'
                : selectionEnd == null
                  ? `Início: ${isoLabel(new Date(selectionStart * 1000).toISOString())} · clique no candle final.`
                  : captured
                    ? `Decisão: ${isoLabel(captured.decisionTime)} · ${captured.preDecisionContext.length} candles completos anteriores · janela de revisão: ${captured.selectedBars.length} candles.`
                    : 'A seleção não corresponde aos candles carregados.'}
          </span>
          {(selectionStart != null || editing) && (
            <button type="button" className="sr-text-button" onClick={() => {
              setSelectionStart(null);
              setSelectionEnd(null);
              resetForm();
            }}>
              Limpar seleção
            </button>
          )}
        </div>
      </section>

      <section className="sr-lower-grid">
        <div className="card sr-form-card">
          <div className="sr-section-heading">
            <div>
              <h2>{editing ? 'Revisar exemplo' : 'Catalogar região'}</h2>
            <p>Registre perdas e breakevens. Defina níveis para desenhá-los no gráfico e incluí-los no pacote da IA.</p>
            </div>
          </div>
          <div className="sr-form-grid">
            <label className="sr-field">
              <span>Estratégia vinculada</span>
              <select value={strategyId} onChange={(event) => setStrategyId(event.target.value)} aria-label="Estratégia vinculada ao exemplo">
                <option value="">Sem estratégia</option>
                {strategies.map((strategy) => <option key={strategy.id} value={strategy.id}>{strategy.name}</option>)}
              </select>
              <a className="sr-manage-link" href="/strategies">Criar / gerenciar estratégias →</a>
            </label>
            <label className="sr-field">
              <span>Classificação *</span>
              <select value={outcome} onChange={(event) => setOutcome(event.target.value)} aria-label="Classificação do exemplo">
                <option value="">Escolher resultado</option>
                {OUTCOMES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="sr-field">
              <span>Direção</span>
              <select value={direction} onChange={(event) => setDirection(event.target.value)} aria-label="Direção da operação">
                {DIRECTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <div className="sr-plan-box sr-notes-field">
              <div className="sr-plan-heading">
                <strong>Plano de ordem proposto</strong>
                <span>Não envia ordens. Para a IA: lado, tipo, quantidade, entrada, stop e saídas planejadas. Preencha os preços para desenhá-los e arrastá-los no gráfico.</span>
              </div>
              <div className="sr-form-grid">
                <label className="sr-field">
                  <span>Tipo da entrada</span>
                  <select value={entryOrderType} onChange={(event) => setEntryOrderType(event.target.value)} aria-label="Tipo da ordem de entrada">
                    <option value="market">Market</option>
                    <option value="limit">Limit</option>
                    <option value="stop">Stop</option>
                    <option value="stop_limit">Stop-limit</option>
                  </select>
                </label>
                <label className="sr-field">
                  <span>Validade</span>
                  <select value={timeInForce} onChange={(event) => setTimeInForce(event.target.value)} aria-label="Validade da ordem">
                    <option value="day">Day</option>
                    <option value="gtc">GTC</option>
                  </select>
                </label>
                <label className="sr-field">
                  <span>Unidade da quantidade</span>
                  <select value={quantityUnit} onChange={(event) => setQuantityUnit(event.target.value)} aria-label="Unidade da quantidade">
                    <option value="">Escolher unidade</option>
                    <option value="contracts">Contratos</option>
                    <option value="shares">Ações</option>
                    <option value="lots">Lotes</option>
                    <option value="units">Unidades</option>
                  </select>
                </label>
                <label className="sr-field"><span>Quantidade de entrada</span><input inputMode="decimal" value={orderQuantity} onChange={(event) => setOrderQuantity(event.target.value)} aria-label="Quantidade da ordem de entrada" /></label>
                <label className="sr-field"><span>Preço de entrada / referência</span><input inputMode="decimal" value={entryPrice} onChange={(event) => setEntryPrice(event.target.value)} aria-label="Preço de entrada planejado" /></label>
                <label className="sr-field"><span>Stop loss</span><input inputMode="decimal" value={stopPrice} onChange={(event) => setStopPrice(event.target.value)} aria-label="Preço de stop loss" /></label>
                {targetPrices.map((price, index) => (
                  <React.Fragment key={`target-${index}`}>
                    <label className="sr-field">
                      <span>Alvo {index + 1} — preço</span>
                      <input
                        inputMode="decimal"
                        value={price}
                        onChange={(event) => setTargetPrices((current) => current.map((value, i) => (i === index ? event.target.value : value)))}
                        aria-label={`Preço do alvo ${index + 1}`}
                      />
                    </label>
                    <label className="sr-field">
                      <span>Alvo {index + 1} — quantidade a fechar</span>
                      <input
                        inputMode="decimal"
                        value={targetQuantities[index]}
                        onChange={(event) => setTargetQuantities((current) => current.map((value, i) => (i === index ? event.target.value : value)))}
                        aria-label={`Quantidade a fechar no alvo ${index + 1}`}
                      />
                    </label>
                  </React.Fragment>
                ))}
              </div>
            </div>
            <label className="sr-field sr-notes-field">
              <span>Tese / contexto que você observou</span>
              <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} aria-label="Observações da operação" />
            </label>
            <label className="sr-field sr-notes-field">
              <span>Revisão da IA (opcional — cole aqui sugestões/críticas para realimentar os próximos exports)</span>
              <textarea value={aiReview} onChange={(event) => setAiReview(event.target.value)} rows={3} aria-label="Revisão da IA salva no exemplo" />
            </label>
          </div>
          <div className="sr-form-actions">
            <button type="button" className="btn" onClick={saveExample} disabled={saving || !finance}>
              <Save size={16} aria-hidden="true" /> {saving ? 'Salvando…' : editing ? 'Salvar revisão' : 'Salvar exemplo'}
            </button>
            {editing && <button type="button" className="btn secondary" onClick={resetForm}>Cancelar revisão</button>}
          </div>
          <p className="sr-form-footnote">O contexto pré-decisão guarda somente candles fechados anteriores à primeira barra selecionada. A janela de revisão e o contexto posterior ficam separados para evitar lookahead na avaliação da entrada.</p>
        </div>

        <div className="card sr-catalog-card">
          <div className="sr-section-heading">
            <div>
              <h2>Catálogo local</h2>
              <p>{visibleExamples.length} exemplos exibidos de {examples.length} salvos neste navegador. Para a IA, exporte o JSON e a imagem do mesmo exemplo, ou o catálogo inteiro.</p>
            </div>
            <button type="button" className="sr-text-button" onClick={exportAiCatalog} disabled={!examples.length} aria-label="Exportar catálogo completo em JSON para IA">
              <Download size={15} aria-hidden="true" /> Catálogo IA
            </button>
          </div>
          <div className="sr-catalog-filter">
            <label className="sr-field">
              <span>Filtrar catálogo por estratégia</span>
              <select
                value={catalogStrategyFilter}
                onChange={(event) => setCatalogStrategyFilter(event.target.value)}
                aria-label="Filtrar catálogo por estratégia"
              >
                <option value="">Todas as estratégias</option>
                {strategies.map((strategy) => <option key={strategy.id} value={strategy.id}>{strategy.name}</option>)}
              </select>
            </label>
            <a className="sr-manage-link" href="/strategies">Ver cards e métricas →</a>
          </div>
          <div className="sr-count-grid" aria-label="Contagem por classificação">
            {[
              ['winner', 'Vencedoras'],
              ['loser', 'Perdedoras'],
              ['breakeven', 'Breakeven'],
              ['opportunity', 'Oportunidades'],
              ['rejected', 'Rejeitadas'],
              ['unreviewed', 'Não revisadas'],
            ].map(([key, label]) => (
              <div key={key} className="sr-count">
                <span>{label}</span><strong>{counts[key] || 0}</strong>
              </div>
            ))}
          </div>
          {catalogError && <div className="sr-inline-error" role="alert">{catalogError}</div>}
          {visibleExamples.length === 0 ? (
            <div className="sr-list-empty">
              {examples.length === 0
                ? 'Ainda sem exemplos. Carregue candles e marque regiões para iniciar o dataset.'
                : 'Nenhum exemplo vinculado a esta estratégia. Selecione outra estratégia ou salve um exemplo com este vínculo.'}
            </div>
          ) : (
            <div className="sr-example-list">
              {visibleExamples.map((example) => (
                <article className="sr-example" key={example.id}>
                  <div className="sr-example-main">
                    <span className={`sr-outcome outcome-${example.outcome}`}>{OUTCOMES.find(([key]) => key === example.outcome)?.[1] || example.outcome}</span>
                    <strong>{example.symbol} · {example.timeframe} · {example.direction}</strong>
                    {example.strategyId && (
                      <span>Estratégia: {strategyNameById.get(example.strategyId) || example.strategyId}</span>
                    )}
                    <span>{isoLabel(example.selectedFrom)}</span>
                    <small>{example.preDecisionContext?.length || 0} candles prévios · {example.selectedBars?.length || 0} na janela · {example.orderPlan ? 'plano de ordem salvo' : 'sem plano de ordem'}{example.aiReview ? ' · revisão IA salva' : ''}</small>
                  </div>
                  <div className="sr-example-actions">
                    <button type="button" className="sr-text-button" onClick={() => exportAiJson(example)} aria-label={`Exportar JSON para IA: ${example.symbol}`}>
                      <Download size={15} aria-hidden="true" /> JSON IA
                    </button>
                    <button type="button" className="sr-icon-button" onClick={() => downloadChartImage(example)} aria-label={`Baixar imagem do gráfico: ${example.symbol}`} title="Baixar imagem do gráfico">
                      <ImageDown size={16} aria-hidden="true" />
                    </button>
                    <button type="button" className="sr-text-button" onClick={() => editExample(example)}>Revisar</button>
                    {deleteCandidate === example.id ? (
                      <>
                        <button type="button" className="sr-text-button" onClick={() => removeExample(example)}>Confirmar</button>
                        <button type="button" className="sr-text-button" onClick={() => setDeleteCandidate(null)}>Cancelar</button>
                      </>
                    ) : (
                      <button type="button" className="sr-icon-button" onClick={() => setDeleteCandidate(example.id)} aria-label={`Apagar exemplo ${example.symbol}`} title="Apagar exemplo">
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
