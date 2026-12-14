// liveChart — helpers PUROS do gráfico ao vivo (posição/ordem) do Quantower.
// Nada aqui toca DOM/rede: é o que dá pra testar sem navegador.
//
// Por que existe:
// - o bridge manda candles com `TimeRight` (FIM do período). O lightweight-charts desenha
//   pelo INÍCIO do período e o candle em formação vinha com timestamp no FUTURO → o candle
//   atual "congelava" e não acompanhava o mercado. `normalizeBarTimes` corrige/converte.
// - o histórico é atualizado a cada poucos segundos; entre um poll e outro o último candle
//   precisa respirar com o preço ao vivo (`applyLiveTick`) e o gráfico só deve receber as
//   barras que MUDARAM (`barsPatch`) — reaplicar 300 candles a cada poll deixava o zoom/
//   escala "pulando" e o desenho lento.
// - as linhas de SL/TP mostram distância em ticks e o dinheiro da posição naquele nível
//   (`levelMetrics`), igual ao Quantower.
// - a VWAP é calculada AQUI a partir do volume dos candles que o bridge já devolve
//   (`vwapSeries`): média ponderada pelo volume, ancorada na sessão do pregão.

export interface ChartBar {
  time: number; // segundos, INÍCIO do candle (UTC)
  open: number;
  high: number;
  low: number;
  close: number;
  /** volume do candle (contratos, base asset ou contagem de ticks, conforme o feed) */
  volume?: number;
  /** nº de ticks do candle (bridge 2.1.5+). `volume == ticks` ⇒ o feed é TICK VOLUME. */
  ticks?: number;
}

export const PERIOD_SECONDS: Record<string, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
};

/** Duração (s) de um período do gráfico. Desconhecido → 5m (mesmo default do bridge). */
export function periodSeconds(period: string): number {
  return PERIOD_SECONDS[String(period ?? '').trim().toLowerCase()] ?? 300;
}

/** Início do candle que contém `timeSec` (buckets alinhados ao epoch, como o bridge). */
export function barBucket(timeSec: number, periodSec: number): number {
  const t = Number(timeSec);
  if (!Number.isFinite(t)) return 0;
  if (!(periodSec > 0)) return Math.floor(t);
  return Math.floor(t / periodSec) * periodSec;
}

/**
 * Converte tempos de candle pro padrão do lightweight-charts (início do período).
 * Se a última barra vier no FUTURO, a fonte está mandando o fim do período
 * (Quantower `TimeRight`) → desloca todas as barras pro início.
 */
export function normalizeBarTimes<T extends ChartBar>(
  bars: T[],
  periodSec: number,
  nowSec: number,
): T[] {
  if (!Array.isArray(bars) || bars.length === 0) return bars;
  if (!(periodSec > 0)) return bars;
  const last = bars[bars.length - 1]?.time;
  const now = Number(nowSec);
  if (!Number.isFinite(last) || !Number.isFinite(now)) return bars;
  if (last <= now + 1) return bars;
  const periods = Math.max(1, Math.ceil((last - now) / periodSec));
  const shift = periods * periodSec;
  return bars.map((b) => ({ ...b, time: b.time - shift }));
}

function sameBar(a: ChartBar, b: ChartBar): boolean {
  return a.time === b.time
    && a.open === b.open
    && a.high === b.high
    && a.low === b.low
    && a.close === b.close
    && (a.volume ?? 0) === (b.volume ?? 0)
    && (a.ticks ?? 0) === (b.ticks ?? 0);
}

/**
 * Aplica no fim da janela as barras "quentes" que o bridge manda em `/bar`
 * (o candle EM FORMAÇÃO + os 2 fechados, direto do agregador do Quantower).
 *
 * Regras: casa por `time`, substitui quando algo mudou, acrescenta quando o horário é
 * novo no fim e IGORA barra mais velha que a janela (o `/history` é quem cuida do
 * histórico). Devolve a MESMA referência quando nada mudou (evita redraw).
 */
