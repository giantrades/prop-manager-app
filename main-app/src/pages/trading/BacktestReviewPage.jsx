import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  HistogramSeries,
  createChart,
  createSeriesMarkers,
} from 'lightweight-charts';
import { Download, Info, Trash2, Upload } from 'lucide-react';
import { useFinance, bridgePrefs } from '@apps/state';
import { QuantowerAdapter } from '@apps/utils/adapters/quantowerAdapter.js';
import { useToast } from '@apps/ui/Toast';
import { fmtMoney } from '@apps/ui/currency';
import {
  createBacktestFeedbackPacket,
  getTradeReview,
  parseBacktestReportJson,
  plannedTradeRr,
  summarizeBacktestReviews,
  tradeKey,
  updateTradeReview,
} from '@apps/lib/db';
import ModuleTabs from '../../ModuleTabs';
import './backtestReview.css';

const DECISION_LABEL = {
  accepted: 'Faz sentido',
  rejected: 'Não faz sentido',
  needs_adjustment: 'Ajustar',
  unreviewed: 'Não revisado',
};

function makeId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return `bt-${crypto.randomUUID()}`;
  return `bt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
function isoLabel(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('pt-BR');
}
function toSeconds(value) {
  const ms = Date.parse(value || '');
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}
function pct(value) {
  return value == null || !Number.isFinite(Number(value)) ? '—' : `${(Number(value) * 100).toFixed(1)}%`;
}
function rLabel(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}R`;
}
function pfLabel(value) {
  if (value === 'infinity') return '∞';
  if (value === 'n/a' || value == null) return 'n/a';
  return Number(value).toFixed(2);
}
function nearestBarTime(bars, seconds) {
  if (seconds == null || !bars?.length) return null;
  let best = bars[0].time;
  let bestDist = Math.abs(best - seconds);
  for (const bar of bars) {
    const dist = Math.abs(bar.time - seconds);
    if (dist < bestDist) { best = bar.time; bestDist = dist; }
  }
  return best;
}
function tradeWindow(bars, trade) {
  if (!bars?.length) return [];
  const times = [trade.signalAt, trade.entryAt, trade.exitAt]
    .map(toSeconds).filter((value) => value != null);
  if (!times.length) return bars.slice(-160);
  const start = nearestBarTime(bars, Math.min(...times));
  const end = nearestBarTime(bars, Math.max(...times));
  const startIndex = Math.max(0, bars.findIndex((bar) => bar.time === start) - 28);
  const endIndexRaw = bars.findIndex((bar) => bar.time === end);
  const endIndex = Math.min(bars.length, (endIndexRaw < 0 ? bars.length - 1 : endIndexRaw) + 16);
  return bars.slice(startIndex, Math.max(startIndex + 1, endIndex));
}
function chipClass(decision) {
  return `btr-chip btr-chip-${decision || 'unreviewed'}`;
}

