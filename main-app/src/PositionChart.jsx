import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CandlestickSeries, LineSeries, LineStyle, CrosshairMode, createChart } from 'lightweight-charts';
import { fmtMoney } from '@apps/ui/currency';
import {
  applyLiveTick,
  barBucket,
  barsPatch,
  decimalsOf,
  detectVolumeBasis,
  inferPointValue,
  isForexSymbol,
  lastVwapValue,
  levelMetrics,
  mergeBarTail,
  periodSeconds,
  snapToTick,
  tickFromPrecision,
  vwapSeries,
} from '@apps/utils/liveChart';
import { X, SlidersHorizontal, Send, RefreshCw, Pencil } from 'lucide-react';

const PERIODS = [
  ['1m', '1m'],
  ['5m', '5m'],
  ['15m', '15m'],
  ['30m', '30m'],
  ['1h', '1h'],
  ['4h', '4h'],
  ['1d', '1d'],
];

const UP = '#2ecc71';
const DOWN = '#e74c3c';
const BG = '#0f131b';
const GRID = 'rgba(255,255,255,0.045)';
const BORDER = 'rgba(255,255,255,0.10)';
const TEXT = '#a1a7b3';
const TEAL = '#2dd4bf'; // VWAP (volume real de contratos)
const NEON = '#39ff14'; // VWAP de forex/CFD (volume = tick volume)

function isLongSide(side) {
  return String(side ?? '').toLowerCase().startsWith('long');
}

function fmtPrice(v, precision = 2) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('pt-BR', { minimumFractionDigits: precision, maximumFractionDigits: precision });
}

/** Quantidade enxuta (5, 0,5, 12,25). */
function fmtQty(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('pt-BR', { maximumFractionDigits: 4 });
}

function pricePrecision(bars) {
  let p = 2;
  for (const b of bars.slice(-40)) {
    const s = String(b.close);
    const i = s.indexOf('.');
    if (i >= 0) p = Math.max(p, Math.min(5, s.length - i - 1));
  }
  return p;
}