export function mergeBarTail(prev: ChartBar[], tail: ChartBar[]): ChartBar[] {
  if (!Array.isArray(tail) || tail.length === 0) return prev;
  if (!Array.isArray(prev) || prev.length === 0) return tail.slice();
  const out = prev.slice();
  const indexByTime = new Map<number, number>();
  out.forEach((b, i) => indexByTime.set(b.time, i));
  let changed = false;
  let lastTime = out[out.length - 1].time;
  for (const b of tail) {
    if (!Number.isFinite(b?.time)) continue;
    const i = indexByTime.get(b.time);
    if (i != null) {
      if (!sameBar(out[i], b)) {
        out[i] = { ...b };
        changed = true;
      }
      continue;
    }
    if (b.time > lastTime) {
      out.push({ ...b });
      indexByTime.set(b.time, out.length - 1);
      lastTime = b.time;
      changed = true;
    }
  }
  return changed ? out : prev;
}

/**
 * Aplica um preço ao vivo no candle em formação.
 * - mesmo período do último candle → atualiza high/low/close (o candle "respira");
 * - período seguinte COM gap curto (≤ 2 períodos) → abre o candle em formação
 *   (o bridge às vezes só devolve candles fechados; sem isto o candle atual só
 *   aparecia 1 período depois);
 * - gap longo (mercado fechado / buraco) → não cria nada (evita candle fantasma).
 * Retorna `null` quando nada mudou (evita redraw).
 */
export function applyLiveTick(
  bars: ChartBar[],
  price: number,
  atSec: number,
  periodSec: number,
): ChartBar[] | null {
  if (!Array.isArray(bars) || bars.length === 0) return null;
  const p = Number(price);
  if (!(p > 0) || !Number.isFinite(p)) return null;
  const last = bars[bars.length - 1];
  const bucket = barBucket(Number(atSec), periodSec);
  if (bucket < last.time) return null; // tick de um candle que já fechou
  if (bucket > last.time) {
    // Abrir candle sintético só em prazos intradiários: 1d/4h alinham no fuso da bolsa
    // e um candle "inventado" no bucket UTC viraria duplicata do candle real.
    if (periodSec > 3600) return null;
    const gap = bucket - last.time;
    const maxGap = (Number(periodSec) > 0 ? periodSec : 60) * 2;
    if (!(gap > 0) || gap > maxGap) return null;
    const open = Number(last.close) || p;
    return [...bars, {
      time: bucket,
      open,
      high: Math.max(open, p),
      low: Math.min(open, p),
      close: p,
      volume: 0,
    }];
  }
  const high = Math.max(Number(last.high) || p, p);
  const low = Math.min(Number(last.low) || p, p);
  if (high === last.high && low === last.low && p === last.close) return null;
  const next = bars.slice();
  next[next.length - 1] = { ...last, high, low, close: p };
  return next;
}

export interface BarsPatch {
  /** precisa de `setData` (mudou o começo da janela / correção antiga) */
  reset: boolean;
  /** barras do fim que mudaram — dá pra aplicar com `series.update` */
  updates: ChartBar[];
}

/**
 * Diferença entre o que está DESENHADO (`prev`) e o snapshot novo (`next`).
 * Tudo que muda no fim vira `update`; mudança fora do fim exige `setData`.
 */
export function barsPatch(prev: ChartBar[], next: ChartBar[]): BarsPatch {
  if (!Array.isArray(prev) || !Array.isArray(next) || prev.length === 0 || next.length === 0) {
    return { reset: true, updates: [] };
  }
  const prevLast = prev[prev.length - 1];
  const nextLast = next[next.length - 1];
  if (nextLast.time < prevLast.time) return { reset: true, updates: [] }; // snapshot mais velho
  const prevByTime = new Map<number, ChartBar>();
  for (const b of prev) prevByTime.set(b.time, b);
  const updates: ChartBar[] = [];
  for (const b of next) {
    const old = prevByTime.get(b.time);
    if (old && sameBar(old, b)) continue;
    // Barra nova/corrigida ANTES da última conhecida → precisa reconstruir a série.
    if (b.time < prevLast.time) return { reset: true, updates: [] };
    updates.push(b);
  }
  return { reset: false, updates };
}

/** Preço arredondado pro tick do instrumento (0.25 no NQ, 0.01 na ação, ...). */
export function snapToTick(price: number, tick: number): number {
  const n = Number(price);
  const t = Number(tick);
  if (!Number.isFinite(n)) return n;
  if (!(t > 0) || !Number.isFinite(t)) return n;
  return Number((Math.round(n / t) * t).toFixed(10));
}