function BacktestChart({ bars, trade, report }) {
  const hostRef = useRef(null);
  const chartRef = useRef(null);
  const candleRef = useRef(null);
  const volumeRef = useRef(null);
  const markersRef = useRef(null);
  const priceLinesRef = useRef([]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const css = getComputedStyle(document.documentElement);
    const token = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { color: 'transparent' }, textColor: token('--text', 'white'), fontSize: 12 },
      grid: { vertLines: { color: 'transparent' }, horzLines: { color: 'transparent' } },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 4 },
      crosshair: { mode: 0 },
      localization: { locale: 'pt-BR' },
    });
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: token('--green', 'limegreen'),
      downColor: token('--red', 'tomato'),
      borderVisible: false,
      wickUpColor: token('--green', 'limegreen'),
      wickDownColor: token('--red', 'tomato'),
    });
    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceScaleId: 'volume',
      priceFormat: { type: 'volume' },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 }, borderVisible: false });
    const markers = createSeriesMarkers(candleSeries, []);
    chartRef.current = chart;
    candleRef.current = candleSeries;
    volumeRef.current = volumeSeries;
    markersRef.current = markers;
    return () => {
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
      markersRef.current = null;
    };
  }, []);

  const windowed = useMemo(() => tradeWindow(bars, trade), [bars, trade]);

  useEffect(() => {
    const series = candleRef.current;
    const volume = volumeRef.current;
    const chart = chartRef.current;
    if (!series || !volume || !chart) return;
    series.setData(windowed.map((bar) => ({
      time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close,
    })));
    const css = getComputedStyle(document.documentElement);
    const up = css.getPropertyValue('--green').trim() || 'limegreen';
    const down = css.getPropertyValue('--red').trim() || 'tomato';
    volume.setData(windowed.filter((bar) => Number(bar.volume) > 0).map((bar) => ({
      time: bar.time, value: bar.volume, color: bar.close >= bar.open ? up : down,
    })));
    chart.timeScale().fitContent();
  }, [windowed]);

  useEffect(() => {
    const series = candleRef.current;
    const chart = chartRef.current;
    const markers = markersRef.current;
    if (!series || !chart || !markers) return;
    for (const line of priceLinesRef.current) series.removePriceLine(line);
    priceLinesRef.current = [];
    if (!trade) {
      markers.setMarkers([]);
      return;
    }
    const css = getComputedStyle(document.documentElement);
    const token = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
    const rr = plannedTradeRr(trade);
    const addLine = (price, title, color) => {
      if (!Number.isFinite(Number(price))) return;
      priceLinesRef.current.push(series.createPriceLine({
        price: Number(price),
        color,
        title,
        lineWidth: 2,
        axisLabelVisible: true,
        lineVisible: true,
      }));
    };
    addLine(trade.entryPrice, `ENTRY ${trade.direction === 'short' ? 'SHORT' : 'LONG'}`, token('--brand', 'blueviolet'));
    addLine(trade.stopPrice, 'STOP', token('--red', 'tomato'));
    rr.targets.forEach((target, index) => {
      const rText = target.rr == null ? '' : ` · ${target.rr.toFixed(2)}R`;
      addLine(target.price, `TP${index + 1}${rText}`, token('--green', 'limegreen'));
    });

    const markerByTime = new Map();
    const addMarker = (value, marker) => {
      const time = nearestBarTime(windowed, toSeconds(value));
      if (time == null) return;
      const existing = markerByTime.get(time);
      if (!existing) {
        markerByTime.set(time, { ...marker, time, text: [marker.text] });
      } else {
        existing.text.push(marker.text);
      }
    };
    const directionLabel = trade.direction === 'short' ? 'SHORT' : 'LONG';
    addMarker(trade.signalAt, {
      position: trade.direction === 'short' ? 'aboveBar' : 'belowBar',
      color: token('--brand', 'blueviolet'),
      shape: 'circle',
      text: `SINAL ${directionLabel}`,
    });
    addMarker(trade.entryAt, {
      position: trade.direction === 'short' ? 'aboveBar' : 'belowBar',
      color: token('--text', 'white'),
      shape: trade.direction === 'short' ? 'arrowDown' : 'arrowUp',
      text: `ENTRADA ${Number(trade.entryPrice).toFixed(2)}`,
    });
    addMarker(trade.exitAt, {
      position: trade.direction === 'short' ? 'belowBar' : 'aboveBar',
      color: Number(trade.resultR) >= 0 ? token('--green', 'limegreen') : token('--red', 'tomato'),
      shape: 'square',
      text: `SAÍDA ${rLabel(trade.resultR)}`,
    });
    markers.setMarkers([...markerByTime.values()].map((item) => ({
      ...item,
      text: item.text.join(' · '),
    })).sort((a, b) => a.time - b.time));
  }, [trade, windowed]);

  return (
    <div className="btr-chart">
      <div className="btr-chart-canvas" ref={hostRef} aria-label="Gráfico do trade do backtest" />
      {trade && (
        <div className="btr-reason-overlay" role="note">
          <strong>{trade.direction === 'short' ? 'SHORT' : 'LONG'} · {report?.rule?.label || report?.rule?.ruleVersion || 'Regra'}</strong>
          <span>{(report?.rule?.spec?.entry?.conditions || []).join(' · ') || 'Condições da RuleVersion'}</span>
          <small>Alvos planejados: {plannedTradeRr(trade).targets.map((item, i) => `TP${i + 1} ${item.rr == null ? '—' : `${item.rr.toFixed(2)}R`}`).join(' · ') || '—'}</small>
        </div>
      )}
    </div>
  );
}

