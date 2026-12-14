// Gráfico ao vivo: conversão de tempo do bridge, tick no candle em formação, diff de
// barras (update vs setData) e métricas de SL/TP (ticks + dinheiro).
import { describe, it, expect } from 'vitest';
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
  normalizeBarTimes,
  periodSeconds,
  snapToTick,
  vwapDayOffset,
  vwapSeries,
  type ChartBar,
} from '../liveChart';

const bar = (time: number, o: number, h: number, l: number, c: number): ChartBar => ({
  time, open: o, high: h, low: l, close: c, volume: 10,
});

describe('periodSeconds / barBucket', () => {
  it('mapeia os períodos do gráfico', () => {
    expect(periodSeconds('1m')).toBe(60);
    expect(periodSeconds('15m')).toBe(900);
    expect(periodSeconds('1d')).toBe(86400);
    expect(periodSeconds('???')).toBe(300);
  });

  it('alinha o bucket no início do período', () => {
    expect(barBucket(1_000_030, 60)).toBe(1_000_020);
    expect(barBucket(1_000_030, 300)).toBe(999_900);
  });
});

describe('normalizeBarTimes (bridge manda TimeRight = FIM do candle)', () => {
  it('desloca pro início quando a última barra vem no futuro', () => {
    const now = 1_000_000;
    const bars = [bar(999_960, 1, 2, 1, 2), bar(1_000_020, 2, 3, 2, 3)];
    const out = normalizeBarTimes(bars, 60, now);
    expect(out.map((b) => b.time)).toEqual([999_900, 999_960]);
  });

  it('não mexe quando já está no início do período', () => {
    const now = 1_000_030;
    const bars = [bar(999_900, 1, 2, 1, 2), bar(999_960, 2, 3, 2, 3)];
    expect(normalizeBarTimes(bars, 60, now)).toBe(bars);
  });

  it('desloca 1 dia no diário', () => {
    const day = 86_400;
    const now = 1_000_000;
    const bars = [bar(day * 11, 1, 1, 1, 1), bar(day * 12, 2, 2, 2, 2)];
    const out = normalizeBarTimes(bars, day, now);
    expect(out[out.length - 1].time).toBe(day * 11);
  });
});

describe('applyLiveTick (candle em formação acompanha o preço)', () => {
  const base = [bar(999_900, 10, 12, 9, 11), bar(999_960, 11, 12, 10, 11)];

  it('atualiza close/high/low do último candle', () => {
    const out = applyLiveTick(base, 13, 1_000_010, 60);
    expect(out).not.toBeNull();
    expect(out![1]).toMatchObject({ open: 11, high: 13, low: 10, close: 13 });
    expect(out![0]).toBe(base[0]); // candles fechados não são tocados
  });

  it('abre o low quando o preço cai', () => {
    const out = applyLiveTick(base, 9.5, 1_000_010, 60);
    expect(out![1]).toMatchObject({ high: 12, low: 9.5, close: 9.5 });
  });

  it('nada mudou → null (sem redraw)', () => {
    expect(applyLiveTick(base, 11, 1_000_010, 60)).toBeNull();
  });

  it('abre o candle em formação quando o bridge só devolveu candles fechados', () => {
    const out = applyLiveTick(base, 12, 1_000_080, 60);
    expect(out).not.toBeNull();
    expect(out![out!.length - 1]).toEqual({
      time: 1_000_080, open: 11, high: 12, low: 11, close: 12, volume: 0,
    });
  });

  it('gap longo (mercado fechado) → não cria candle fantasma', () => {
    expect(applyLiveTick(base, 12, 1_000_080 + 600, 60)).toBeNull();
  });

  it('diário/4h não inventa candle (alinhamento é o do pregão)', () => {
    const day = 86_400;
    const daily = [bar(day * 20_000, 10, 12, 9, 11)];
    expect(applyLiveTick(daily, 12, day * 20_000 + day, day)).toBeNull();
    const h4 = [bar(1_000_000, 10, 12, 9, 11)];
    expect(applyLiveTick(h4, 12, 1_000_000 + 14_400, 14_400)).toBeNull();
  });

  it('preço inválido → null', () => {
    expect(applyLiveTick(base, 0, 1_000_010, 60)).toBeNull();
    expect(applyLiveTick([], 10, 1_000_010, 60)).toBeNull();
  });
});