/** Casas decimais necessárias pra representar o tick (0.25 → 2; 0.00001 → 5). */
export function decimalsOf(tick: number): number {
  const t = Math.abs(Number(tick));
  if (!(t > 0) || !Number.isFinite(t)) return 2;
  const s = t.toFixed(10).replace(/0+$/, '');
  const i = s.indexOf('.');
  return i < 0 ? 0 : Math.min(8, s.length - i - 1);
}

/** Tick inferido do preço (fallback quando o bridge não manda `tickSize`). */
export function tickFromPrecision(precision: number): number {
  const p = Math.max(0, Math.min(8, Math.round(Number(precision) || 0)));
  return Number((10 ** -p).toFixed(8));
}

export interface LevelMetrics {
  /** distância em ticks até a entrada (null quando não dá pra calcular) */
  ticks: number | null;
  /** dinheiro naquele nível (PnL da posição/ordem), null quando o valor do ponto é desconhecido */
  money: number | null;
}

/**
 * Métricas de uma linha (SL/TP/ordem): distância em ticks da entrada e o dinheiro
 * que a posição/ordem vale naquele preço — o mesmo par que o Quantower mostra ao arrastar.
 * `pointValue` = $ por 1.0 de preço por contrato (MES=5, MNQ=2, ação=1).
 */
export function levelMetrics(input: {
  level: number | null | undefined;
  entry: number | null | undefined;
  qty: number | null | undefined;
  long: boolean;
  pointValue?: number | null;
  tick?: number | null;
}): LevelMetrics {
  const level = Number(input.level);
  const entry = Number(input.entry);
  const tick = Number(input.tick);
  const pv = Number(input.pointValue);
  const qty = Math.abs(Number(input.qty) || 0);
  const dir = input.long ? 1 : -1;
  const ticks = Number.isFinite(level) && entry > 0 && tick > 0
    ? Math.round(Math.abs(level - entry) / tick)
    : null;
  const money = Number.isFinite(level) && entry > 0 && qty > 0 && pv > 0
    ? (level - entry) * qty * dir * pv
    : null;
  return { ticks, money };
}

/**
 * Valor do ponto ($ por 1.0 de preço, 1 contrato) derivado do PnL que a plataforma
 * reporta: gross / (variação de preço × qtd). `snap` mata ruído de fee/arredondamento.
 */
export function inferPointValue(input: {
  entry?: number | null;
  current?: number | null;
  qty?: number | null;
  long?: boolean;
  grossPnl?: number | null;
  netPnl?: number | null;
  multiplier?: number | null;
}): number | null {
  const explicit = Number(input.multiplier);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const pnl = Number(input.grossPnl);
  const entry = Number(input.entry);
  const current = Number(input.current);
  const qty = Math.abs(Number(input.qty) || 0);
  const dir = input.long ? 1 : -1;
  const denom = (current - entry) * qty * dir;
  if (Number.isFinite(pnl) && pnl !== 0 && Number.isFinite(denom) && Math.abs(denom) >= 1e-9) {
    const m = Math.abs(pnl / denom);
    if (Number.isFinite(m) && m > 0) {
      const snapped = Math.abs(m - Math.round(m)) < 0.02 ? Math.round(m) : m;
      return Number(snapped.toFixed(4));
    }
  }
  return null;
}

// ── VWAP ────────────────────────────────────────────────────────────────────
// VWAP = Σ(preço típico × volume) / Σ(volume), com preço típico = (high+low+close)/3.
// O volume vem dos próprios candles do `/history` (HistoryItemBar.Volume do Quantower);
// não existe chamada extra nem fonte paralela.
//
// Ancoragem: o Quantower reinicia a VWAP no começo do PREGÃO, não à meia-noite. A gente
// descobre esse início pela própria série: a pausa entre candles (manutenção da CME,
// overnight da bolsa) marca a virada. O deslocamento do pregão dentro do dia UTC é
// aplicado a todas as sessões da janela. Sem nenhuma pausa no gráfico (cripto 24h),
// ancora em 00:00 UTC. No diário a VWAP é uma só, acumulada da janela (não faz sentido
// reiniciar a cada dia quando cada candle já É um dia).

