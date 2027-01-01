// RESEARCH — hub do workspace de pesquisa/automação. Reúne as ferramentas que
// antes ficavam espalhadas dentro do Trading (estratégias, lab, backtests,
// automação e opções) com atalhos e contagens derivadas dos motores.
import React, { useEffect, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { FlaskConical, Target, LineChart, Zap, Sigma, ArrowRight } from 'lucide-react';
import ModuleTabs from '../../ModuleTabs';
import { useFinance } from '@apps/state';

const AREAS = [
  {
    to: '/research/strategies',
    title: 'Estratégias',
    icon: Target,
    desc: 'Catálogo com métricas derivadas dos trades vinculados, regras aprovadas e retorno da IA.',
  },
  {
    to: '/research/lab',
    title: 'Research Lab',
    icon: FlaskConical,
    desc: 'Coleta de exemplos com contexto de candles, tese e revisão para análise posterior.',
  },
  {
    to: '/research/backtests',
    title: 'Backtests',
    icon: LineChart,
    desc: 'Importe operações simuladas, valide R:R e revise o que faz sentido para o operacional.',
  },
  {
    to: '/research/automation',
    title: 'Automação',
    icon: Zap,
    desc: 'Robôs por estratégia e conta, capital alocado e resultado derivado dos trades.',
  },
  {
    to: '/research/options',
    title: 'Opções',
    icon: Sigma,
    desc: 'Chain, gregas, payoff, posições e renda mensal em um só lugar.',
  },
];

export default function ResearchDashboardPage() {
  const finance = useFinance();
  const [counts, setCounts] = useState({ strategies: null, robots: null, examples: null, legs: null });

  useEffect(() => {
    const ds = finance?.ds;
    if (!ds) return undefined;
    let alive = true;
    (async () => {
      try {
        const [strategies, robots, examples, legs] = await Promise.all([
          ds.strategies.list(),
          ds.robots.list(),
          ds.researchExamples.list(),
          ds.optionLegs.list(),
        ]);
        if (alive) {
          setCounts({
            strategies: strategies.length,
            robots: robots.length,
            examples: examples.length,
            legs: legs.length,
          });
        }
      } catch {
        /* sem dados ainda: cards continuam navegáveis */
      }
    })();
    return () => { alive = false; };
  }, [finance]);

  const countFor = (to) => {
    if (to === '/research/strategies') return counts.strategies;
    if (to === '/research/automation') return counts.robots;
    if (to === '/research/lab') return counts.examples;
    if (to === '/research/options') return counts.legs;
    return null;
  };

  return (
    <div className="cmd-page">
      <div className="cmd-page-head">
        <div>
          <h1 className="cmd-page-title">Research</h1>
          <p className="rs-subtitle">Pesquisa, validação e automação — separadas do dia a dia do Trading.</p>
        </div>
      </div>
      <ModuleTabs module="research" />

      <div className="rs-grid">
        {AREAS.map(({ to, title, icon: Icon, desc }) => {
          const count = countFor(to);
          return (
            <NavLink key={to} to={to} className="rs-card">
              <span className="rs-card-ico" aria-hidden="true"><Icon size={18} /></span>
              <span className="rs-card-body">
                <span className="rs-card-title">{title}{count != null ? <span className="rs-card-count">{count}</span> : null}</span>
                <span className="rs-card-desc">{desc}</span>
              </span>
              <ArrowRight size={16} className="rs-card-arrow" aria-hidden="true" />
            </NavLink>
          );
        })}
      </div>
    </div>
  );
}

const RS_CSS = `
.rs-subtitle { margin: 4px 0 0; font-size: 12px; color: var(--muted); line-height: 1.5; }
.rs-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
.rs-card { display: flex; align-items: flex-start; gap: 12px; padding: 16px; border-radius: 14px; border: 1px solid var(--soft); background: var(--panel); color: var(--text); text-decoration: none; transition: border-color 120ms ease, transform 120ms ease; }
.rs-card:hover { border-color: var(--brand); transform: translateY(-1px); }
.rs-card-ico { width: 36px; height: 36px; flex-shrink: 0; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; background: rgba(124,92,255,0.12); border: 1px solid rgba(124,92,255,0.3); color: var(--brand); }
.rs-card-body { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; }
.rs-card-title { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 800; }
.rs-card-count { font-size: 11px; font-weight: 700; padding: 1px 7px; border-radius: 999px; background: rgba(255,255,255,0.06); color: var(--muted); font-variant-numeric: tabular-nums; }
.rs-card-desc { font-size: 12px; color: var(--muted); line-height: 1.5; }
.rs-card-arrow { flex-shrink: 0; color: var(--muted); margin-top: 2px; }
@media (max-width: 520px) { .rs-grid { grid-template-columns: 1fr; } }
`;
if (typeof document !== 'undefined' && !document.getElementById('rs-styles')) {
  const style = document.createElement('style');
  style.id = 'rs-styles';
  style.textContent = RS_CSS;
  document.head.appendChild(style);
}