describe('barsPatch (só redesenha o que mudou)', () => {
  const a = bar(1, 1, 2, 1, 2);
  const b = bar(2, 2, 3, 2, 3);
  const c = bar(3, 3, 4, 3, 4);

  it('igual → nenhum update', () => {
    expect(barsPatch([a, b], [a, b])).toEqual({ reset: false, updates: [] });
  });

  it('último candle mudou → update do último', () => {
    const b2 = { ...b, close: 3.5, high: 3.5 };
    const patch = barsPatch([a, b], [a, b2]);
    expect(patch.reset).toBe(false);
    expect(patch.updates).toEqual([b2]);
  });

  it('candle novo no fim → update só dele', () => {
    const patch = barsPatch([a, b], [a, b, c]);
    expect(patch.reset).toBe(false);
    expect(patch.updates).toEqual([c]);
  });

  it('correção em candle fechado → reset (setData)', () => {
    const a2 = { ...a, close: 9 };
    expect(barsPatch([a, b], [a2, b]).reset).toBe(true);
  });

  it('snapshot mais velho → reset', () => {
    expect(barsPatch([a, b], [a]).reset).toBe(true);
  });

  it('entrou barra anterior à janela → reset', () => {
    const z = bar(0, 0, 1, 0, 1);
    expect(barsPatch([b, c], [z, b, c]).reset).toBe(true);
  });

  it('lista vazia → reset', () => {
    expect(barsPatch([], [a]).reset).toBe(true);
    expect(barsPatch([a], []).reset).toBe(true);
  });
});

describe('snapToTick / decimalsOf', () => {
  it('encaixa no tick do instrumento', () => {
    expect(snapToTick(18_345.13, 0.25)).toBe(18_345.25);
    expect(snapToTick(1.23456, 0.00001)).toBe(1.23456);
    expect(snapToTick(10, 0)).toBe(10);
  });

  it('deriva as casas do tick', () => {
    expect(decimalsOf(0.25)).toBe(2);
    expect(decimalsOf(0.01)).toBe(2);
    expect(decimalsOf(0.00001)).toBe(5);
    expect(decimalsOf(1)).toBe(0);
  });
});

describe('levelMetrics (ticks + dinheiro no nível)', () => {
  const base = { entry: 18_000, qty: 2, pointValue: 5, tick: 0.25 };

  it('SL de um long: ticks e prejuízo', () => {
    const m = levelMetrics({ ...base, long: true, level: 17_990 });
    expect(m.ticks).toBe(40); // 10 / 0.25
    expect(m.money).toBe(-100); // -10 * 2 * 5
  });

  it('TP de um long: lucro', () => {
    const m = levelMetrics({ ...base, long: true, level: 18_010 });
    expect(m.ticks).toBe(40);
    expect(m.money).toBe(100);
  });

  it('short inverte o sinal', () => {
    const m = levelMetrics({ ...base, long: false, level: 17_990 });
    expect(m.money).toBe(100);
  });

  it('sem valor do ponto → dinheiro null, ticks continuam', () => {
    const m = levelMetrics({ ...base, pointValue: null, long: true, level: 17_990 });
    expect(m.ticks).toBe(40);
    expect(m.money).toBeNull();
  });

  it('sem tick/entrada → ticks null', () => {
    expect(levelMetrics({ level: 10, entry: 0, qty: 1, long: true, tick: 0.25 }).ticks).toBeNull();
  });
});

describe('inferPointValue', () => {
  it('deriva o valor do ponto do PnL da plataforma', () => {
    // +10 pontos × 2 contratos × 5 = 100
    expect(inferPointValue({
      entry: 100, current: 110, qty: 2, long: true, grossPnl: 100,
    })).toBe(5);
  });

  it('respeita o multiplier explícito', () => {
    expect(inferPointValue({ multiplier: 2, grossPnl: 999 })).toBe(2);
  });

  it('sem movimento/PnL → null', () => {
    expect(inferPointValue({ entry: 100, current: 100, qty: 1, grossPnl: 0 })).toBeNull();
  });
});

