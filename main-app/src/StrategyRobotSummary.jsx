import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useFinance } from '@apps/state';
import { fmtMoney } from '@apps/ui/currency';
import { robotPerformance, strategyMetrics } from '@apps/lib/db';

function pct(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  return `${(Number(value) * 100).toFixed(1)}%`;
}

function pfLabel(pf) {
  if (pf === 'infinity') return '∞';
  if (pf === 'n/a' || pf == null) return 'n/a';
  return Number(pf).toFixed(2);
}

function rLabel(value) {
  if (!Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}R`;
}

export default function StrategyRobotSummary({ title = 'Estratégias & Robôs' }) {
  const finance = useFinance();
  const navigate = useNavigate();
  const [data, setData] = useState({ strategies: [], robots: [], trades: [], examples: [] });
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!finance?.ds) return;
    try {
      const [strategies, robots, trades, examples] = await Promise.all([
        finance.ds.strategies.list(),
        finance.ds.robots.list(),
        finance.ds.trades.list(),
        finance.ds.researchExamples.list(),
      ]);
      setData({ strategies, robots, trades, examples });
    } finally {
      setLoading(false);
    }
  }, [finance]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const timer = window.setInterval(load, 15000);
    return () => window.clearInterval(timer);
  }, [load]);

  const view = useMemo(() => {
    const robots = data.robots.map((robot) => ({ robot, perf: robotPerformance(robot, data.trades) }));
    const robotPnL = robots.reduce((sum, item) => sum + (Number(item.perf.realizedPnL) || 0), 0);
    const capital = data.robots.reduce((sum, robot) => sum + (Number(robot.capital) || 0), 0);
    const strategies = data.strategies.map((strategy) => {
      const metrics = strategyMetrics(strategy.id, data.trades);
      const exampleCount = data.examples.filter((example) => example.strategyId === strategy.id).length;
      return { strategy, metrics, exampleCount };
    });
    return { robots, robotPnL, capital, strategies };
  }, [data]);

  const activeRobots = data.robots.filter((robot) => robot.status === 'paper' || robot.status === 'live').length;

  return (
    <section className="srs-card" aria-label={title}>
      <div className="srs-head">
        <div>
          <h2 className="srs-title">{title}</h2>
          <p className="srs-sub">Estratégias catalogadas, capital alocado e resultado derivado dos trades vinculados.</p>
        </div>
        <div className="srs-actions">
          <button type="button" className="srs-btn" onClick={() => navigate('/strategies')}>Estratégias</button>
          <button type="button" className="srs-btn" onClick={() => navigate('/automation')}>Automation</button>
          <button type="button" className="srs-btn" onClick={load} aria-label="Atualizar resumo de estratégias e robôs">Atualizar</button>
        </div>
      </div>

      {loading ? (
        <div className="srs-empty" role="status">Carregando estratégias e robôs…</div>
      ) : (
        <>
          <div className="srs-stats">
            <div className="srs-stat"><span>Estratégias</span><strong>{data.strategies.length}</strong></div>
            <div className="srs-stat"><span>Robôs ativos (paper/live)</span><strong>{activeRobots}</strong></div>
            <div className="srs-stat"><span>Capital alocado</span><strong>{fmtMoney(view.capital)}</strong></div>
            <div className="srs-stat"><span>PnL dos robôs</span><strong className={view.robotPnL >= 0 ? 'srs-pos' : 'srs-neg'}>{fmtMoney(view.robotPnL)}</strong></div>
            <div className="srs-stat"><span>Exemplos de pesquisa</span><strong>{data.examples.length}</strong></div>
          </div>

          <div className="srs-columns">
            <div className="srs-col">
              <div className="srs-col-title">Estratégias</div>
              {view.strategies.length === 0 ? (
                <div className="srs-empty">Nenhuma estratégia criada ainda.</div>
              ) : (
                <div className="srs-list">
                  {view.strategies.slice(0, 5).map(({ strategy, metrics, exampleCount }) => (
                    <button type="button" key={strategy.id} className="srs-row" onClick={() => navigate('/strategies')}>
                      <span className="srs-row-name">{strategy.name}</span>
                      <span>{metrics.n} trades</span>
                      <span>{metrics.n ? pct(metrics.winRate) : '—'}</span>
                      <span>{metrics.n ? rLabel(metrics.avgR) : '—'}</span>
                      <span>PF {pfLabel(metrics.profitFactor)}</span>
                      <span>{exampleCount} exemplos</span>
                      <span className={metrics.weightedPnL >= 0 ? 'srs-pos' : 'srs-neg'}>{fmtMoney(metrics.weightedPnL)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="srs-col">
              <div className="srs-col-title">Robôs</div>
              {view.robots.length === 0 ? (
                <div className="srs-empty">Nenhum robô cadastrado. Cadastre robô, estratégia, conta e capital na aba Robôs.</div>
              ) : (
                <div className="srs-list">
                  {view.robots.slice(0, 5).map(({ robot, perf }) => (
                    <button type="button" key={robot.id} className="srs-row" onClick={() => navigate('/automation')}>
                      <span className="srs-row-name">{robot.name}</span>
                      <span>{fmtMoney(robot.capital)}</span>
                      <span className={perf.realizedPnL >= 0 ? 'srs-pos' : 'srs-neg'}>{fmtMoney(perf.realizedPnL)}</span>
                      <span>{pct(perf.returnPct)}</span>
                      <span>{perf.n} trades</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

const SRS_CSS = `
.srs-card { display: flex; flex-direction: column; gap: 12px; padding: 16px; border: 1px solid var(--soft); border-radius: 14px; background: var(--bg); }
.srs-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 10px; }
.srs-title { margin: 0; font-size: 16px; color: var(--text); }
.srs-sub { margin: 4px 0 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
.srs-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.srs-btn { min-height: 40px; padding: 8px 12px; border: 1px solid var(--gray); border-radius: 9px; background: transparent; color: var(--text); cursor: pointer; font: inherit; font-size: 12px; font-weight: 700; }
.srs-btn:hover { border-color: var(--brand); color: var(--brand); }
.srs-stats { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; }
.srs-stat { display: flex; flex-direction: column; gap: 4px; padding: 10px; border-radius: 10px; background: var(--soft); }
.srs-stat span { color: var(--muted); font-size: 11px; line-height: 1.35; }
.srs-stat strong { font-size: 16px; font-variant-numeric: tabular-nums; color: var(--text); }
.srs-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.srs-col { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
.srs-col-title { color: var(--muted); font-size: 11px; font-weight: 800; letter-spacing: 0.4px; text-transform: uppercase; }
.srs-list { display: flex; flex-direction: column; gap: 6px; }
.srs-row { display: grid; grid-template-columns: minmax(120px, 1.5fr) repeat(5, minmax(0, 1fr)); align-items: center; gap: 6px; width: 100%; padding: 8px 10px; border: 1px solid var(--soft); border-radius: 9px; background: transparent; color: var(--text); cursor: pointer; font: inherit; font-size: 12px; text-align: right; font-variant-numeric: tabular-nums; }
.srs-col:last-child .srs-row { grid-template-columns: minmax(110px, 1.4fr) repeat(4, minmax(0, 1fr)); }
.srs-row:hover { border-color: var(--brand); }
.srs-row-name { overflow: hidden; text-align: left; font-weight: 700; text-overflow: ellipsis; white-space: nowrap; }
.srs-pos { color: var(--green); }
.srs-neg { color: var(--red); }
.srs-empty { padding: 10px; border: 1px dashed var(--gray); border-radius: 9px; color: var(--muted); font-size: 12px; line-height: 1.5; }
@media (max-width: 900px) {
  .srs-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .srs-columns { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 520px) {
  .srs-row, .srs-col:last-child .srs-row { grid-template-columns: minmax(90px, 1.4fr) repeat(2, minmax(0, 1fr)); }
  .srs-row > span:nth-child(n+4) { display: none; }
}
`;
if (typeof document !== 'undefined' && !document.getElementById('srs-styles')) {
  const style = document.createElement('style');
  style.id = 'srs-styles';
  style.textContent = SRS_CSS;
  document.head.appendChild(style);
}
