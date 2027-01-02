// Relatórios — visão simples e objetiva: situação do mês + evolução (patrimônio,
// entradas e gastos) dos últimos meses. Base para "como foi o mês" e para exportar.
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useFinance } from '@apps/state';
import { useToast } from '@apps/ui/Toast';
import ModuleTabsWithPeriod from '../../ModuleTabsWithPeriod';
import usePageData from '../../usePageData';
import { fmtMoney } from '@apps/ui/currency';
import { Activity, LineChart, CalendarDays } from 'lucide-react';
import { monthlySeries, computeFreeCash, computeFreeCashPeriod, inPeriod, tradeNetPnl, strategyMetrics, robotPerformance, payoutFeeByIncomeTxId, personalIncomeAmount } from '@apps/lib/db';
import { usePeriod } from '@apps/state';
import { DashSkeleton, ActionableError } from '@apps/ui/DataState';
import {
  ResponsiveContainer, ComposedChart, Bar, Line, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
} from 'recharts';
import {
  ChartLegend, CHART_MARGIN, CHART_GRID_STROKE, CHART_TOOLTIP_STYLE, X_AXIS_PROPS, Y_AXIS_PROPS, fmtMonthYearTick,
} from '@apps/ui/chartUi';

export default function ReportsPage() {
  const finance = useFinance();
  const { toast } = useToast();
  const { period, setPeriod } = usePeriod();
  const { loading, data, error, reload: load } = usePageData('reports', async (f) => {
    const [txs, nw, snapshots, trades, payouts, strategies, robots] = await Promise.all([
      f.ds.transactions.list(),
      f.wealth.netWorth(),
      f.wealth.netWorthSeries(),
      f.ds.trades.list(),
      f.ds.payouts.list(),
      f.ds.strategies.list(),
      f.ds.robots.list(),
    ]);
    const ym = new Date().toISOString().slice(0, 7);
    const series = monthlySeries(txs, 12, ym);
    const freeCash = computeFreeCash(txs, ym);
    return { series, freeCash, nw, snapshots, ym, txs, trades, payouts, strategies, robots };
  });

  // Período selecionado: KPIs + waterfall (fluxo do patrimônio).
  const periodView = useMemo(() => {
    if (!data) return null;
    const txs = (data.txs ?? []).filter((t) => inPeriod(t.date, period, []));
    const trades = (data.trades ?? []).filter((t) => t.exitPrice != null && inPeriod(t.exitDatetime || t.entryDatetime, period, []));
    const payouts = (data.payouts ?? []).filter((p) => inPeriod(p.date || p.updatedAt, period, []));
    const sumKinds = (kinds) => txs.filter((t) => kinds.includes(t.kind)).reduce((s, t) => s + Math.abs(t.amount || 0), 0);
    const freeCash = computeFreeCashPeriod(data.txs, period);
    const fees = payoutFeeByIncomeTxId(txs);
    const entradas = txs
      .filter((t) => ['income', 'payout_in', 'rebate'].includes(t.kind))
      .reduce((s, t) => s + Math.abs(t.kind === 'payout_in' ? personalIncomeAmount(t, fees) : (t.amount || 0)), 0);
    const gastos = sumKinds(['expense']);
    const custos = sumKinds(['challenge_cost', 'reset_fee', 'monthly_fee']);
    const tradingPnl = trades.reduce((s, t) => s + tradeNetPnl(t), 0);
    const payoutNet = payouts.reduce((s, p) => s + (Number(p.net) || 0), 0);
    const r2 = (n) => Number(n.toFixed(2));
    return {
      freeCash,
      waterfall: { entradas: r2(entradas), gastos: r2(gastos), custos: r2(custos), tradingPnl: r2(tradingPnl), payoutNet: r2(payoutNet), variacao: r2(entradas - gastos - custos + tradingPnl) },
    };
  }, [data, period]);

  const periodStrategyRobots = useMemo(() => {
    if (!data) return [];
    const periodTrades = (data.trades ?? []).filter((t) => t.exitPrice != null && inPeriod(t.exitDatetime || t.entryDatetime, period, []));
    const strategyName = new Map((data.strategies ?? []).map((s) => [s.id, s.name]));
    const pct = (value) => (value == null ? '—' : `${(Number(value) * 100).toFixed(1)}%`);
    const pf = (value) => (value === 'infinity' ? '∞' : value === 'n/a' || value == null ? '—' : Number(value).toFixed(2));
    const rows = [];
    for (const strategy of data.strategies ?? []) {
      const m = strategyMetrics(strategy.id, periodTrades);
      rows.push({ key: `s-${strategy.id}`, kind: 'Estratégia', name: strategy.name, link: '—', n: m.n, wr: m.n ? pct(m.winRate) : '—', avgR: m.n ? `${Number(m.avgR).toFixed(2)}R` : '—', pf: m.n ? pf(m.profitFactor) : '—', pnl: m.weightedPnL, extra: '—' });
    }
    for (const robot of data.robots ?? []) {
      const perf = robotPerformance(robot, periodTrades);
      rows.push({ key: `r-${robot.id}`, kind: 'Robô', name: robot.name, link: robot.strategyId ? (strategyName.get(robot.strategyId) || robot.strategyId) : '—', n: perf.n, wr: perf.n ? pct(perf.winRate) : '—', avgR: perf.n ? `${Number(perf.avgR).toFixed(2)}R` : '—', pf: perf.n ? pf(perf.profitFactor) : '—', pnl: perf.realizedPnL, extra: `${pct(perf.returnPct)} de ${fmtMoney(robot.capital)}` });
    }
    return rows;
  }, [data, period]);

  const financeRef = useRef(finance);
  financeRef.current = finance;
  const [exporting, setExporting] = useState(false);

  const months = data?.series ?? [];
const hasFlowData = months.some((m) => Math.abs(Number(m.income) || 0) > 0 || Math.abs(Number(m.expenses) || 0) > 0);

  const handleExportCSV = useCallback(() => {
    if (!data) return;
    setExporting(true);
    try {
      const head = 'mes,entradas,gastos,saldo';
      const lines = months.map((m) => [m.ym, m.income, m.expenses, m.balance].join(','));
      const blob = new Blob([[head, ...lines].join('\n')], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `relatorio-${data.ym}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast('Relatório exportado.');
    } finally {
      setExporting(false);
    }
  }, [data, months, toast]);

  const nwSeries = useMemo(() => (data?.snapshots ?? []).map((s) => ({ at: String(s.snapshotAt).slice(0, 10), valor: s.netWorth })), [data]);

  return (
    <div className="cmd-page">
      <div className="cmd-page-head">
        <h1 className="cmd-page-title">Relatórios</h1>
        <div className="cmd-actions">
          <button className="cmd-refresh" onClick={handleExportCSV} disabled={!data || exporting}>Exportar CSV</button>
          <button className="cmd-refresh no-print" onClick={() => window.print()}>Imprimir</button>
        </div>
      </div>
      <ModuleTabsWithPeriod module="relatorios" period={period} onChange={setPeriod} />

      {error && data && <ActionableError stale error={error} onRetry={load} label="o Relatório" />}
      {error && !data ? (
        <ActionableError error={error} onRetry={load} label="o Relatório" />
      ) : loading || !data ? (
        <DashSkeleton cards={3} widgets={3} />
      ) : (
        <>
          <div className="dash-cards">
            <div className="card accent3">
              <h3>Patrimônio atual</h3>
              <div className="stat">{fmtMoney(data.nw.netWorth, 'USD')}</div>
              <div className="muted">derivado</div>
            </div>
            <div className="card accent1">
              <h3>Entrou no período</h3>
              <div className="stat">{fmtMoney((periodView?.freeCash ?? data.freeCash).income, 'USD')}</div>
              <div className="muted">seleção de período</div>
            </div>
            <div className="card accent2">
              <h3>Gastou no período</h3>
              <div className="stat">{fmtMoney((periodView?.freeCash ?? data.freeCash).expenses, 'USD')}</div>
              <div className="muted">seleção de período</div>
            </div>
            <div className={`card ${(periodView?.freeCash ?? data.freeCash).freeCash >= 0 ? 'accent1' : 'accent2'}`}>
              <h3>Saldo do período</h3>
              <div className="stat">{fmtMoney((periodView?.freeCash ?? data.freeCash).freeCash, 'USD')}</div>
              <div className="muted">entradas − gastos</div>
            </div>
          </div>

          {periodStrategyRobots.length > 0 && (
            <div className="dash-section">
              <div className="dash-title"><span><Activity size={14} /> Estratégias e robôs no período</span></div>
              <div className="dash-table-wrap">
                <table className="dash-table">
                  <thead>
                    <tr><th>Tipo</th><th>Nome</th><th>Vínculo</th><th>Trades</th><th>Winrate</th><th>Avg R</th><th>PF</th><th>PnL</th><th>Extra</th></tr>
                  </thead>
                  <tbody>
                    {periodStrategyRobots.map((row) => (
                      <tr key={row.key}>
                        <td>{row.kind}</td>
                        <td>{row.name}</td>
                        <td>{row.link}</td>
                        <td>{row.n}</td>
                        <td>{row.wr}</td>
                        <td>{row.avgR}</td>
                        <td>{row.pf}</td>
                        <td className={row.pnl >= 0 ? 'dash-pos' : 'dash-neg'}>{fmtMoney(row.pnl, 'USD')}</td>
                        <td>{row.extra}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {periodView && (
            <div className="dash-section">
              <div className="dash-title"><span><Activity size={14} /> Fluxo do patrimônio (período)</span></div>
              {(() => {
                const w = periodView.waterfall;
                const max = Math.max(1, ...[w.entradas, w.gastos, w.custos, Math.abs(w.tradingPnl), Math.abs(w.payoutNet), Math.abs(w.variacao)].map(Math.abs));
                return [
                  { label: 'Entradas', v: w.entradas },
                  { label: '(−) Gastos', v: -w.gastos },
                  { label: '(−) Custos (firm)', v: -w.custos },
                  { label: 'PnL trading', v: w.tradingPnl },
                  { label: 'Payouts (net)', v: w.payoutNet },
                  { label: '= Variação', v: w.variacao },
                ].map((r) => (
                  <div key={r.label} className="ac-wf-row">
                    <span className="ac-wf-label">{r.label}</span>
                    <span className="ac-wf-bar-wrap"><span className={`ac-wf-bar ${r.v < 0 ? 'is-neg' : 'is-pos'}`} style={{ width: `${Math.round((Math.abs(r.v) / max) * 100)}%` }} /></span>
                    <span className={`ac-wf-val ${r.v < 0 ? 'dash-neg' : 'dash-pos'}`}>{fmtMoney(r.v, 'USD')}</span>
                  </div>
                ));
              })()}
            </div>
          )}

          <div className="rp-widgets">
            <div className="dash-section">
              <div className="dash-title"><span><Activity size={14} /> Entradas × Gastos (12 meses)</span></div>
              {!hasFlowData ? (
                <div className="chart-empty">Sem entradas ou gastos nos últimos 12 meses.</div>
              ) : (
                <div className="chart-box">
                  <ResponsiveContainer width="100%" height={240}>
                    <ComposedChart data={months} margin={CHART_MARGIN}>
                      <CartesianGrid stroke={CHART_GRID_STROKE} vertical={false} />
                      <XAxis dataKey="ym" {...X_AXIS_PROPS} tickFormatter={fmtMonthYearTick} />
                      <YAxis {...Y_AXIS_PROPS} width={56} />
                      <Tooltip contentStyle={CHART_TOOLTIP_STYLE} formatter={(v) => fmtMoney(v, 'USD')} />
                      <Bar dataKey="income" name="Entradas" fill="#2ecc71" radius={[4, 4, 0, 0]} maxBarSize={26} />
                      <Bar dataKey="expenses" name="Gastos" fill="#e74c3c" radius={[4, 4, 0, 0]} maxBarSize={26} />
                      <Line type="monotone" dataKey="balance" name="Saldo" stroke="#7c5cff" strokeWidth={2} dot={false} activeDot={{ r: 3 }} />
                    </ComposedChart>
                  </ResponsiveContainer>
                  <ChartLegend
                    align="center"
                    items={[
                      { name: 'Entradas', color: '#2ecc71', shape: 'bar' },
                      { name: 'Gastos', color: '#e74c3c', shape: 'bar' },
                      { name: 'Saldo', color: '#7c5cff', shape: 'line' },
                    ]}
                  />
                </div>
              )}
            </div>

            <div className="dash-section">
              <div className="dash-title"><span><LineChart size={14} /> Evolução do patrimônio</span></div>
              {nwSeries.length > 1 && nwSeries.some((p) => Math.abs(Number(p.valor) || 0) > 0) ? (
                <div className="chart-box">
                  <ResponsiveContainer width="100%" height={240}>
                    <AreaChart data={nwSeries} margin={CHART_MARGIN}>
                      <defs>
                        <linearGradient id="rp-grad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#7c5cff" stopOpacity={0.5} />
                          <stop offset="100%" stopColor="#7c5cff" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid stroke={CHART_GRID_STROKE} vertical={false} />
                      <XAxis dataKey="at" {...X_AXIS_PROPS} tickFormatter={fmtMonthYearTick} minTickGap={26} />
                      <YAxis {...Y_AXIS_PROPS} width={56} />
                      <Tooltip contentStyle={CHART_TOOLTIP_STYLE} formatter={(v) => fmtMoney(v, 'USD')} />
                      <Area type="monotone" dataKey="valor" name="Patrimônio" stroke="#7c5cff" strokeWidth={2} fill="url(#rp-grad)" dot={false} activeDot={{ r: 3 }} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="chart-empty">Sem histórico de patrimônio ainda.</div>
              )}
            </div>

            <div className="dash-section rp-months">
              <div className="dash-title"><span><CalendarDays size={14} /> Mês a mês (12 meses)</span></div>
              <div className="rp-months-scroll">
                {months.slice().reverse().map((m) => (
                  <div key={m.ym} className="rp-mrow">
                    <span className="rp-mym">{String(m.ym).slice(5, 7)}/{String(m.ym).slice(2, 4)}</span>
                    <span className="rp-min dash-pos">+{fmtMoney(m.income, 'USD')}</span>
                    <span className="rp-mout dash-neg">−{fmtMoney(m.expenses, 'USD')}</span>
                    <span className={`rp-mbal ${m.balance >= 0 ? 'dash-pos' : 'dash-neg'}`}>{fmtMoney(m.balance, 'USD')}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

const RP_CSS = `
.rp-widgets { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; align-items: start; }
.rp-months { display: flex; flex-direction: column; min-height: 0; }
.rp-months-scroll { max-height: 280px; overflow-y: auto; padding-right: 12px; scrollbar-gutter: stable; }
.rp-mrow { display: grid; grid-template-columns: 52px 1fr 1fr 1fr; align-items: center; gap: 8px; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.04); font-size: 12px; font-variant-numeric: tabular-nums; }
.rp-mrow:last-child { border-bottom: none; }
.rp-mym { color: var(--muted, #a1a7b3); }
.rp-min, .rp-mout, .rp-mbal { text-align: right; }
.rp-mbal { font-weight: 700; }
.dash-table-wrap { overflow-x: auto; }
.dash-table { width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; }
.dash-table th, .dash-table td { padding: 8px 10px; text-align: right; border-bottom: 1px solid rgba(255,255,255,0.05); }
.dash-table th:first-child, .dash-table td:first-child { text-align: left; }
.dash-table thead th { color: var(--muted, #a1a7b3); font-size: 10px; text-transform: uppercase; letter-spacing: 0.4px; }
@media (max-width: 900px) { .rp-widgets { grid-template-columns: 1fr; } }
`;
if (typeof document !== 'undefined' && !document.getElementById('rp-styles')) {
  const style = document.createElement('style');
  style.id = 'rp-styles';
  style.textContent = RP_CSS;
  document.head.appendChild(style);
}