describe('mergeBarTail (candles quentes do /bar)', () => {
  const barT = (time: number, close: number, high = close + 1, low = close - 1): ChartBar => ({
    time, open: close, high, low, close, volume: 5, ticks: 5,
  });

  it('substitui o candle em formação quando o OHLC muda', () => {
    const prev = [barT(60, 10), barT(120, 11)];
    const out = mergeBarTail(prev, [barT(120, 12, 13, 9)]);
    expect(out).toHaveLength(2);
    expect(out[1].close).toBe(12);
    expect(out[1].high).toBe(13);
  });

  it('acrescenta candle novo no fim (abertura do período)', () => {
    const prev = [barT(60, 10)];
    const out = mergeBarTail(prev, [barT(120, 11), barT(180, 12)]);
    expect(out.map((b) => b.time)).toEqual([60, 120, 180]);
  });

  it('ignora barra mais velha que a janela (quem manda é o /history)', () => {
    const prev = [barT(60, 10), barT(120, 11)];
    expect(mergeBarTail(prev, [barT(0, 9)])).toBe(prev);
  });

  it('nada mudou → mesma referência (sem redraw)', () => {
    const prev = [barT(60, 10), barT(120, 11)];
    expect(mergeBarTail(prev, [{ ...prev[1] }])).toBe(prev);
  });

  it('lista vazia à esquerda começa pela cauda', () => {
    const tail = [barT(60, 10)];
    expect(mergeBarTail([], tail)).toEqual(tail);
  });
});

describe('VWAP (média ponderada por volume)', () => {
  const vol = (time: number, h: number, l: number, c: number, volume: number): ChartBar => ({
    time, open: c, high: h, low: l, close: c, volume,
  });

  it('acumula preço típico (H+L+C)/3 ponderado pelo volume', () => {
    const bars = [vol(0, 3, 1, 2, 10), vol(60, 4, 2, 3, 10)];
    const { points, hasVolume } = vwapSeries(bars, 60);
    expect(hasVolume).toBe(true);
    // barra 1: TP=2 · barra 2: (2*10 + 3*10)/20 = 2,5
    expect(points.map((p) => p.value)).toEqual([2, 2.5]);
  });

  it('barra sem volume não desloca a média', () => {
    const bars = [vol(0, 3, 1, 2, 10), vol(60, 10, 10, 10, 0), vol(120, 3, 1, 2, 10)];
    const { points } = vwapSeries(bars, 60);
    expect(points[0].value).toBe(2);
    expect(points[1].value).toBe(2); // preço típico 10 com volume 0 não conta
    expect(points[2].value).toBe(2);
  });

  it('feito sem volume (feed sem volume) → hasVolume false', () => {
    const bars = [vol(0, 3, 1, 2, 0), vol(60, 4, 2, 3, 0)];
    const { points, hasVolume } = vwapSeries(bars, 60);
    expect(hasVolume).toBe(false);
    expect(points.every((p) => p.value == null)).toBe(true);
  });

  it('detecta o início do pregão pela pausa dos candles', () => {
    // 23:00 e 23:01 e depois 01:00 (pausa de ~2h) → pregão começa 01:00 UTC
    const bars = [vol(82_800, 1, 1, 1, 5), vol(82_860, 1, 1, 1, 5), vol(90_000, 1, 1, 1, 5)];
    expect(vwapDayOffset(bars, 60)).toBe(3_600);
  });

  it('sem pausa (cripto 24h) ancora em 00:00 UTC', () => {
    expect(vwapDayOffset([vol(0, 1, 1, 1, 5), vol(60, 1, 1, 1, 5)], 60)).toBe(0);
  });

  it('quebra a linha na virada de sessão (define ponto sem valor)', () => {
    const bars = [
      vol(0, 3, 1, 2, 10),
      vol(60, 3, 1, 2, 10),
      vol(86_400 + 3_600, 3, 1, 2, 10), // dia seguinte, sessão nova
      vol(86_400 + 3_660, 4, 2, 3, 10),
    ];
    const { points } = vwapSeries(bars, 60);
    expect(points[2]).toEqual({ time: 86_400 + 3_600 }); // whitespace
    expect(points[3].value).toBeCloseTo(2.5, 8);
  });

  it('diário acumula a janela inteira (não reinicia a cada candle)', () => {
    const day = 86_400;
    const bars = [vol(day * 10, 3, 1, 2, 10), vol(day * 11, 5, 3, 4, 10)];
    const { points } = vwapSeries(bars, day);
    expect(points).toHaveLength(2);
    expect(points[1].value).toBeCloseTo((2 * 10 + 4 * 10) / 20, 8);
  });

  it('último valor ignora pontos de quebra', () => {
    expect(lastVwapValue([
      { time: 1, value: 10 },
      { time: 2, value: 12 },
      { time: 3 },
    ])).toBe(12);
    expect(lastVwapValue([{ time: 1 }])).toBeNull();
  });
});