export interface VwapPoint {
  time: number;
  /** ausente = "whitespace": quebra a linha (virada de sessão), sem desenhar valor */
  value?: number;
}

/**
 * Deslocamento (s dentro do dia UTC) em que o pregão começa, detectado pelas pausas dos
 * candles. Ex.: CME (pausa 16:00→17:00 CT) → offset ~22:00/23:00 UTC; ação (overnight)
 * → offset ~13:30 UTC. Sem pausas → 0 (00:00 UTC).
 */
export function vwapDayOffset(bars: ChartBar[], periodSec: number): number {
  if (!Array.isArray(bars) || bars.length < 2) return 0;
  if (!(periodSec > 0) || periodSec >= 86400) return 0;
  let intraday: number | null = null;
  let overnight: number | null = null;
  for (let i = 1; i < bars.length; i += 1) {
    const gap = bars[i].time - bars[i - 1].time;
    if (!(gap > periodSec * 1.5)) continue;
    const start = ((bars[i].time % 86400) + 86400) % 86400;
    if (gap < 8 * 3600) intraday = start; // pausa no meio do dia = virada de sessão
    else overnight = start; // pausa longa (overnight/fim de semana)
  }
  if (intraday != null) return intraday;
  if (overnight != null) return overnight;
  return 0;
}

/**
 * Série da VWAP pronta pro lightweight-charts: `points` tem `{ time, value }` e, na
 * virada de sessão, um `{ time }` (whitespace) pra NÃO ligar a sessão de ontem na de hoje.
 * `hasVolume=false` = o feed não manda volume (aí a linha nem aparece).
 */
export function vwapSeries(
  bars: ChartBar[],
  periodSec: number,
): { points: VwapPoint[]; hasVolume: boolean } {
  const points: VwapPoint[] = [];
  if (!Array.isArray(bars) || bars.length === 0) return { points, hasVolume: false };
  const daily = periodSec > 0 && periodSec < 86400;
  const offset = daily ? vwapDayOffset(bars, periodSec) : 0;
  const windowAnchor = daily ? null : bars[0].time;
  let anchor: number | null = null;
  let cumPV = 0;
  let cumV = 0;
  let hasVolume = false;

  for (const b of bars) {
    const start = daily
      ? Math.floor((b.time - offset) / 86400) * 86400 + offset
      : (windowAnchor as number);
    let breakLine = false;
    if (start !== anchor) {
      anchor = start;
      cumPV = 0;
      cumV = 0;
      // A primeira barra da sessão nova vira a quebra; o volume dela CONTINUA somando
      // (só o ponto dela não é desenhado — sem dois pontos no mesmo horário).
      breakLine = points.length > 0;
    }

    const volume = Number(b.volume) || 0;
    if (volume > 0) {
      hasVolume = true;
      cumPV += ((Number(b.high) + Number(b.low) + Number(b.close)) / 3) * volume;
      cumV += volume;
    }

    if (breakLine) {
      points.push({ time: b.time });
      continue;
    }
    if (cumV > 0) points.push({ time: b.time, value: cumPV / cumV });
    else points.push({ time: b.time });
  }
  return { points, hasVolume };
}

