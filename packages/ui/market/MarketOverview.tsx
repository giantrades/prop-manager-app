// MARKET — Environment (visão cross-asset). Explica o que é cada bloco e resume o dia.
// Apresentação pura: recebe grupos/risco/breadth já calculados pelo motor.
import React, { useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import Sparkline from './Sparkline';
import { changeClass, fmtPct, fmtPrice, injectMarketStyles, isStale } from './marketUi';
import type { BreadthRow, MarketQuote, OverviewGroup, RiskComposite } from '@apps/lib/db';

export interface OverviewSummary {
  advancers: number;
  decliners: number;
  total: number;
  sectorsUp: number;
  sectorsTotal: number;
}

interface MarketOverviewProps {
  groups: OverviewGroup[];
  risk: RiskComposite;
  breadth: BreadthRow[];
  summary: OverviewSummary;
  vix: MarketQuote | null;
  at?: string | null;
  loading?: boolean;
  stale?: boolean;
  error?: string | null;
  onRefresh?: () => void;
}

const GROUP_HINT: Record<string, string> = {
  indices: 'Termômetro de risco',
  sectors: 'Rotação setorial',
  rates: 'Custo do dinheiro e crédito',
  fx: 'Dólar e fluxo global',
  commodities: 'Inflação e crescimento',
  crypto: 'Apetite especulativo',
};

function Kpi({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div className="mk-kpi">
      <div className="mk-kpi-label">{label}</div>
      <div className="mk-kpi-value" style={color ? { color } : undefined}>{value}</div>
      {sub && <div className="mk-kpi-sub">{sub}</div>}
    </div>
  );
}

function QuoteRow({ symbol, label, quote }: { symbol: string; label: string; quote: MarketQuote | null }) {
  const chg = quote?.changePct ?? null;
  return (
    <div className="mk-row">
      <div className="mk-row-name">
        <span className="mk-row-sym">
          {symbol}
          {isStale(quote) && <span className="mk-stale-tag">cache</span>}
        </span>
        <span className="mk-row-label">{label}</span>
      </div>
      <div className="mk-row-spark">
        {quote && quote.series.length > 1 ? (
          <Sparkline series={quote.series} changePct={chg} width={78} height={24} ariaLabel={`${symbol} sparkline`} />
        ) : null}
      </div>
      <div className="mk-row-price">{fmtPrice(quote?.price ?? null)}</div>
      <div className={`mk-row-chg ${changeClass(chg)}`}>{fmtPct(chg)}</div>
    </div>
  );
}

function findQuote(groups: OverviewGroup[], symbol: string): MarketQuote | null {
  for (const g of groups) {
    const row = g.rows.find((r) => r.symbol === symbol);
    if (row) return row.quote;
  }
  return null;
}

function groupAvg(g: OverviewGroup): number | null {
  const nums = g.rows.map((r) => r.quote?.changePct).filter((v): v is number => typeof v === 'number');
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
}

export default function MarketOverview({
  groups, risk, breadth, summary, vix, at, loading = false, stale = false, error = null, onRefresh,
}: MarketOverviewProps) {
  useEffect(() => { injectMarketStyles(); }, []);

  const breadthPct = summary.total > 0 ? summary.advancers / summary.total : 0;
  const riskColor = risk.label === 'RISK-ON' ? 'var(--green, #2ecc71)' : risk.label === 'RISK-OFF' ? 'var(--red, #e74c3c)' : 'var(--muted, #a1a7b3)';
  const breadthColor = breadthPct >= 0.5 ? 'var(--green, #2ecc71)' : 'var(--red, #e74c3c)';

  const spx = findQuote(groups, 'SPY');
  const ndx = findQuote(groups, 'QQQ');
  const dxy = findQuote(groups, 'DX-Y.NYB');
  const gold = findQuote(groups, 'GC=F');
  const btc = findQuote(groups, 'BTC-USD');

  const riskSentence =
    risk.label === 'RISK-ON' ? 'Apetite a risco ligado: ações e crédito ajudando.'
      : risk.label === 'RISK-OFF' ? 'Apetite a risco desligado: postura defensiva.'
        : 'Mercado misto: sinais sem confirmação clara.';

  const sectorLine = (() => {
    const valid = breadth.filter((b) => b.etfChangePct != null);
    if (valid.length === 0) return null;
    const sorted = [...valid].sort((a, b) => (b.etfChangePct ?? 0) - (a.etfChangePct ?? 0));
    const top = sorted[0];
    const bottom = sorted[sorted.length - 1];
    return `Melhor setor: ${top.label} ${fmtPct(top.etfChangePct, 1)} · Pior: ${bottom.label} ${fmtPct(bottom.etfChangePct, 1)}`;
  })();

  return (
    <div className="mk-page">
      <div className="mk-toolbar">
        <span className="mk-status">
          <span className={`mk-live-dot${stale ? ' stale' : ''}`} aria-hidden="true" />
          {stale ? 'Dados em cache (feed indisponível)' : 'Ao vivo · Yahoo Finance'}
        </span>
        {at && <span className="mk-status">atualizado {new Date(at).toLocaleTimeString('pt-BR')}</span>}
        <span className="mk-toolbar-spacer" />
        {onRefresh && (
          <button type="button" className="mk-btn" onClick={onRefresh} disabled={loading} aria-busy={loading}>
            <RefreshCw size={14} /> {loading ? 'Atualizando…' : 'Atualizar'}
          </button>
        )}
      </div>

      {error && (
        <div className="cmd-warn" role="alert">
          Feed de mercado indisponível ({error}). Exibindo o último valor em cache quando houver.
        </div>
      )}

      <div className="mk-note">
        <strong>Environment</strong> = visão cross-asset do dia. Cada bloco é um grupo (índices,
        setores, juros/crédito, câmbio, commodities, cripto). A cor é a variação do dia; a
        sparkline mostra os últimos 5 dias.
      </div>

      <div className="mk-kpis">
        <Kpi label="Regime de risco" value={risk.label} sub="ações + crédito + vol + dólar" color={riskColor} />
        <Kpi label="Ações em alta" value={`${(breadthPct * 100).toFixed(0)}%`} sub={`${summary.advancers} de ${summary.total} papéis`} color={breadthColor} />
        <Kpi label="Setores em alta" value={`${summary.sectorsUp}/${summary.sectorsTotal}`} sub="ETFs SPDR vs fech. anterior" />
        <Kpi label="VIX" value={fmtPrice(vix?.price ?? null, 2)} sub={vix ? `volatilidade · ${fmtPct(vix.changePct)}` : 'volatilidade'} color={vix?.changePct != null && vix.changePct > 0 ? 'var(--red, #e74c3c)' : 'var(--green, #2ecc71)'} />
      </div>

      <section className="mk-group" aria-label="Leitura do dia">
        <div className="mk-group-head">
          <span className="mk-group-title">Leitura do dia</span>
        </div>
        <div className="mk-summary">
          <div className="mk-summary-line">
            <span className="mk-summary-dot" style={{ background: riskColor }} aria-hidden="true" />
            <span><strong>{risk.label}.</strong> {riskSentence}</span>
          </div>
          <div className="mk-summary-line">
            <span className="mk-summary-dot" style={{ background: 'var(--accent, #4f8cff)' }} aria-hidden="true" />
            <span>
              S&P <span className={changeClass(spx?.changePct)}>{fmtPct(spx?.changePct, 1)}</span>
              {' · '}Nasdaq <span className={changeClass(ndx?.changePct)}>{fmtPct(ndx?.changePct, 1)}</span>
              {' · '}DXY <span className={changeClass(dxy?.changePct)}>{fmtPct(dxy?.changePct, 1)}</span>
              {' · '}Ouro <span className={changeClass(gold?.changePct)}>{fmtPct(gold?.changePct, 1)}</span>
              {' · '}BTC <span className={changeClass(btc?.changePct)}>{fmtPct(btc?.changePct, 1)}</span>
            </span>
          </div>
          {sectorLine && (
            <div className="mk-summary-line">
              <span className="mk-summary-dot" style={{ background: 'var(--muted, #a1a7b3)' }} aria-hidden="true" />
              <span>{sectorLine}</span>
            </div>
          )}
        </div>
      </section>

      <div className="mk-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))' }}>
        {groups.map((g) => {
          const avg = groupAvg(g);
          return (
            <section key={g.id} className="mk-group" aria-label={g.label}>
              <div className="mk-group-head">
                <span className="mk-group-title">
                  {g.label}
                  {GROUP_HINT[g.id] && <span className="mk-group-hint"> · {GROUP_HINT[g.id]}</span>}
                </span>
                <span className="mk-group-breadth">
                  <span className={changeClass(avg)}>{fmtPct(avg, 1)}</span>
                  <span style={{ marginLeft: 8 }}>
                    <span className="mk-up">{g.advancers}</span>
                    {' / '}
                    <span className="mk-down">{g.decliners}</span>
                  </span>
                </span>
              </div>
              {g.rows.map((r) => (
                <QuoteRow key={r.symbol} symbol={r.symbol} label={r.label} quote={r.quote} />
              ))}
            </section>
          );
        })}
      </div>

      <div className="mk-note">
        Verde = alta no dia; vermelho = queda. Passe o mouse para ver detalhes. Para profundidade
        setorial use <strong>Heatmap</strong>; para amplitude e rotação use <strong>Breadth</strong>.
      </div>
    </div>
  );
}