describe('isForexSymbol (VWAP de forex = verde neon)', () => {
  it('reconhece pares de moedas e notações de corretora', () => {
    for (const s of ['EURUSD', 'GBPJPY', 'EUR/USD', 'eurusd.a', 'EURUSD-ECN', 'FX_EURUSD', 'USDCHFPRO', 'USDBRL']) {
      expect(isForexSymbol(s), s).toBe(true);
    }
  });

  it('não confunde cripto, índice, ação, metal nem futuro', () => {
    for (const s of ['BTCUSD', 'ETHUSD', 'NAS100', 'US500', 'AAPL', 'XAUUSD', 'MES', 'MNQ', 'PETR4']) {
      expect(isForexSymbol(s), s).toBe(false);
    }
  });

  it('símbolo vazio/estranho → false', () => {
    expect(isForexSymbol('')).toBe(false);
    expect(isForexSymbol('EURUSDX')).toBe(false);
    expect(isForexSymbol('123456')).toBe(false);
  });
});

describe('detectVolumeBasis (volume real × tick volume, sem olhar o nome)', () => {
  const withTicks = (volume: number, ticks: number): ChartBar => ({
    time: 0, open: 1, high: 1, low: 1, close: 1, volume, ticks,
  });

  it('volume == ticks na maioria dos candles → tick volume (qualquer ativo)', () => {
    const bars = [withTicks(120, 120), withTicks(340, 340), withTicks(80, 81), withTicks(250, 250)];
    // mesmo o metadado dizendo "Future", o DADO manda: é contagem de ticks
    expect(detectVolumeBasis(bars, { symbolType: 'Future', volumeType: 'Volume' })).toBe('tick');
  });

  it('volume >> ticks em toda a amostra → volume real', () => {
    const bars = Array.from({ length: 10 }, () => withTicks(800, 40));
    expect(detectVolumeBasis(bars, { symbolType: 'CFD' })).toBe('real');
  });

  it('sem `ticks` (bridge antigo) usa o volumeType da plataforma', () => {
    const bars = [withTicks(500, 0)];
    expect(detectVolumeBasis(bars, { volumeType: 'Tick' })).toBe('tick');
    expect(detectVolumeBasis(bars, { volumeType: 'Volume' })).toBe('real');
  });

  it('sem metadado de volume, o tipo do símbolo resolve (CFD/forex/índice)', () => {
    const bars = [withTicks(500, 0)];
    expect(detectVolumeBasis(bars, { symbolType: 'CFD' })).toBe('tick');
    expect(detectVolumeBasis(bars, { symbolType: 'Forex' })).toBe('tick');
    expect(detectVolumeBasis(bars, { symbolType: 'Index' })).toBe('tick');
    expect(detectVolumeBasis(bars, { symbolType: 'Futures' })).toBe('real');
    expect(detectVolumeBasis(bars, { symbolType: 'Stock' })).toBe('real');
  });

  it('cripto sem metadado de volume fica indefinida (exchange = real, CFD = tick)', () => {
    expect(detectVolumeBasis([], { symbolType: 'Crypto' })).toBe('unknown');
  });

  it('bridge sem nada: só o nome do par de moedas como último recurso', () => {
    expect(detectVolumeBasis([], { symbol: 'EURUSD' })).toBe('tick');
    expect(detectVolumeBasis([], { symbol: 'XAUUSD' })).toBe('unknown');
    expect(detectVolumeBasis([], { symbol: 'MES' })).toBe('unknown');
  });
});