export default function BacktestReviewPage() {
  const finance = useFinance();
  const { toast } = useToast();
  const [prefs] = useState(() => bridgePrefs());
  const adapter = useMemo(
    () => new QuantowerAdapter({ bridgeUrl: prefs.bridgeUrl, bridgeToken: prefs.bridgeToken }),
    [prefs],
  );
  const [runs, setRuns] = useState([]);
  const [strategies, setStrategies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedRunId, setSelectedRunId] = useState(null);
  const [selectedTradeIndex, setSelectedTradeIndex] = useState(0);
  const [importStrategyId, setImportStrategyId] = useState('');
  const [deleteCandidate, setDeleteCandidate] = useState(null);
  const [chartBars, setChartBars] = useState([]);
  const [chartLoading, setChartLoading] = useState(false);
  const [chartError, setChartError] = useState('');
  const [noteDraft, setNoteDraft] = useState('');

  const load = useCallback(async () => {
    if (!finance?.ds) return;
    try {
      const [runRows, strategyRows] = await Promise.all([
        finance.ds.backtestRuns.list(),
        finance.ds.strategies.list(),
      ]);
      const sorted = runRows.sort((a, b) => String(b.importedAt || b.createdAt || '').localeCompare(String(a.importedAt || a.createdAt || '')));
      setRuns(sorted);
      setStrategies(strategyRows);
      setSelectedRunId((current) => current || sorted[0]?.id || null);
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao carregar backtests.', { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [finance, toast]);

  useEffect(() => { load(); }, [load]);

  const selectedRun = useMemo(() => runs.find((run) => run.id === selectedRunId) || null, [runs, selectedRunId]);
  const trades = selectedRun?.report?.trades || [];
  const selectedTrade = trades[selectedTradeIndex] || null;
  const selectedTradeKey = selectedTrade ? tradeKey(selectedTrade, selectedTradeIndex) : null;
  const selectedReview = selectedRun && selectedTrade ? getTradeReview(selectedRun, selectedTrade, selectedTradeIndex) : null;
  const summary = useMemo(() => (selectedRun ? summarizeBacktestReviews(selectedRun) : null), [selectedRun]);
  const selectedStrategy = useMemo(
    () => strategies.find((strategy) => strategy.id === selectedRun?.strategyId) || null,
    [strategies, selectedRun?.strategyId],
  );

  useEffect(() => {
    setSelectedTradeIndex(0);
  }, [selectedRunId]);

  useEffect(() => {
    setNoteDraft(selectedReview?.notes || '');
  }, [selectedTradeKey, selectedReview?.notes]);

  useEffect(() => {
    if (!selectedRun?.symbol || !selectedRun?.timeframe) {
      setChartBars([]);
      setChartError('');
      return undefined;
    }
    let cancelled = false;
    setChartLoading(true);
    setChartError('');
    adapter.getHistory(selectedRun.symbol, selectedRun.timeframe, 1500)
      .then((history) => {
        if (cancelled) return;
        setChartBars(history.bars || []);
        if (!history.bars?.length) setChartError('O feed atual não retornou candles para desenhar este trade.');
      })
      .catch((error) => {
        if (cancelled) return;
        setChartBars([]);
        setChartError(error instanceof Error ? error.message : 'Bridge offline: não foi possível carregar candles para o gráfico.');
      })
      .finally(() => {
        if (!cancelled) setChartLoading(false);
      });
    return () => { cancelled = true; };
  }, [adapter, selectedRun?.symbol, selectedRun?.timeframe]);

  const saveRun = useCallback(async (nextRun, message) => {
    if (!finance?.ds) return;
    try {
      const stamped = await finance.ds.backtestRuns.put({ ...nextRun, updatedAt: new Date().toISOString() });
      setRuns((current) => current.map((run) => (run.id === stamped.id ? stamped : run)));
      if (message) toast(message, { type: 'ok' });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao salvar revisão.', { type: 'error' });
    }
  }, [finance, toast]);

  const handleImport = async (event) => {
    const input = event.target;
    const file = input.files?.[0];
    if (!file || !finance?.ds) return;
    try {
      const parsed = parseBacktestReportJson(await file.text());
      if (!parsed.ok || !parsed.report) {
        toast(parsed.errors.slice(0, 3).join(' ') || 'Relatório inválido.', { type: 'warn' });
        return;
      }
      const report = parsed.report;
      const specDataset = report.rule?.spec?.dataset || {};
      const now = new Date().toISOString();
      const record = {
        id: makeId(),
        strategyId: importStrategyId || undefined,
        ruleVersion: report.rule?.ruleVersion || 'unknown',
        schemaVersion: report.schemaVersion,
        engineVersion: report.engineVersion || '',
        symbol: String(specDataset.symbol || ''),
        timeframe: String(specDataset.timeframe || ''),
        sourceFile: file.name,
        report,
        reviews: {},
        importedAt: now,
        createdAt: now,
        updatedAt: now,
        deviceId: finance.ds.deviceId,
        version: 0,
      };
      await finance.ds.backtestRuns.put(record);
      await load();
      setSelectedRunId(record.id);
      setSelectedTradeIndex(0);
      toast(`Backtest importado: ${report.trades?.length || 0} operações para validar.`, { type: 'ok' });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao importar relatório.', { type: 'error' });
    } finally {
      input.value = '';
    }
  };

  const applyDecision = async (decision) => {
    if (!selectedRun || !selectedTrade || !selectedTradeKey) return;
    const next = updateTradeReview(selectedRun, selectedTradeKey, { decision, notes: noteDraft.trim() || undefined });
    await saveRun(next, `Trade marcado como: ${DECISION_LABEL[decision]}.`);
  };

  const saveNote = async () => {
    if (!selectedRun || !selectedTrade || !selectedTradeKey) return;
    const currentNotes = selectedReview?.notes || '';
    if ((noteDraft.trim() || '') === currentNotes) return;
    const next = updateTradeReview(selectedRun, selectedTradeKey, { notes: noteDraft.trim() || undefined });
    await saveRun(next);
  };

  const exportFeedback = () => {
    if (!selectedRun) return;
    const packet = createBacktestFeedbackPacket(selectedRun, selectedStrategy);
    const blob = new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `giantrades-backtest-feedback-${selectedRun.symbol || 'asset'}-${selectedRun.ruleVersion}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Feedback da validação exportado para a IA lapidar a estratégia.', { type: 'ok' });
  };

  const removeRun = async (run) => {
    if (!finance?.ds) return;
    try {
      await finance.ds.backtestRuns.remove(run.id);
      setDeleteCandidate(null);
      setRuns((current) => current.filter((item) => item.id !== run.id));
      if (selectedRunId === run.id) {
        const next = runs.find((item) => item.id !== run.id);
        setSelectedRunId(next?.id || null);
      }
      toast('Backtest removido do histórico local.', { type: 'ok' });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao remover backtest.', { type: 'error' });
    }
  };

  const metrics = selectedRun?.report?.metrics || {};
  const tradeRr = selectedTrade ? plannedTradeRr(selectedTrade) : null;
  const ruleSpec = selectedRun?.report?.rule?.spec;

  return (
    <div className="cmd-page btr-page">
      <div className="cmd-page-head">
        <div>
          <h1 className="cmd-page-title">Backtests</h1>
          <p className="btr-subtitle">Importe operações simuladas, desenhe entrada/stop/alvos em R:R e valide o que faz sentido para o seu operacional.</p>
        </div>
        <div className="cmd-actions">
          {selectedRun && (
            <button type="button" className="cmd-refresh" onClick={exportFeedback}>
              <Download size={15} aria-hidden="true" /> Feedback IA
            </button>
          )}
        </div>
      </div>
      <ModuleTabs module="trading" />

      <section className="card btr-notice" aria-label="Como usar a validação de backtest">
        <Info size={17} aria-hidden="true" />
        <div>
          <strong>Backtest → revisão humana → lapidação da regra</strong>
          <p>
            Rode o motor Python (<code>python -m engine run --rule regra.json --candles candles.json --out report.json</code>)
            e importe o `giantrades.backtest-report.v1` abaixo. Cada operação mostra o motivo pela RuleVersion, os níveis
            planejados em R:R e o resultado. Suas revisões ficam salvas localmente e podem ser exportadas para a IA
            propor uma nova versão da regra. Validar aqui não comprova edge nem envia ordens.
          </p>
        </div>
      </section>

      <section className="card btr-import-card" aria-label="Importar relatório de backtest">
        <div className="btr-import-row">
          <label className="btr-field">
            <span>Vincular estratégia (opcional)</span>
            <select value={importStrategyId} onChange={(event) => setImportStrategyId(event.target.value)} aria-label="Estratégia do backtest importado">
              <option value="">Sem estratégia</option>
              {strategies.map((strategy) => <option key={strategy.id} value={strategy.id}>{strategy.name}</option>)}
            </select>
          </label>
          <label className="btr-upload-btn">
            <Upload size={15} aria-hidden="true" /> Importar relatório JSON
            <input type="file" accept=".json,application/json,text/plain" onChange={handleImport} aria-label="Importar relatório JSON de backtest" />
          </label>
        </div>
        {loading ? (
          <div className="btr-empty" role="status">Carregando backtests…</div>
        ) : runs.length === 0 ? (
          <div className="btr-empty">Nenhum backtest importado. Gere o JSON com o motor Python e importe acima.</div>
        ) : (
          <div className="btr-run-list" role="list" aria-label="Backtests importados">
            {runs.map((run) => {
              const runTrades = run.report?.trades?.length || 0;
              const runSummary = summarizeBacktestReviews(run);
              const active = run.id === selectedRunId;
              return (
                <div key={run.id} className={`btr-run-item ${active ? 'is-active' : ''}`}>
                  <button
                    type="button"
                    className="btr-run-select"
                    onClick={() => setSelectedRunId(run.id)}
                    aria-pressed={active}
                  >
                    <strong>{run.symbol || '—'} · {run.timeframe || '—'} · {run.ruleVersion}</strong>
                    <span>{runTrades} operações · {runSummary.reviewed} revisadas · PF {pfLabel(run.report?.metrics?.profitFactor)} · Avg R {rLabel(run.report?.metrics?.avgR)}</span>
                    <small>{run.strategyId ? (strategies.find((s) => s.id === run.strategyId)?.name || run.strategyId) : 'Sem estratégia'} · importado {isoLabel(run.importedAt)}</small>
                  </button>
                  {deleteCandidate === run.id ? (
                    <span className="btr-run-delete">
                      <button type="button" className="btr-text-btn btr-danger" onClick={() => removeRun(run)}>Confirmar</button>
                      <button type="button" className="btr-text-btn" onClick={() => setDeleteCandidate(null)}>Cancelar</button>
                    </span>
                  ) : (
                    <button type="button" className="btr-icon-btn btr-danger" onClick={() => setDeleteCandidate(run.id)} aria-label={`Excluir backtest ${run.symbol} ${run.ruleVersion}`} title="Excluir backtest">
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {selectedRun && summary && (
        <>
          <div className="btr-stats" aria-label="Resumo do backtest selecionado">
            <div className="btr-stat"><span>Operações</span><strong>{summary.total}</strong></div>
            <div className="btr-stat"><span>Validadas</span><strong>{summary.reviewed}/{summary.total}</strong></div>
            <div className="btr-stat"><span>Faz sentido</span><strong className="btr-pos">{summary.accepted}</strong></div>
            <div className="btr-stat"><span>Não faz sentido</span><strong className="btr-neg">{summary.rejected}</strong></div>
            <div className="btr-stat"><span>Win rate</span><strong>{pct(metrics.winRate)}</strong></div>
            <div className="btr-stat"><span>Avg R</span><strong>{rLabel(metrics.avgR)}</strong></div>
            <div className="btr-stat"><span>PF</span><strong>{pfLabel(metrics.profitFactor)}</strong></div>
            <div className="btr-stat"><span>PnL</span><strong className={Number(metrics.netPnl) >= 0 ? 'btr-pos' : 'btr-neg'}>{fmtMoney(metrics.netPnl || 0)}</strong></div>
          </div>

          <div className="btr-layout">
            <section className="card btr-trades-card" aria-label="Operações simuladas">
              <div className="btr-section-head">
                <h2>Operações ({trades.length})</h2>
                <span>Clique em uma operação para ver no gráfico e validar.</span>
              </div>
              <div className="btr-trades-list">
                {trades.map((trade, index) => {
                  const review = getTradeReview(selectedRun, trade, index);
                  const rr = plannedTradeRr(trade);
                  const active = index === selectedTradeIndex;
                  return (
                    <button
                      type="button"
                      key={tradeKey(trade, index)}
                      className={`btr-trade-row ${active ? 'is-active' : ''}`}
                      onClick={() => setSelectedTradeIndex(index)}
                      aria-pressed={active}
                    >
                      <span className="btr-trade-index">#{index + 1}</span>
                      <span className={`btr-dir btr-dir-${trade.direction}`}>{trade.direction === 'short' ? 'Short' : 'Long'}</span>
                      <span className="btr-trade-date">{isoLabel(trade.entryAt)}</span>
                      <span>RR {rr.weightedR == null ? '—' : `${rr.weightedR.toFixed(2)}R`}</span>
                      <span className={Number(trade.resultR) >= 0 ? 'btr-pos' : 'btr-neg'}>{rLabel(trade.resultR)}</span>
                      <span className={chipClass(review.decision)}>{DECISION_LABEL[review.decision] || review.decision}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="card btr-detail-card" aria-label="Detalhe e validação da operação">
              {!selectedTrade ? (
                <div className="btr-empty">Selecione uma operação.</div>
              ) : (
                <>
                  <div className="btr-section-head">
                    <h2>Operação #{selectedTradeIndex + 1} · {selectedTrade.direction === 'short' ? 'Short' : 'Long'}</h2>
                    <span className={chipClass(selectedReview?.decision)}>{DECISION_LABEL[selectedReview?.decision || 'unreviewed']}</span>
                  </div>

                  <div className="btr-chart-wrap">
                    {chartLoading ? (
                      <div className="btr-chart-placeholder" role="status">Carregando candles do Quantower…</div>
                    ) : chartBars.length > 0 ? (
                      <BacktestChart bars={chartBars} trade={selectedTrade} report={selectedRun.report} />
                    ) : (
                      <div className="btr-chart-placeholder" role="status">
                        {chartError || 'Sem candles para desenhar este trade no feed atual.'}
                      </div>
                    )}
                  </div>

                  <div className="btr-detail-grid">
                    <div className="btr-info-block">
                      <h3>Motivo / regra</h3>
                      <p className="btr-rule-title">{selectedRun.report?.rule?.label || 'RuleVersion'} · {selectedRun.ruleVersion}</p>
                      <ul className="btr-list">
                        {(ruleSpec?.entry?.conditions || []).map((condition, index) => <li key={`c-${index}`}>{condition}</li>)}
                        {(ruleSpec?.entry?.confirmation || []).map((condition, index) => <li key={`conf-${index}`}>{condition}</li>)}
                      </ul>
                      <p className="btr-muted">Stop: {ruleSpec?.stop?.type || '—'}{ruleSpec?.stop?.value != null ? ` (${ruleSpec.stop.value})` : ''} · Direção: {ruleSpec?.entry?.direction || selectedTrade.direction}</p>
                    </div>
                    <div className="btr-info-block">
                      <h3>Níveis e resultado</h3>
                      <div className="btr-level-row"><span>Entrada</span><strong>{Number(selectedTrade.entryPrice).toFixed(4)}</strong></div>
                      <div className="btr-level-row"><span>Stop</span><strong className="btr-neg">{Number(selectedTrade.stopPrice).toFixed(4)}</strong></div>
                      {tradeRr?.targets.map((target, index) => (
                        <div className="btr-level-row" key={`tp-${index}`}>
                          <span>TP{index + 1}</span><strong className="btr-pos">{target.price.toFixed(4)} · {target.rr == null ? '—' : `${target.rr.toFixed(2)}R`}</strong>
                        </div>
                      ))}
                      <div className="btr-level-row"><span>Saída ({selectedTrade.exitReason || '—'})</span><strong>{selectedTrade.exitPrice != null ? Number(selectedTrade.exitPrice).toFixed(4) : '—'}</strong></div>
                      <div className="btr-level-row"><span>Resultado</span><strong className={Number(selectedTrade.resultR) >= 0 ? 'btr-pos' : 'btr-neg'}>{rLabel(selectedTrade.resultR)} · {fmtMoney(selectedTrade.resultNet || 0)}</strong></div>
                      <p className="btr-muted">Sinal: {isoLabel(selectedTrade.signalAt)} · Entrada: {isoLabel(selectedTrade.entryAt)} · Saída: {isoLabel(selectedTrade.exitAt)} · {selectedTrade.barsHeld || '—'} barras</p>
                    </div>
                  </div>

                  <div className="btr-review-box">
                    <h3>Isso faz sentido para o seu operacional?</h3>
                    <div className="btr-decision-row">
                      {['accepted', 'rejected', 'needs_adjustment'].map((decision) => (
                        <button
                          type="button"
                          key={decision}
                          className={`btr-decision-btn btr-decision-${decision} ${selectedReview?.decision === decision ? 'is-active' : ''}`}
                          onClick={() => applyDecision(decision)}
                          aria-pressed={selectedReview?.decision === decision}
                        >
                          {DECISION_LABEL[decision]}
                        </button>
                      ))}
                    </div>
                    <label className="btr-field btr-notes-field">
                      <span>Por quê? O que ajustar na regra/entrada/stop/alvo/dados?</span>
                      <textarea
                        rows={3}
                        value={noteDraft}
                        onChange={(event) => setNoteDraft(event.target.value)}
                        onBlur={saveNote}
                        placeholder="Ex.: entrada antes do rompimento; stop muito apertado p/ ATR; alvo 2.5R irreal em Londres; condição de volume não funciona em XAUUSD ticks..."
                        aria-label="Notas de validação da operação"
                      />
                    </label>
                    {selectedReview?.reviewedAt && <span className="btr-muted">Última revisão: {isoLabel(selectedReview.reviewedAt)}</span>}
                  </div>
                </>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