function fmtBarTime(t, period) {
  const d = new Date(Number(t) * 1000);
  if (!Number.isFinite(d.getTime())) return '';
  if (period === '1d') return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

export default function PositionChart({ position, order, adapter, online, pointValue, onClose, onRefresh, onSaveLevels, onSaveOrderPrice, onPlaceOrder }) {
  const isOrder = !position && !!order;
  const symbol = String(position?.symbol ?? order?.symbol ?? '').toUpperCase();
  const long = isLongSide(position?.side ?? order?.side);
  const entry = isOrder
    ? (Number(order?.price) || Number(order?.triggerPrice) || 0)
    : (Number(position?.openPrice) || 0);
  const current = Number(position?.currentPrice) || 0;
  const baseSl = position ? position.sl : order?.sl;
  const baseTp = position ? position.tp : order?.tp;

  const [period, setPeriod] = useState('5m');
  const [bars, setBars] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [live, setLive] = useState(null);
  const [drag, setDrag] = useState(null);
  const [pending, setPending] = useState(null);
  const [pendingOrder, setPendingOrder] = useState(null);
  const [editor, setEditor] = useState(null);
  const [draft, setDraft] = useState(null);
  const [phantom, setPhantom] = useState({});
  const [orderSide, setOrderSide] = useState(long ? 'sell' : 'buy');
  const [orderQty, setOrderQty] = useState(String(position?.quantity ?? order?.quantity ?? 1));
  const [orderSl, setOrderSl] = useState('');
  const [orderTp, setOrderTp] = useState('');
  const [sending, setSending] = useState(false);
  const [showVwap, setShowVwap] = useState(true);
  const [vwapInfo, setVwapInfo] = useState({ hasVolume: false, value: null });
  const [volumeBasis, setVolumeBasis] = useState('unknown');
  const [lines, setLines] = useState({ sl: null, tp: null, entry: null, paneW: 0 });

  const wrapRef = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);
  /** Série da VWAP (teal) e os pontos já desenhados (base do update incremental). */
  const vwapRef = useRef(null);
  const vwapPtsRef = useRef([]);
  const showVwapRef = useRef(true);
  /** Último preço ao vivo recebido (quote/posição): { price, at(ms) }. */
  const tickRef = useRef(null);
  /** Barras exatamente como estão DESENHADAS no chart (base do diff incremental). */
  const screenBarsRef = useRef([]);
  /**
   * `true` quando o bridge entrega o candle EM FORMAÇÃO com OHLC do agregador do
   * Quantower (`/bar`). Aí o tick NÃO pode inventar wick: o high/low é da plataforma.
   */
  const barsAuthoritativeRef = useRef(false);
  const tickSizeRef = useRef(0.01);
  const fitRef = useRef(true);
  const periodRef = useRef(period);
  const dragRef = useRef(null);
  const dragSessionRef = useRef(null);
  const levelsRef = useRef({});
  const editorRef = useRef(null);

  const precision = useMemo(() => pricePrecision(bars), [bars]);
  // Tick REAL do instrumento (bridge 2.1.4+ emite `tickSize` na posição/ordem/cotação).
  // Sem ele, cai na menor casa decimal dos candles — no NQ isso dá 0.01 em vez de 0.25,
  // então os "ticks" do SL/TP ficariam 4× maiores. Preferimos sempre o tick da plataforma.
  const tickSize = useMemo(() => {
    const fromServer = [live?.tickSize, position?.tickSize, order?.tickSize]
      .map(Number)
      .find((v) => Number.isFinite(v) && v > 0);
    return fromServer ?? tickFromPrecision(precision);
  }, [live?.tickSize, position?.tickSize, order?.tickSize, precision]);
  const priceDecimals = useMemo(() => decimalsOf(tickSize), [tickSize]);
  // Volume REAL de contratos × TICK VOLUME (forex/CFD/metal/índice). Vem do próprio dado
  // (volume == ticks) e do metadado da plataforma; só no fim recorre ao nome do símbolo.
  const vwapColor = volumeBasis === 'tick' ? NEON : TEAL;
  const vwapBasisLabel = volumeBasis === 'tick'
    ? 'tick volume (contagem de atualizações, não contratos)'
    : volumeBasis === 'real'
      ? 'volume real de contratos'
      : 'natureza do volume não informada pelo feed';
  const step = tickSize;
  const orderIsStop = String(order?.type ?? '').toLowerCase().includes('stop');
  const orderBasePrice = isOrder
    ? (orderIsStop ? Number(order?.triggerPrice) : Number(order?.price)) || 0
    : 0;
  const displayEntry = isOrder ? (pendingOrder ?? (orderBasePrice || entry)) : entry;

  const slPrice = drag?.kind === 'sl' ? drag.price : pending?.sl ?? baseSl ?? phantom.sl ?? null;
  const tpPrice = drag?.kind === 'tp' ? drag.price : pending?.tp ?? baseTp ?? phantom.tp ?? null;
  const slNew = !(Number(baseSl) > 0) && phantom.sl != null;
  const tpNew = !(Number(baseTp) > 0) && phantom.tp != null;
  const markPrice = Number(live?.last ?? live?.bid ?? live?.ask) || current || entry;
  // Quantidade usada nas métricas de SL/TP: na posição é a posição; na ordem é o que
  // ainda falta executar. Sem valor do ponto do contrato, só mostramos os ticks.
  const levelQty = Number(
    isOrder ? (order?.remainingQuantity ?? order?.quantity) : position?.quantity,
  ) || 0;
  // Valor do ponto ($ por 1.0 de preço, por contrato). Preferência:
  // 1) derivado do PnL que o PRÓPRIO Quantower reporta na posição aberta (fonte da verdade
  //    naquele instante — é o mesmo número que ele mostra na tela);
  // 2) multiplicador aprendido do histórico de trades do símbolo (para montar a ordem antes
  //    de ter posição);
  // 3) desconhecido → mostramos só os ticks (nunca um $ chutado).
  const symbolPointValue = useMemo(() => {
    if (position) {
      const fromPlatform = inferPointValue({
        entry,
        current: Number(position.currentPrice),
        qty: Number(position.quantity),
        long,
        grossPnl: Number(position.grossPnl),
      });
      if (fromPlatform) return fromPlatform;
    }
    const learned = Number(pointValue);
    return Number.isFinite(learned) && learned > 0 ? learned : null;
  }, [pointValue, position, entry, long]);

  useEffect(() => {
    periodRef.current = period;
    tickSizeRef.current = tickSize;
    levelsRef.current = { sl: Number(slPrice), tp: Number(tpPrice), entry: displayEntry, current: markPrice };
  }, [period, tickSize, slPrice, tpPrice, displayEntry, markPrice]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;

    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { color: BG }, textColor: TEXT, fontSize: 11 },
      grid: { vertLines: { color: GRID }, horzLines: { color: GRID } },
      rightPriceScale: { borderColor: BORDER, scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: {
        borderColor: BORDER,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6,
        tickMarkFormatter: (t) => fmtBarTime(t, periodRef.current),
      },
      crosshair: { mode: CrosshairMode.Normal },
      localization: {
        locale: 'pt-BR',
        timeFormatter: (t) => fmtBarTime(t, periodRef.current),
      },
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: UP,
      downColor: DOWN,
      borderVisible: false,
      wickUpColor: UP,
      wickDownColor: DOWN,
      // A linha do preço atual fica nativa (a etiqueta da régua é a do próprio chart) —
      // antes era uma faixa DOM que brigava com a régua.
      priceLineVisible: true,
      priceLineColor: 'rgba(120,190,255,0.45)',
      priceLineWidth: 1,
      priceLineStyle: LineStyle.Dashed,
      lastValueVisible: true,
      autoscaleInfoProvider: (original) => {
        const base = original();
        if (!base?.priceRange) return base;
        const { sl, tp, entry: e, current: c } = levelsRef.current;
        let min = base.priceRange.minValue;
        let max = base.priceRange.maxValue;
        const span = Math.max(max - min, (tickSizeRef.current || 0.01) * 4);
        // SL/TP longe (swing/trailing) não podem achatar os candles: só entra na escala
        // quem está perto do que está desenhado. Antes o stop distante encolhia tudo.
        for (const p of [sl, tp, e, c]) {
          const n = Number(p);
          if (!Number.isFinite(n) || n <= 0) continue;
          if (n < min - span * 1.5 || n > max + span * 1.5) continue;
          min = Math.min(min, n);
          max = Math.max(max, n);
        }
        const pad = (max - min) * 0.06 || span * 0.06;
        return { ...base, priceRange: { minValue: min - pad, maxValue: max + pad } };
      },
    });

    chartRef.current = chart;
    seriesRef.current = series;
    // VWAP (teal, 1px): calculada do volume dos candles. `autoscaleInfoProvider: null`
    // garante que ela NÃO influencia a escala dos candles.
    const vwap = chart.addSeries(LineSeries, {
      color: TEAL,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: () => null,
      visible: false,
    });
    vwapRef.current = vwap;
    vwapPtsRef.current = [];
    fitRef.current = true;

    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      vwapRef.current = null;
      vwapPtsRef.current = [];
    };
  }, []);

  // Reaplica no chart SÓ o que mudou (`update`). Antes, a cada poll, os 300 candles eram
  // reaplicados com `setData` — o desenho parecia lento e a escala ficava pulando.
  const paintBars = useCallback((nextBars, { force = false, fit = false } = {}) => {
    const series = seriesRef.current;
    if (!series) return;
    const patch = force
      ? { reset: true, updates: [] }
      : barsPatch(screenBarsRef.current, nextBars);
    if (patch.reset) {
      series.setData(nextBars);
    } else if (patch.updates.length) {
      const newest = patch.updates[patch.updates.length - 1].time;
      for (const b of patch.updates) series.update(b, b.time < newest);
    }
    screenBarsRef.current = nextBars;
    if (fit) chartRef.current?.timeScale().fitContent();
  }, []);

  // VWAP: `setData` quando o histórico chega; `update` só do último ponto quando é tick
  // (o candle em formação mudou e a média ponderada acompanha).
  const paintVwap = useCallback((nextBars, { tail = false } = {}) => {
    const series = vwapRef.current;
    if (!series) return;
    const { points, hasVolume } = vwapSeries(nextBars, periodSeconds(periodRef.current));
    if (!hasVolume) {
      series.setData([]);
      series.applyOptions({ visible: false });
      vwapPtsRef.current = [];
      setVwapInfo((prev) => (prev.hasVolume === false && prev.value == null
        ? prev : { hasVolume: false, value: null }));
      return;
    }
    series.applyOptions({ visible: showVwapRef.current });
    const prev = vwapPtsRef.current;
    const lastPrev = prev[prev.length - 1];
    const lastNext = points[points.length - 1];
    const canUpdate = tail
      && prev.length === points.length
      && lastPrev && lastNext
      && lastPrev.time === lastNext.time
      && lastNext.value != null;
    if (canUpdate) series.update(lastNext);
    else series.setData(points);
    vwapPtsRef.current = points;
    const value = lastVwapValue(points);
    setVwapInfo((p) => (p.hasVolume === true && p.value === value ? p : { hasVolume: true, value }));
  }, []);

  // Preço ao vivo direto no candle em formação (MODO ANTIGO, bridge sem `/bar`):
  // ele acompanha o mercado entre os polls do histórico. Com `/bar`, quem manda no OHLC
  // é o agregador da plataforma — aqui só registramos o preço.
  const applyTick = useCallback((price) => {
    const series = seriesRef.current;
    if (!series) return;
    const p = Number(price);
    if (!(p > 0)) return;
    const at = Date.now();
    tickRef.current = { price: p, at };
    if (barsAuthoritativeRef.current) return;
    const next = applyLiveTick(
      screenBarsRef.current, p, at / 1000, periodSeconds(periodRef.current),
    );
    if (!next) return;
    series.update(next[next.length - 1]);
    screenBarsRef.current = next;
    paintVwap(next, { tail: true });
  }, [paintVwap]);

  // A posição (SSE ~1,5s) também é cotação: alimenta o candle mesmo sem `/quote`.
  useEffect(() => {
    if (Number.isFinite(current) && current > 0) applyTick(current);
  }, [current, applyTick]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return undefined;
    const onClick = (param) => {
      if (!param?.point || !seriesRef.current) return;
      const price = seriesRef.current.coordinateToPrice(param.point.y);
      const rounded = snapToTick(price, tickSizeRef.current);
      if (!Number.isFinite(rounded)) return;
      setDraft({ price: rounded });
      setOrderSide(long ? 'sell' : 'buy');
      setOrderQty(String(position?.quantity ?? order?.quantity ?? 1));
      setOrderSl('');
      setOrderTp('');
    };
    chart.subscribeClick(onClick);
    return () => chart.unsubscribeClick(onClick);
  }, [long, position?.quantity, order?.quantity]);

  useEffect(() => {
    if (!adapter || !symbol) return undefined;
    let alive = true;
    let timer = null;
    const pSec = periodSeconds(period);
    // Troca de símbolo/período: zera o desenhado e descarta a cotação do símbolo anterior.
    screenBarsRef.current = [];
    tickRef.current = null;
    barsAuthoritativeRef.current = false;
    fitRef.current = true;
    paintBars([], { force: true });
    paintVwap([], { tail: false });
    setBars([]);
    setLive(null);
    setError('');
    setLoading(true);
    // Enquanto os candles não chegam, o nome já dá um palpite (forex = tick volume).
    setVolumeBasis(isForexSymbol(symbol) ? 'tick' : 'unknown');
    // 1m precisa de poll curto pra abrir candle novo; 4h/1d não. Quando o `/bar` está
    // entregando o candle em formação, o `/history` só serve pra manter a janela: 10s.
    const pollMs = period === '1m' ? 2000 : period === '5m' ? 3000 : 5000;
    const slowMs = 10000;

    const load = async (silent) => {
      try {
        const res = await adapter.getHistory(symbol, period, 300);
        if (!alive) return;
        // Compat: versões anteriores devolviam só o array de candles.
        const data = Array.isArray(res) ? res : (res?.bars ?? []);
        // Sem `/bar`, o snapshot pode NÃO incluir o candle em formação (bridge antigo).
        // Aí reaplicamos o último preço por cima pra não "voltar" o candle atual a cada
        // poll. Com `/bar`, o candle em formação já vem do agregador da plataforma.
        const t = tickRef.current;
        const fresh = !barsAuthoritativeRef.current && t && Date.now() - t.at < 15000;
        const next = fresh
          ? (applyLiveTick(data, t.price, Date.now() / 1000, pSec) ?? data)
          : data;
        const fit = fitRef.current && next.length > 0;
        paintBars(next, { fit });
        paintVwap(next, { tail: false });
        if (fit) fitRef.current = false;
        const basis = detectVolumeBasis(next, {
          volumeType: res?.volumeType,
          symbolType: res?.symbolType,
          symbol,
        });
        setVolumeBasis((prev) => (prev === basis ? prev : basis));
        setBars(next);
        setError(next.length ? '' : 'Sem candles para este símbolo.');
      } catch (err) {
        if (!alive) return;
        if (!silent) {
          paintBars([], { force: true });
          paintVwap([], { tail: false });
          setBars([]);
        }
        setError(err instanceof Error ? err.message : 'Falha ao carregar o gráfico.');
      } finally {
        if (alive) {
          setLoading(false);
          timer = setTimeout(() => load(true), barsAuthoritativeRef.current ? slowMs : pollMs);
        }
      }
    };
    load(false);
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [adapter, symbol, period, paintBars, paintVwap]);

  useEffect(() => {
    if (!adapter || !symbol) return undefined;
    let alive = true;
    let timer = null;
    let inFlight = false;
    const loop = async () => {
      if (!alive) return;
      // Aba oculta ou pedido em andamento: não empilha chamadas no bridge.
      if (inFlight || (typeof document !== 'undefined' && document.hidden)) {
        timer = setTimeout(loop, 800);
        return;
      }
      inFlight = true;
      try {
        const q = await adapter.getQuote(symbol);
        if (!alive) return;
        if (q) {
          // Mesmo preço do poll anterior → não re-renderiza a tela à toa.
          setLive((prev) => (
            prev && prev.last === q.last && prev.bid === q.bid
            && prev.ask === q.ask && prev.tickSize === q.tickSize
              ? prev
              : q
          ));
          applyTick(q.last ?? q.bid ?? q.ask);
        }
      } catch { /* cotação é opcional */ } finally {
        inFlight = false;
        if (alive) timer = setTimeout(loop, 800);
      }
    };
    loop();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [adapter, symbol, applyTick]);

  // Candle EM FORMAÇÃO do agregador do Quantower (`/bar`, bridge 2.1.6+).
  // É o que resolve a wick: o high/low vem de TODOS os ticks que a plataforma agregou,
  // não de uma amostra do último preço. A resposta tem só 3 candles, então dá pra
  // consultar a cada 250–1200ms sem pesar.
  useEffect(() => {
    if (!adapter || !symbol || typeof adapter.getBar !== 'function') return undefined;
    let alive = true;
    let timer = null;
    let inFlight = false;
    const pSec = periodSeconds(period);
    const fastMs = period === '1m' ? 250
      : period === '5m' ? 400
        : period === '15m' || period === '30m' ? 700 : 1200;

    const loop = async () => {
      if (!alive) return;
      if (inFlight || (typeof document !== 'undefined' && document.hidden)) {
        timer = setTimeout(loop, fastMs);
        return;
      }
      inFlight = true;
      try {
        const res = await adapter.getBar(symbol, period, 3);
        if (!alive || !res || !Array.isArray(res.bars) || res.bars.length === 0) return;
        const merged = mergeBarTail(screenBarsRef.current, res.bars);
        if (merged !== screenBarsRef.current) {
          paintBars(merged, {});
          paintVwap(merged, { tail: true });
        }
        // A plataforma entregou o candle do período ATUAL? Então o OHLC (high/low/close)
        // é dela — o tick não pode inventar wick em cima.
        const base = screenBarsRef.current;
        const last = base[base.length - 1];
        barsAuthoritativeRef.current = typeof res.forming === 'boolean'
          ? res.forming
          : (!!last && last.time === barBucket(Date.now() / 1000, pSec));
      } catch { /* `/bar` é opcional: sem ele o modo antigo continua */ } finally {
        inFlight = false;
        if (alive) timer = setTimeout(loop, fastMs);
      }
    };
    loop();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [adapter, symbol, period, paintBars, paintVwap]);

  useEffect(() => {
    const format = { type: 'price', precision: priceDecimals, minMove: tickSize };
    seriesRef.current?.applyOptions({ priceFormat: format });
    vwapRef.current?.applyOptions({ priceFormat: format });
  }, [priceDecimals, tickSize]);

  // Liga/desliga a VWAP (o valor no botão só aparece com ela ligada).
  useEffect(() => {
    showVwapRef.current = showVwap;
    vwapRef.current?.applyOptions({ visible: showVwap && vwapInfo.hasVolume });
  }, [showVwap, vwapInfo.hasVolume]);

  // Forex → verde neon; resto → teal. A troca de símbolo repinta a linha existente.
  useEffect(() => {
    vwapRef.current?.applyOptions({ color: vwapColor });
  }, [vwapColor]);

  // Posição das linhas SL/TP/entrada: recalculada só por preço (ref), sem recriar o
  // timer a cada tick. Pan/zoom no gráfico também é coberto pelo loop.
  const recalc = useCallback(() => {
    const series = seriesRef.current;
    const chart = chartRef.current;
    const el = wrapRef.current;
    if (!series || !chart || !el) return;
    const y = (v) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) return null;
      const c = series.priceToCoordinate(n);
      return Number.isFinite(c) ? c : null;
    };
    const { sl, tp, entry: e } = levelsRef.current;
    const paneW = Math.max(0, el.clientWidth - chart.priceScale('right').width());
    const next = {
      sl: y(sl),
      tp: y(tp),
      entry: y(e),
      paneW,
    };
    setLines((prev) => (
      prev.sl === next.sl && prev.tp === next.tp && prev.entry === next.entry
      && prev.paneW === next.paneW
        ? prev
        : next
    ));
  }, []);

  useEffect(() => {
    recalc();
    const t = setInterval(recalc, 150);
    return () => clearInterval(t);
  }, [recalc]);

  useEffect(() => {
    if (!pending) return undefined;
    const t = setTimeout(() => setPending(null), 6000);
    return () => clearTimeout(t);
  }, [pending]);

  useEffect(() => {
    if (pendingOrder == null) return undefined;
    if (orderBasePrice > 0 && Math.abs(Number(pendingOrder) - orderBasePrice) < step / 2) {
      setPendingOrder(null);
      return undefined;
    }
    const t = setTimeout(() => setPendingOrder(null), 6000);
    return () => clearTimeout(t);
  }, [pendingOrder, orderBasePrice, step]);

  useEffect(() => {
    setPhantom((p) => {
      if (!p || (!('sl' in p) && !('tp' in p))) return p;
      const n = { ...p };
      if (Number(baseSl) > 0) delete n.sl;
      if (Number(baseTp) > 0) delete n.tp;
      return n;
    });
  }, [baseSl, baseTp]);

  useEffect(() => {
    if (!pending) return;
    setPending((p) => {
      if (!p) return p;
      const n = { ...p };
      if (n.sl != null && Math.abs(Number(baseSl) - n.sl) < step / 2) delete n.sl;
      if (n.tp != null && Math.abs(Number(baseTp) - n.tp) < step / 2) delete n.tp;
      return n.sl == null && n.tp == null ? null : n;
    });
  }, [baseSl, baseTp, step]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const clampLevel = (kind, price) => {
    const ref = isOrder ? Number(displayEntry) : (Number(markPrice) || Number(entry));
    if (!Number.isFinite(ref) || ref <= 0) return price;
    if (kind === 'sl') {
      return long ? Math.min(price, ref - step) : Math.max(price, ref + step);
    }
    return long ? Math.max(price, ref + step) : Math.min(price, ref - step);
  };

  const clampOrderPrice = (price) => {
    const ref = Number(markPrice) || Number(displayEntry);
    if (!Number.isFinite(ref) || ref <= 0) return price;
    if (orderIsStop) {
      return long ? Math.max(price, ref + step) : Math.min(price, ref - step);
    }
    return long ? Math.min(price, ref - step) : Math.max(price, ref + step);
  };

  const createLevel = (kind) => {
    const base = isOrder ? Number(displayEntry) : (Number(markPrice) || Number(entry));
    if (!(base > 0)) return;
    const dist = 30 * step; // 30 ticks (mesmo bracket default do ticket)
    const raw = kind === 'sl'
      ? (long ? base - dist : base + dist)
      : (long ? base + dist : base - dist);
    const price = snapToTick(raw, step);
    if (!Number.isFinite(price)) return;
    setPhantom((p) => ({ ...p, [kind]: price }));
  };

  const shiftBrackets = (oldPrice, newPrice) => {
    const delta = Number(newPrice) - Number(oldPrice);
    if (!Number.isFinite(delta) || delta === 0) return;
    setPending((p) => {
      const n = { ...(p ?? {}) };
      if (Number(slPrice) > 0) n.sl = snapToTick(Number(slPrice) + delta, tickSizeRef.current);
      if (Number(tpPrice) > 0) n.tp = snapToTick(Number(tpPrice) + delta, tickSizeRef.current);
      return n;
    });
  };

  const openEditor = (kind) => {
    const current = kind === 'order' ? displayEntry : kind === 'sl' ? slPrice : tpPrice;
    if (!(Number(current) > 0)) return;
    if (kind === 'order' ? !onSaveOrderPrice : !onSaveLevels) return;
    setDraft(null);
    setEditor({
      kind,
      value: String(current),
      qty: kind === 'order' ? String(order?.remainingQuantity ?? order?.quantity ?? '') : '',
    });
  };

  const confirmEditor = () => {
    if (!editor) return;
    const price = snapToTick(Number(String(editor.value).replace(',', '.')), tickSizeRef.current);
    if (!Number.isFinite(price) || !(price > 0)) return;
    const qty = editor.kind === 'order'
      ? Number(String(editor.qty).replace(',', '.'))
      : null;
    if (editor.kind === 'order' && !(qty > 0)) return;
    if (editor.kind === 'order') {
      setPendingOrder(price);
      shiftBrackets(Number(displayEntry), price);
      onSaveOrderPrice?.(price, qty);
    } else {
      setPending((p) => ({ ...(p ?? {}), [editor.kind]: price }));
      setPhantom((p) => { const n = { ...p }; delete n[editor.kind]; return n; });
      onSaveLevels?.(editor.kind === 'sl' ? { sl: price } : { tp: price });
    }
    setEditor(null);
  };

  // Encerra a sessão de arraste (pointer capture + listeners) sem mexer no estado visual.
  const endDragSession = useCallback(() => {
    const s = dragSessionRef.current;
    if (!s) return;
    dragSessionRef.current = null;
    window.removeEventListener('pointermove', s.onMove);
    window.removeEventListener('pointerup', s.onUp);
    window.removeEventListener('pointercancel', s.onCancel);
    try { s.el?.releasePointerCapture?.(s.pointerId); } catch { /* já liberado */ }
  }, []);

  useEffect(() => () => endDragSession(), [endDragSession]);

  const beginDrag = (kind, e) => {
    if (kind === 'order' ? !onSaveOrderPrice : !onSaveLevels) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const series = seriesRef.current;
    const el = wrapRef.current;
    const start = kind === 'order' ? displayEntry : kind === 'sl' ? slPrice : tpPrice;
    if (!series || !el || !(Number(start) > 0)) return;
    // No celular o dedo treme: exige um deslocamento maior antes de virar arraste,
    // assim um toque simples abre o editor em vez de "quase arrastar".
    const touch = e.pointerType === 'touch' || e.pointerType === 'pen';
    const threshold = touch ? 12 : 4;
    e.preventDefault();
    e.stopPropagation();
    endDragSession();
    const target = e.currentTarget;
    const pointerId = e.pointerId;
    if (pointerId != null && target?.setPointerCapture) {
      try { target.setPointerCapture(pointerId); } catch { /* sem capture, window segue ouvindo */ }
    }
    const startPrice = Number(start);
    const isNew = kind === 'order' ? false : kind === 'sl' ? slNew : tpNew;
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    let last = null;
    let finished = false;

    const priceAt = (clientY) => {
      const rect = el.getBoundingClientRect();
      const raw = series.coordinateToPrice(clientY - rect.top);
      const rounded = snapToTick(raw, tickSizeRef.current);
      if (!Number.isFinite(rounded)) return null;
      return kind === 'order' ? clampOrderPrice(rounded) : clampLevel(kind, rounded);
    };

    const onMove = (ev) => {
      if (ev.pointerId !== pointerId) return;
      if (!moved) {
        if (Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) < threshold) return;
        moved = true;
      }
      const price = priceAt(ev.clientY);
      if (price == null) return;
      last = { kind, price };
      dragRef.current = last;
      setDrag(last);
    };

    const commit = () => {
      const d = last || dragRef.current;
      const finalPrice = d ? Number(d.price) : (isNew ? startPrice : null);
      if (finalPrice == null) return;
      if (!isNew && Math.abs(finalPrice - startPrice) < step / 2) return;
      const next = snapToTick(finalPrice, tickSizeRef.current);
      if (!Number.isFinite(next)) return;
      if (kind === 'order') {
        setPendingOrder(next);
        // Bracket do Quantower é offset em ticks: move SL/TP junto com o preço.
        const delta = next - startPrice;
        setPending((p) => {
          const n = { ...(p ?? {}) };
          if (Number(slPrice) > 0) n.sl = snapToTick(Number(slPrice) + delta, tickSizeRef.current);
          if (Number(tpPrice) > 0) n.tp = snapToTick(Number(tpPrice) + delta, tickSizeRef.current);
          return n;
        });
        onSaveOrderPrice?.(next);
      } else {
        setPending((p) => ({ ...(p ?? {}), [kind]: next }));
        setPhantom((p) => { const n = { ...p }; delete n[kind]; return n; });
        onSaveLevels?.(kind === 'sl' ? { sl: next } : { tp: next });
      }
    };

    const finish = (commitDrag) => {
      if (finished) return;
      finished = true;
      endDragSession();
      dragRef.current = null;
      setDrag(null);
      if (!moved) {
        // Toque (ou clique) sem arraste: abre o editor manual daquela linha.
        openEditor(kind);
        return;
      }
      if (commitDrag) commit();
    };

    const onUp = (ev) => { if (ev.pointerId === pointerId) finish(true); };
    const onCancel = (ev) => { if (ev.pointerId === pointerId) finish(true); };

    dragSessionRef.current = { onMove, onUp, onCancel, el: target, pointerId };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const nudgeEditor = (ticks) => {
    setEditor((s) => {
      if (!s) return s;
      const base = Number(String(s.value).replace(',', '.'));
      if (!Number.isFinite(base)) return s;
      const next = snapToTick(base + ticks * step, tickSizeRef.current);
      return Number.isFinite(next) ? { ...s, value: String(next) } : s;
    });
  };

  const nudgeQty = (delta) => {
    setEditor((s) => {
      if (!s) return s;
      const base = Number(String(s.qty).replace(',', '.')) || 0;
      return { ...s, qty: String(Math.max(0, base + delta)) };
    });
  };

  const sendDraft = async () => {
    const qty = Number(String(orderQty).replace(',', '.'));
    const sl = Number(String(orderSl).replace(',', '.')) || null;
    const tp = Number(String(orderTp).replace(',', '.')) || null;
    if (!draft || !(qty > 0) || !onPlaceOrder) return;
    setSending(true);
    try {
      await onPlaceOrder({ side: orderSide, qty, price: draft.price, sl, tp });
      setDraft(null);
    } finally {
      setSending(false);
    }
  };

  const pnl = Number(position?.netPnl);
  const varPct = (() => {
    if (!(entry > 0) || !Number.isFinite(Number(position?.currentPrice))) return null;
    const dir = long ? 1 : -1;
    return ((Number(position.currentPrice) - entry) / entry) * 100 * dir;
  })();

  // ── Leitura das linhas (como no Quantower): "-$190,00 · 38 tk" ─────────────
  // money = PnL da posição/ordem NAQUELE preço; ticks = distância da entrada.
  const metricsOf = (level) => levelMetrics({
    level,
    entry: Number(displayEntry),
    qty: levelQty,
    long,
    pointValue: symbolPointValue,
    tick: tickSize,
  });
  const infoLine = (level) => {
    const { ticks, money } = metricsOf(level);
    return [
      money != null ? fmtMoney(money) : null,
      ticks != null ? `${ticks} tk` : null,
    ].filter(Boolean).join(' · ');
  };
  // Pedaços da etiqueta (badge) do gráfico, no estilo Quantower da imagem.
  const levelBits = (level) => {
    const { ticks, money } = metricsOf(level);
    return {
      money: money != null ? fmtMoney(money) : null,
      ticks: ticks != null ? `${ticks} tk` : null,
    };
  };
  const slBits = levelBits(slPrice);
  const tpBits = levelBits(tpPrice);
  // Ajuda no toque/hover: deixa claro que o $ é o resultado NO nível e que é bruto.
  const levelTooltip = (level) => {
    const info = infoLine(level);
    return info
      ? `${info} · resultado no nível, bruto (sem corretagem)`
      : 'sem valor do contrato para este símbolo — só a distância em ticks';
  };
  // Na linha da ORDEM, o útil é o bracket: quantos ticks o SL/TP estão do preço.
  const bracketLine = isOrder
    ? [
      Number(slPrice) > 0 ? `SL ${metricsOf(slPrice).ticks ?? '—'} tk` : null,
      Number(tpPrice) > 0 ? `TP ${metricsOf(tpPrice).ticks ?? '—'} tk` : null,
    ].filter(Boolean).join(' · ')
    : '';

  const editorLabel = editor?.kind === 'order'
    ? (orderIsStop ? 'Gatilho da ordem' : 'Preço da ordem')
    : editor?.kind === 'sl' ? 'Stop loss' : 'Take profit';
  const editorTop = (() => {
    if (!editor) return '50%';
    const y = editor.kind === 'order' ? lines.entry : editor.kind === 'sl' ? lines.sl : lines.tp;
    const h = wrapRef.current?.clientHeight || 320;
    const top = Number.isFinite(y) ? y : h / 2;
    return `${Math.max(64, Math.min(top, h - 64))}px`;
  })();

  return (
    <div className="pc-backdrop" role="dialog" aria-modal="true" aria-label={`Gráfico de ${symbol}`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className="pc-panel">
        <div className="pc-head">
          <div className="pc-title">
            <b>{symbol}</b>
            {isOrder && <span className="pc-side pc-order-badge">ordem</span>}
            <span className={`pc-side ${long ? 'pc-long' : 'pc-short'}`}>{position?.side ?? order?.side}</span>
            <span className="pc-muted">{position?.quantity ?? order?.quantity} @ {fmtPrice(displayEntry, priceDecimals)}</span>
            {Number.isFinite(pnl) && (
              <span className={`pc-pnl ${pnl >= 0 ? 'pc-long' : 'pc-short'}`}>{fmtMoney(pnl)}</span>
            )}
            {varPct != null && <span className={`pc-muted ${varPct >= 0 ? 'pc-long' : 'pc-short'}`}>{varPct.toFixed(2)}%</span>}
          </div>
          <div className="pc-head-actions">
            <span className="pc-live">{online ? 'LIVE' : 'offline'}</span>
            <button className="pc-x" onClick={() => onRefresh?.()} title="Atualizar ordens/posições" aria-label="Atualizar ordens e posições"><RefreshCw size={15} /></button>
            <button className="pc-x" onClick={() => onClose?.()} aria-label="Fechar gráfico"><X size={18} /></button>
          </div>
        </div>

        <div className="pc-toolbar">
          {PERIODS.map(([id, label]) => (
            <button key={id} className={`pc-period ${period === id ? 'on' : ''}`} onClick={() => setPeriod(id)}>{label}</button>
          ))}
          <button
            type="button"
            className={`pc-period pc-vwap ${showVwap && vwapInfo.hasVolume ? 'on' : ''}${volumeBasis === 'tick' ? ' pc-vwap-tick' : ''}`}
            onClick={() => setShowVwap((v) => !v)}
            disabled={!vwapInfo.hasVolume}
            aria-pressed={showVwap && vwapInfo.hasVolume}
            title={vwapInfo.hasVolume
              ? `VWAP: média do preço ponderada pelo volume, ancorada no início da sessão (detecta a pausa do pregão) · ${vwapBasisLabel}`
              : 'VWAP indisponível: este símbolo/feed não envia volume nos candles'}
          >
            <span className="pc-vwap-dot" aria-hidden="true" />
            VWAP{!vwapInfo.hasVolume
              ? ' n/d'
              : showVwap && vwapInfo.value != null ? ` ${fmtPrice(vwapInfo.value, priceDecimals)}` : ''}
          </button>
          {slPrice == null && <button className="pc-period pc-add pc-add-sl" onClick={() => createLevel('sl')}>+ SL</button>}
          {tpPrice == null && <button className="pc-period pc-add pc-add-tp" onClick={() => createLevel('tp')}>+ TP</button>}
          <div className="pc-chips">
            {isOrder && onSaveOrderPrice && lines.entry != null && (
              <button className="pc-chip pc-chip-order" onClick={() => openEditor('order')} title="Editar preço/quantidade da ordem" aria-label={`Editar ordem de ${fmtPrice(displayEntry, priceDecimals)}`}>
                <Pencil size={11} /> {fmtPrice(displayEntry, priceDecimals)}
              </button>
            )}
            {slPrice != null && onSaveLevels && (
              <button className="pc-chip pc-chip-sl" onClick={() => openEditor('sl')} title={`Editar stop loss${infoLine(slPrice) ? ` (${infoLine(slPrice)})` : ''}`} aria-label={`Editar stop loss de ${fmtPrice(slPrice, priceDecimals)}${infoLine(slPrice) ? `, ${infoLine(slPrice)}` : ''}`}>
                <Pencil size={11} /> SL {fmtPrice(slPrice, priceDecimals)}
              </button>
            )}
            {tpPrice != null && onSaveLevels && (
              <button className="pc-chip pc-chip-tp" onClick={() => openEditor('tp')} title={`Editar take profit${infoLine(tpPrice) ? ` (${infoLine(tpPrice)})` : ''}`} aria-label={`Editar take profit de ${fmtPrice(tpPrice, priceDecimals)}${infoLine(tpPrice) ? `, ${infoLine(tpPrice)}` : ''}`}>
                <Pencil size={11} /> TP {fmtPrice(tpPrice, priceDecimals)}
              </button>
            )}
          </div>
          <span className="pc-hint"><SlidersHorizontal size={12} /> toque p/ editar · arraste p/ mover</span>
        </div>

        <div className="pc-chart" ref={wrapRef}>
          <div className="pc-lines">
            {lines.entry != null && (
              isOrder ? (
                <div
                  className="pc-level pc-level-order"
                  style={{ top: lines.entry, width: lines.paneW }}
                  onPointerDown={(e) => beginDrag('order', e)}
                  role="slider"
                  aria-label={`Preço da ordem ${fmtPrice(displayEntry, priceDecimals)}`}
                  aria-valuenow={Number(displayEntry) || 0}
                  tabIndex={0}
                  title={`${fmtPrice(displayEntry, priceDecimals)} · arraste pra mover (SL/TP acompanham)${bracketLine ? ` · ${bracketLine}` : ''}`}
                >
                  <span className="pc-level-tag">
                    <b>qtd</b>
                    <span className="pc-level-sub">{fmtQty(levelQty)}</span>
                  </span>
                  <span className="pc-level-price">{fmtPrice(displayEntry, priceDecimals)}</span>
                </div>
              ) : (
                <div className="pc-guide pc-guide-entry" style={{ top: lines.entry, width: lines.paneW }}>
                  <span className="pc-level-tag">
                    <b>entrada</b>
                  </span>
                  <span className="pc-level-price">{fmtPrice(displayEntry, priceDecimals)}</span>
                </div>
              )
            )}
            {lines.tp != null && (
              <div
                className={`pc-level pc-level-tp${tpNew ? ' pc-level-new' : ''}`}
                style={{ top: lines.tp, width: lines.paneW }}
                onPointerDown={(e) => beginDrag('tp', e)}
                role="slider"
                aria-label={`Take profit ${fmtPrice(tpPrice, priceDecimals)}`}
                aria-valuenow={Number(tpPrice) || 0}
                tabIndex={0}
                title={levelTooltip(tpPrice)}
              >
                <span className="pc-level-tag">
                  <b>TP</b>
                  {tpBits.money && <span className="pc-level-sub">{tpBits.money}</span>}
                  {tpBits.ticks && <span className="pc-level-sub">{tpBits.ticks}</span>}
                </span>
                <span className="pc-level-price">{fmtPrice(tpPrice, priceDecimals)}</span>
              </div>
            )}
            {lines.sl != null && (
              <div
                className={`pc-level pc-level-sl${slNew ? ' pc-level-new' : ''}`}
                style={{ top: lines.sl, width: lines.paneW }}
                onPointerDown={(e) => beginDrag('sl', e)}
                role="slider"
                aria-label={`Stop loss ${fmtPrice(slPrice, priceDecimals)}`}
                aria-valuenow={Number(slPrice) || 0}
                tabIndex={0}
                title={levelTooltip(slPrice)}
              >
                <span className="pc-level-tag">
                  <b>SL</b>
                  {slBits.money && <span className="pc-level-sub">{slBits.money}</span>}
                  {slBits.ticks && <span className="pc-level-sub">{slBits.ticks}</span>}
                </span>
                <span className="pc-level-price">{fmtPrice(slPrice, priceDecimals)}</span>
              </div>
            )}
            {/* Marca na RÉGUA de preço (barra vertical da direita), como no Quantower. */}
            {lines.entry != null && (
              <div className={`pc-axis ${isOrder ? 'pc-axis-order' : 'pc-axis-entry'}`} style={{ top: lines.entry, left: lines.paneW }}>
                {fmtPrice(displayEntry, priceDecimals)}
              </div>
            )}
            {lines.tp != null && (
              <div className="pc-axis pc-axis-tp" style={{ top: lines.tp, left: lines.paneW }}>
                {fmtPrice(tpPrice, priceDecimals)}
              </div>
            )}
            {lines.sl != null && (
              <div className="pc-axis pc-axis-sl" style={{ top: lines.sl, left: lines.paneW }}>
                {fmtPrice(slPrice, priceDecimals)}
              </div>
            )}
          </div>
          {editor && (
            <>
              <div className="pc-edit-backdrop" onPointerDown={() => setEditor(null)} />
              <div
                className="pc-editor"
                role="dialog"
                aria-modal="true"
                aria-label={editorLabel}
                ref={editorRef}
                style={{ top: editorTop }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <div className="pc-editor-head">
                  <span>{editorLabel}</span>
                  <button className="pc-editor-x" onClick={() => setEditor(null)} aria-label="Cancelar edição"><X size={14} /></button>
                </div>
                {editor.kind === 'order' && (
                  <div className="pc-editor-field">
                    <span>Quantidade</span>
                    <div className="pc-stepper">
                      <button type="button" className="pc-step" onClick={() => nudgeQty(-1)} aria-label="Diminuir quantidade">−</button>
                      <input
                        className="pc-input pc-editor-input"
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.01"
                        value={editor.qty ?? ''}
                        onChange={(e) => setEditor((s) => ({ ...s, qty: e.target.value }))}
                        onFocus={(e) => e.target.select()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') confirmEditor();
                          if (e.key === 'Escape') setEditor(null);
                        }}
                        aria-label="Quantidade da ordem"
                      />
                      <button type="button" className="pc-step" onClick={() => nudgeQty(1)} aria-label="Aumentar quantidade">+</button>
                    </div>
                  </div>
                )}
                <div className="pc-editor-field">
                  <span>{editor.kind === 'order' ? (orderIsStop ? 'Gatilho' : 'Preço') : 'Preço'}</span>
                  <input
                    className="pc-input pc-editor-input"
                    type="number"
                    inputMode="decimal"
                    step="0.00001"
                    autoFocus
                    value={editor.value}
                    onChange={(e) => setEditor((s) => ({ ...s, value: e.target.value }))}
                    onFocus={(e) => e.target.select()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') confirmEditor();
                      if (e.key === 'Escape') setEditor(null);
                    }}
                    aria-label={editorLabel}
                  />
                  <div className="pc-nudge">
                    <button type="button" onClick={() => nudgeEditor(-10)} aria-label="Diminuir 10 ticks">−10</button>
                    <button type="button" onClick={() => nudgeEditor(-1)} aria-label="Diminuir 1 tick">−1</button>
                    <button type="button" onClick={() => nudgeEditor(1)} aria-label="Aumentar 1 tick">+1</button>
                    <button type="button" onClick={() => nudgeEditor(10)} aria-label="Aumentar 10 ticks">+10</button>
                  </div>
                </div>
                <div className="pc-editor-actions">
                  <button className="pc-send" onClick={confirmEditor}>Salvar</button>
                  <button className="pc-editor-cancel" onClick={() => setEditor(null)}>Cancelar</button>
                </div>
              </div>
            </>
          )}
          {!loading && (error || bars.length === 0) && (
            <div className="pc-empty">
              {error || 'Sem dados de gráfico.'}
              <small>Atualize o bridge (2.1.3+) para liberar o endpoint /history.</small>
            </div>
          )}
          {loading && bars.length === 0 && <div className="pc-empty">Carregando candles…</div>}
        </div>

        {draft && (
          <div className="pc-orderbar">
            <span className="pc-orderprice">Limit @ <b>{fmtPrice(draft.price, priceDecimals)}</b></span>
            <select className="pc-input" value={orderSide} onChange={(e) => setOrderSide(e.target.value)} aria-label="Lado da ordem">
              <option value="buy">Compra</option>
              <option value="sell">Venda</option>
            </select>
            <input className="pc-input pc-qty" type="number" min="0" step="1" value={orderQty} onChange={(e) => setOrderQty(e.target.value)} aria-label="Quantidade" />
            <input className="pc-input pc-bracket" type="number" step="0.00001" placeholder="SL (OCO)" value={orderSl} onChange={(e) => setOrderSl(e.target.value)} aria-label="Stop loss da ordem (OCO)" />
            <input className="pc-input pc-bracket" type="number" step="0.00001" placeholder="TP (OCO)" value={orderTp} onChange={(e) => setOrderTp(e.target.value)} aria-label="Take profit da ordem (OCO)" />
            <span className="pc-oco">OCO</span>
            <button className="pc-send" onClick={sendDraft} disabled={sending || !online}>
              <Send size={13} /> Enviar
            </button>
            <button className="pc-x" onClick={() => setDraft(null)} aria-label="Cancelar ordem"><X size={15} /></button>
          </div>
        )}
      </div>
      <style>{PC_CSS}</style>
    </div>
  );
}

const PC_CSS = `
.pc-backdrop { position: fixed; inset: 0; z-index: 1200; display: flex; align-items: center; justify-content: center; padding: 18px; background: rgba(0,0,0,0.66); backdrop-filter: blur(3px); }
.pc-panel { width: min(1040px, 100%); height: min(88vh, 760px); display: flex; flex-direction: column; background: #0f131b; border: 1px solid rgba(255,255,255,0.12); border-radius: 16px; overflow: hidden; box-shadow: 0 24px 70px rgba(0,0,0,0.55); }
.pc-head { display: flex; align-items: center; gap: 12px; padding: 12px 14px; border-bottom: 1px solid rgba(255,255,255,0.08); }
.pc-title { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 13px; min-width: 0; }
.pc-title b { font-size: 15px; letter-spacing: 0.3px; }
.pc-side { font-size: 10px; font-weight: 800; text-transform: uppercase; padding: 2px 7px; border-radius: 999px; border: 1px solid currentColor; }
.pc-order-badge { color: #e1b12c; border-color: rgba(225,177,44,0.55); }
.pc-long { color: #2ecc71; }
.pc-short { color: #ff6b5b; }
.pc-muted { color: var(--muted, #a1a7b3); font-size: 12px; font-variant-numeric: tabular-nums; }
.pc-pnl { font-weight: 700; font-variant-numeric: tabular-nums; }
.pc-head-actions { margin-left: auto; display: flex; align-items: center; gap: 8px; }
.pc-live { font-size: 9px; font-weight: 800; letter-spacing: 0.5px; padding: 2px 7px; border-radius: 999px; background: rgba(46,204,113,0.12); color: #2ecc71; border: 1px solid rgba(46,204,113,0.4); }
.pc-x { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.12); background: rgba(255,255,255,0.05); color: var(--text, #e7eaf0); cursor: pointer; }
.pc-x:hover { filter: brightness(1.15); }
.pc-toolbar { display: flex; align-items: center; gap: 4px; padding: 8px 12px; border-bottom: 1px solid rgba(255,255,255,0.06); flex-wrap: wrap; }
.pc-period { padding: 4px 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.04); color: var(--text, #e7eaf0); font-size: 11px; font-weight: 700; cursor: pointer; }
.pc-period.on { background: linear-gradient(135deg, #7c5cff, #6d4df2); border-color: transparent; color: #fff; }
.pc-add { font-weight: 800; }
.pc-vwap { display: inline-flex; align-items: center; gap: 5px; font-variant-numeric: tabular-nums; }
.pc-vwap:disabled { opacity: 0.4; cursor: not-allowed; }
.pc-vwap-dot { width: 12px; height: 2px; border-radius: 2px; background: #2dd4bf; flex: 0 0 auto; }
.pc-vwap.on { background: rgba(45,212,191,0.14); border-color: rgba(45,212,191,0.55); color: #8ff5e6; }
.pc-vwap-tick .pc-vwap-dot { background: #39ff14; }
.pc-vwap-tick.on { background: rgba(57,255,20,0.12); border-color: rgba(57,255,20,0.6); color: #c9ffb3; }
.pc-add-sl { color: #ff8b84; border-color: rgba(231,76,60,0.45); }
.pc-add-tp { color: #7bed9f; border-color: rgba(46,204,113,0.45); }
.pc-chips { margin-left: auto; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.pc-chip { display: inline-flex; align-items: center; gap: 4px; min-height: 28px; padding: 3px 9px; border-radius: 8px; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.16); color: var(--text, #e7eaf0); font-size: 11px; font-weight: 800; font-variant-numeric: tabular-nums; white-space: nowrap; cursor: pointer; }
.pc-chip:active { filter: brightness(1.2); }
.pc-chip-order { color: #fff3c4; border-color: rgba(225,177,44,0.55); background: rgba(225,177,44,0.14); }
.pc-chip-sl { color: #ffd7d4; border-color: rgba(231,76,60,0.55); background: rgba(231,76,60,0.13); }
.pc-chip-tp { color: #c9ffdf; border-color: rgba(46,204,113,0.55); background: rgba(46,204,113,0.12); }
.pc-hint { margin-left: 10px; display: inline-flex; align-items: center; gap: 5px; color: var(--muted, #a1a7b3); font-size: 10px; }
.pc-stepper { display: flex; align-items: center; gap: 6px; }
.pc-step { flex: 0 0 auto; width: 40px; height: 38px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.06); color: var(--text, #e7eaf0); font-size: 17px; font-weight: 700; cursor: pointer; }
.pc-nudge { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; margin-top: 2px; }
.pc-nudge button { min-height: 34px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.12); background: rgba(255,255,255,0.05); color: var(--text, #e7eaf0); font-size: 12px; font-weight: 700; cursor: pointer; font-variant-numeric: tabular-nums; }
.pc-chart { position: relative; flex: 1; min-height: 240px; }
.pc-lines { position: absolute; inset: 0; pointer-events: none; overflow: hidden; z-index: 3; }
/* Entrada do trade: linha tracejada + etiqueta discreta na esquerda. */
.pc-guide { position: absolute; left: 0; height: 18px; margin-top: -9px; display: flex; align-items: center; gap: 6px; padding-left: 10px; }
.pc-guide::before { content: ''; position: absolute; left: 0; right: 0; top: 50%; border-top: 1px dashed rgba(180,180,180,0.6); }
.pc-level { position: absolute; left: 0; height: 18px; margin-top: -9px; display: flex; align-items: center; gap: 6px; padding-left: 10px; pointer-events: auto; cursor: ns-resize; touch-action: none; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
.pc-level:focus-visible { outline: 2px solid rgba(124,92,255,0.9); outline-offset: 2px; }
.pc-level::before { content: ''; position: absolute; left: 0; right: 0; top: 50%; height: 1px; transform: translateY(-50%); }
.pc-level-sl::before { background: rgba(255,90,100,0.95); box-shadow: 0 0 8px rgba(231,76,60,0.5); }
.pc-level-tp::before { background: rgba(80,220,140,0.95); box-shadow: 0 0 8px rgba(46,204,113,0.5); }
.pc-level-order::before { background: rgba(240,190,60,0.95); box-shadow: 0 0 8px rgba(225,177,44,0.5); }
/* Etiqueta (badge) + pílula de preço, coladas uma na outra, na ESQUERDA do painel. */
.pc-level-tag { position: static; display: inline-flex; align-items: baseline; gap: 9px; font-size: 10px; font-weight: 800; padding: 2px 8px; border-radius: 5px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.pc-level-tag b { font-weight: 900; letter-spacing: 0.3px; }
.pc-level-sub { display: inline; font-size: 9.5px; font-weight: 700; font-style: normal; opacity: 0.95; letter-spacing: 0.1px; }
.pc-level-price { display: inline-flex; align-items: center; padding: 2px 6px; border-radius: 5px; background: rgba(15,19,27,0.92); border: 1px solid rgba(255,255,255,0.16); color: var(--text, #e7eaf0); font-size: 10px; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
.pc-level-sl .pc-level-tag { color: #fff; background: rgba(214,57,57,0.88); border: 1px solid rgba(255,90,100,0.85); }
.pc-level-tp .pc-level-tag { color: #04210f; background: rgba(46,204,113,0.88); border: 1px solid rgba(80,220,140,0.9); }
.pc-level-order .pc-level-tag { color: #241a00; background: rgba(230,183,48,0.9); border: 1px solid rgba(240,200,80,0.9); }
.pc-guide .pc-level-tag { color: #fff; background: rgba(104,113,130,0.72); border: 1px solid rgba(255,255,255,0.18); }
/* Marca na RÉGUA de preço (barra vertical da direita), como no Quantower. */
.pc-axis { position: absolute; right: 0; display: flex; align-items: center; justify-content: center; height: 16px; transform: translateY(-50%); z-index: 2; pointer-events: none; overflow: hidden; white-space: nowrap; padding: 0 4px; border-radius: 3px 0 0 3px; font-size: 10px; font-weight: 800; font-variant-numeric: tabular-nums; }
.pc-axis-sl { background: rgba(231,76,60,0.94); color: #fff; }
.pc-axis-tp { background: rgba(46,204,113,0.94); color: #06210f; }
.pc-axis-entry { background: rgba(104,113,130,0.94); color: #fff; }
.pc-axis-order { background: rgba(230,183,48,0.94); color: #241a00; }
.pc-level-new { opacity: 0.9; }
.pc-level-new .pc-level-tag { border-style: dashed; animation: pc-pulse 1.4s ease-in-out infinite; }
@keyframes pc-pulse { 0%,100% { opacity: 0.65; } 50% { opacity: 1; } }
.pc-empty { position: absolute; inset: 0; z-index: 6; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; text-align: center; padding: 24px; color: var(--muted, #a1a7b3); font-size: 12px; pointer-events: none; background: rgba(15,19,27,0.72); }
.pc-empty small { font-size: 10px; opacity: 0.8; }
.pc-orderbar { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-top: 1px solid rgba(255,255,255,0.08); background: rgba(124,92,255,0.06); }
.pc-orderprice { font-size: 12px; color: var(--muted, #a1a7b3); }
.pc-orderprice b { color: var(--text, #e7eaf0); font-variant-numeric: tabular-nums; }
.pc-input { background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.12); border-radius: 8px; color: var(--text, #e7eaf0); font-size: 12px; padding: 7px 8px; min-height: 34px; font-family: inherit; }
.pc-qty { width: 82px; }
.pc-bracket { width: 104px; }
.pc-oco { font-size: 9px; font-weight: 800; letter-spacing: 0.4px; color: #e1b12c; border: 1px solid rgba(225,177,44,0.5); border-radius: 999px; padding: 2px 6px; }
.pc-send { display: inline-flex; align-items: center; gap: 5px; min-height: 34px; padding: 6px 12px; border-radius: 8px; border: 0; background: linear-gradient(135deg, #7c5cff, #6d4df2); color: #fff; font-size: 12px; font-weight: 700; cursor: pointer; }
.pc-send:disabled { opacity: 0.5; cursor: not-allowed; }
.pc-edit-backdrop { position: absolute; inset: 0; z-index: 8; background: rgba(0,0,0,0.22); }
.pc-editor { position: absolute; left: 50%; transform: translate(-50%, -50%); z-index: 9; width: min(300px, 92%); display: flex; flex-direction: column; gap: 8px; padding: 12px; border-radius: 12px; background: #161b25; border: 1px solid rgba(255,255,255,0.16); box-shadow: 0 14px 34px rgba(0,0,0,0.55); }
.pc-editor-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.4px; color: var(--muted, #a1a7b3); }
.pc-editor-x { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 7px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.04); color: var(--text, #e7eaf0); cursor: pointer; }
.pc-editor-field { display: flex; flex-direction: column; gap: 4px; font-size: 9px; text-transform: uppercase; letter-spacing: 0.3px; color: var(--muted, #a1a7b3); }
.pc-editor-input { width: 100%; font-size: 15px; font-weight: 700; text-align: right; font-variant-numeric: tabular-nums; }
.pc-editor-actions { display: flex; justify-content: flex-end; gap: 6px; }
.pc-editor-cancel { min-height: 34px; padding: 6px 12px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.12); background: rgba(255,255,255,0.04); color: var(--text, #e7eaf0); font-size: 12px; font-weight: 600; cursor: pointer; }
@media (pointer: coarse) {
  /* Alvo de toque maior: a linha continua 1px, mas a área arrastável vira 44px. */
  .pc-level { height: 44px; margin-top: -22px; }
  .pc-guide { height: 44px; margin-top: -22px; }
  .pc-level::before { height: 2px; }
  .pc-level-tag { font-size: 11px; padding: 4px 8px; }
  .pc-level-price { font-size: 11px; padding: 4px 7px; }
  .pc-axis { height: 18px; font-size: 11px; }
  .pc-chip { min-height: 34px; padding: 5px 11px; font-size: 12px; }
  .pc-nudge button, .pc-step { min-height: 44px; }
}
@media (max-width: 640px) {
  .pc-backdrop { padding: 0; }
  .pc-panel { width: 100%; height: 100%; border-radius: 0; }
  .pc-hint { margin-left: 0; width: 100%; }
  /* Teclado do celular cobre a metade de baixo: editor fica no topo do gráfico. */
  .pc-editor { top: 8px !important; left: 50%; transform: translateX(-50%); width: calc(100% - 24px); max-height: calc(100% - 16px); overflow-y: auto; }
  .pc-editor-input { font-size: 16px; }
  .pc-step { width: 44px; height: 44px; }
  .pc-nudge button { min-height: 44px; }
}
`;