/** Último valor desenhável de uma série de VWAP (ignora os "whitespaces"). */
export function lastVwapValue(points: VwapPoint[]): number | null {
  if (!Array.isArray(points)) return null;
  for (let i = points.length - 1; i >= 0; i -= 1) {
    const v = Number(points[i]?.value);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return null;
}

// ── Detecção de par de moedas (forex) ───────────────────────────────────────
// No forex/CFD o "volume" dos candles costuma ser TICK VOLUME (contagem de
// atualizações), não contratos negociados. A VWAP continua válida como média ponderada
// por atividade, mas merece um aviso visual — por isso ela fica VERDE NEON no forex.
// Reconhece notações de corretora: EURUSD, EUR/USD, EURUSD.a, EURUSD-ECN, FX_EURUSD.
const CURRENCY_CODES = new Set([
  'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD',
  'CNH', 'CNY', 'SEK', 'NOK', 'DKK', 'MXN', 'ZAR', 'TRY',
  'SGD', 'HKD', 'PLN', 'HUF', 'CZK', 'ILS', 'RUB', 'BRL',
  'ARS', 'CLP', 'COP', 'INR', 'KRW', 'THB', 'MYR', 'IDR',
  'PHP', 'TWD', 'SAR', 'AED', 'NGN', 'EGP', 'UAH', 'RON',
]);

/**
 * O símbolo é um PAR DE MOEDAS? (ex.: EURUSD, GBPJPY, EUR/USD, EURUSD.a)
 * Cripto (BTCUSD), índice (NAS100), ação (AAPL) e metal (XAUUSD) NÃO são forex.
 * É só o ÚLTIMO recurso de `detectVolumeBasis` — a decisão principal vem do dado
 * (volume == ticks) ou do `volumeType` da plataforma.
 */
export function isForexSymbol(symbol: string): boolean {
  const raw = String(symbol ?? '').toUpperCase();
  if (!raw) return false;
  let clean = raw.replace(/[^A-Z]/g, '');
  clean = clean.replace(/^(FX|CUR)/, '');
  clean = clean.replace(/(CASH|SPOT|MICRO|MINI|RAW|ECN|PRO)$/, '');
  const isPair = (s: string) => s.length === 6
    && CURRENCY_CODES.has(s.slice(0, 3))
    && CURRENCY_CODES.has(s.slice(3));
  if (isPair(clean)) return true;
  // Sufixo de 1 letra da corretora (EURUSD.a, EURUSD.r, EURUSD.m…). "EURUSDX" fica de
  // fora de propósito: X não é sufixo conhecido e poderia ser outro instrumento.
  if (clean.length === 7 && /[ARPCMIES]$/.test(clean)) return isPair(clean.slice(0, 6));
  return false;
}

// ── Natureza do volume (Real × Tick) ────────────────────────────────────────
// O objetivo é NÃO depender do nome do símbolo: metal, cripto e índice em CFD também
// são tick volume. Duas fontes, da mais forte pra mais fraca:
//
// 1) O DADO: cada candle traz `volume` e `ticks` (nº de atualizações). Se `volume`
//    acompanha `ticks`, o feed está contando TICKS, não contratos. É o teste definitivo
//    e vale pra qualquer corretora/ativo. (Em futuros, 1 tick pode ter vários contratos,
//    então volume > ticks.)
// 2) A PLATAFORMA: `volumeType` (SymbolVolumeType: "Volume" = real, "Tick" = ticks) e
//    `symbolType` (Forex/CFD/Index = sem volume de bolsa) mandados pelo bridge 2.1.5+.
//
// Se as duas faltarem (bridge antiga), cai no nome (isForexSymbol) — aí sim é palpite.
export type VolumeBasis = 'real' | 'tick' | 'unknown';

export interface VolumeMeta {
  volumeType?: string | null;
  symbolType?: string | null;
  symbol?: string;
}

/** Volume do feed é contagem de ticks (não contratos)? */
export function detectVolumeBasis(bars: ChartBar[], meta: VolumeMeta = {}): VolumeBasis {
  // 1) Prova pelo dado: volume == ticks na maioria dos candles com os dois valores.
  const sample = (Array.isArray(bars) ? bars : [])
    .filter((b) => Number(b?.ticks) > 0 && Number(b?.volume) > 0);
  if (sample.length >= 3) {
    const matching = sample.filter((b) => {
      const ticks = Number(b.ticks);
      const volume = Number(b.volume);
      return Math.abs(volume - ticks) <= Math.max(1, ticks * 0.02);
    }).length;
    if (matching / sample.length >= 0.7) return 'tick';
    if (sample.length >= 8 && matching === 0) return 'real';
  }

  // 2) Metadado da plataforma (bridge 2.1.5+).
  const volumeType = String(meta.volumeType ?? '').toLowerCase();
  if (volumeType.includes('tick')) return 'tick';
  if (volumeType.includes('real') || volumeType.includes('volume')) return 'real';

  const symbolType = String(meta.symbolType ?? '').toLowerCase();
  if (/forex|cfd|index|indice/.test(symbolType)) return 'tick';
  if (/future|stock|option/.test(symbolType)) return 'real';
  if (symbolType.includes('crypto')) return 'unknown'; // exchange = real; CFD = tick

  // 3) Último recurso (bridge sem metadado): par de moedas é tick volume.
  if (isForexSymbol(String(meta.symbol ?? ''))) return 'tick';
  return 'unknown';
}
