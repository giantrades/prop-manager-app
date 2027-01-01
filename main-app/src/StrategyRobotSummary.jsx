// Resumo de Estratégias & Robôs — no Home vira um widget no mesmo padrão visual
// dos demais (hc-widget) e fica logo abaixo de Contas.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useFinance } from '@apps/state';
import { fmtMoney } from '@apps/ui/currency';
import { robotPerformance, strategyMetrics } from '@apps/lib/db';
import { FlaskConical, RefreshCw } from 'lucide-react';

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
    <section className="hc-widget srs-widget" aria-label={title}>
      <div className="hc-widget-head">
        <h3 className="hc-widget-title"><FlaskConical size={14} strokeWidth={2.2} /> {title}</h3>
        <span className="srs-head-actions">
          <button type="button" className="srs-icon-btn" onClick={load} aria-label="Atualizar resumo de estratégias e robôs" title="Atualizar">
            <RefreshCw size={12} />
          </button>
          <button type="button" className="hc-widget-link srs-link-btn" onClick={() => navigate('/research')}>abrir</button>
        </span>
      </div>

      {loading ? (
        <div className="hc-empty">Carregando estratégias e robôs…</div>
      ) : (
        <>
          <div className="hc-stats">
            <div className="hc-stat"><span className="hc-stat-label">Estratégias</span><span className="hc-stat-value">{data.strategies.length}</span></div>
            <div className="hc-stat"><span className="hc-stat-label">Robôs ativos</span><span className="hc-stat-value">{activeRobots}</span></div>
            <div className="hc-stat"><span className="hc-stat-label">Capital</span><span className="hc-stat-value">{fmtMoney(view.capital)}</span></div>
            <div className="hc-stat"><span className="hc-stat-label">PnL robôs</span><span className="hc-stat-value" style={{ color: view.robotPnL >= 0 ? 'var(--green)' : 'var(--red)' }}>{fmtMoney(view.robotPnL)}</span></div>
          </div>

          <div className="srs-cols">
            <div className="srs-col">
              <div className="srs-col-title">Estratégias</div>
              {view.strategies.length === 0 ? (
                <div className="hc-empty">Nenhuma estratégia criada ainda.</div>
              ) : view.strategies.slice(0, 3).map(({ strategy, metrics, exampleCount }) => (
                <button
                  type="button"
                  key={strategy.id}
                  className="hc-row srs-row"
                  onClick={() => navigate('/research/strategies')}
                  title={`${strategy.name} · ${metrics.n} trades · ${metrics.n ? pct(metrics.winRate) : '—'} win · ${metrics.n ? rLabel(metrics.avgR) : '—'} avg R · PF ${pfLabel(metrics.profitFactor)} · ${exampleCount} exemplos`}
                >
                  <span className="hc-row-name">{strategy.name}</span>
                  <span className="hc-row-sub">{metrics.n} trades · {metrics.n ? pct(metrics.winRate) : '—'} · PF {pfLabel(metrics.profitFactor)}</span>
                  <span className={`hc-row-val ${metrics.weightedPnL >= 0 ? 'hc-pos' : 'hc-neg'}`}>{fmtMoney(metrics.weightedPnL)}</span>
                </button>
              ))}
            </div>
            <div className="srs-col">
              <div className="srs-col-title">Robôs</div>
              {view.robots.length === 0 ? (
                <div className="hc-empty">Nenhum robô cadastrado.</div>
              ) : view.robots.slice(0, 3).map(({ robot, perf }) => (
                <button
                  type="button"
                  key={robot.id}
                  className="hc-row srs-row"
                  onClick={() => navigate('/research/automation')}
                  title={`${robot.name} · capital ${fmtMoney(robot.capital)} · ${perf.n} trades · ${pct(perf.returnPct)}`}
                >
                  <span className="hc-row-name">{robot.name}</span>
                  <span className="hc-row-sub">{robot.status} · {perf.n} trades · {pct(perf.returnPct)}</span>
                  <span className={`hc-row-val ${perf.realizedPnL >= 0 ? 'hc-pos' : 'hc-neg'}`}>{fmtMoney(perf.realizedPnL)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="srs-foot">
            <button type="button" className="srs-pill" onClick={() => navigate('/research/strategies')}>Estratégias</button>
            <button type="button" className="srs-pill" onClick={() => navigate('/research/lab')}>Research Lab</button>
            <button type="button" className="srs-pill" onClick={() => navigate('/research/backtests')}>Backtests</button>
            <button type="button" className="srs-pill" onClick={() => navigate('/research/automation')}>Automação</button>
            {data.examples.length > 0 && <span className="srs-count">{data.examples.length} exemplo(s) de pesquisa</span>}
          </div>
        </>
      )}
    </section>
  );
}

const SRS_CSS = `
.srs-widget { flex: 1; min-width: 0; }
.srs-head-actions { display: inline-flex; align-items: center; gap: 8px; }
.srs-icon-btn { background: transparent; border: 1px solid var(--soft); border-radius: 8px; color: var(--muted); width: 26px; height: 26px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
.srs-icon-btn:hover { color: var(--text); border-color: var(--brand); }
.srs-link-btn { background: transparent; border: none; padding: 0; cursor: pointer; font: inherit; }
.srs-cols { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.srs-col { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.srs-col-title { font-size: 11px; font-weight: 800; letter-spacing: 0.4px; text-transform: uppercase; color: var(--muted); margin-bottom: 2px; }
.srs-row { width: 100%; background: transparent; border: none; color: inherit; font: inherit; text-align: left; cursor: pointer; border-radius: 8px; padding: 6px 4px; }
.srs-row:hover { background: rgba(255,255,255,0.04); }
.srs-row .hc-row-name { min-width: 0; }
.srs-row .hc-row-sub { flex: 0 1 auto; text-align: right; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.srs-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: auto; padding-top: 4px; }
.srs-pill { background: rgba(255,255,255,0.04); border: 1px solid var(--soft); color: var(--text); font-size: 11px; font-weight: 600; border-radius: 999px; padding: 5px 10px; cursor: pointer; }
.srs-pill:hover { border-color: var(--brand); color: var(--brand); }
.srs-count { margin-left: auto; font-size: 11px; color: var(--muted); }
@media (max-width: 620px) {
  .srs-cols { grid-template-columns: 1fr; }
}
`;
if (typeof document !== 'undefined' && !document.getElementById('srs-styles')) {
  const style = document.createElement('style');
  style.id = 'srs-styles';
  style.textContent = SRS_CSS;
  document.head.appendChild(style);
}
