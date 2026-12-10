// MARKET — Breadth Hub. Explica o que é breadth e reúne: amplitude do mercado,
// breadth por setor, temas e fatores (antes eram 3 abas separadas).
import React, { useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import { changeClass, fmtPct, injectMarketStyles } from './marketUi';
import type { BasketScore, BreadthDetail } from '@apps/lib/db';

function Kpi({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div className="mk-kpi">
      <div className="mk-kpi-label">{label}</div>
      <div className="mk-kpi-value" style={color ? { color } : undefined}>{value}</div>
      {sub && <div className="mk-kpi-sub">{sub}</div>}
    </div>
  );
}

function BasketMini({ b }: { b: BasketScore }) {
  const breadth = b.breadth * 100;
  return (
    <div className="mk-bh-mini">
      <div className="mk-basket-head">
        <span className="mk-basket-name">{b.label}</span>
        <span className={changeClass(b.avgChangePct)}>{fmtPct(b.avgChangePct)}</span>
      </div>
      <div className="mk-basket-bar" aria-hidden="true">
        <span
          className="mk-basket-bar-fill"
          style={{ width: `${breadth.toFixed(0)}%`, background: breadth >= 50 ? 'var(--green, #2ecc71)' : 'var(--red, #e74c3c)' }}
        />
      </div>
      <div className="mk-basket-meta">
        <span>{breadth.toFixed(0)}% em alta</span>
        <span className={changeClass(b.relToBench)}>rel SPY {fmtPct(b.relToBench, 1)}</span>
        <span>{b.n} ativos</span>
      </div>
    </div>
  );
}

interface MarketBreadthHubProps {
  breadth: BreadthDetail;
  themes: BasketScore[];
  factors: BasketScore[];
  at?: string | null;
  loading?: boolean;
  stale?: boolean;
  error?: string | null;
  onRefresh?: () => void;
}

export default function MarketBreadthHub({
  breadth, themes, factors, at, loading = false, stale = false, error = null, onRefresh,
}: MarketBreadthHubProps) {
  useEffect(() => { injectMarketStyles(); }, []);
  const maxCount = Math.max(1, ...breadth.distribution.map((d) => d.count));
  const volPct = breadth.volumeRatio != null ? breadth.volumeRatio * 100 : null;

  return (
    <div className="mk-page">
      <div className="mk-toolbar">
        <span className="mk-status">
          <span className={`mk-live-dot${stale ? ' stale' : ''}`} aria-hidden="true" />
          {stale ? 'Dados em cache' : `Breadth · ${breadth.total} ações`}
        </span>
        {at && <span className="mk-status">atualizado {new Date(at).toLocaleTimeString('pt-BR')}</span>}
        <span className="mk-toolbar-spacer" />
        {onRefresh && (
          <button type="button" className="mk-btn" onClick={onRefresh} disabled={loading} aria-busy={loading}>
            <RefreshCw size={14} /> {loading ? 'Atualizando…' : 'Atualizar'}
          </button>
        )}
      </div>

      {error && <div className="cmd-warn" role="alert">Feed indisponível ({error}). Mostrando cache quando houver.</div>}

      <div className="mk-note">
        <strong>O que é breadth?</strong> Mede a <em>participação</em> do mercado no movimento: quantas ações
        sobem vs caem (e quantos setores). Breadth forte confirma o índice; breadth fraco mostra um rally
        estreito (poucos puxando). Temas e fatores mostram <em>onde</em> o dinheiro está rotacionando.
      </div>

      <div className="mk-kpis">
        <Kpi
          label="% de ações em alta"
          value={`${(breadth.pctAbove * 100).toFixed(0)}%`}
          sub={`${breadth.advancers} ↑ · ${breadth.decliners} ↓ · ${breadth.unchanged} =`}
          color={breadth.pctAbove >= 0.5 ? 'var(--green, #2ecc71)' : 'var(--red, #e74c3c)'}
        />
        <Kpi
          label="Linha A/D"
          value={`${breadth.adLine >= 0 ? '+' : ''}${breadth.adLine}`}
          sub="avanços − quedas"
          color={breadth.adLine >= 0 ? 'var(--green, #2ecc71)' : 'var(--red, #e74c3c)'}
        />
        <Kpi
          label="Volume em alta"
          value={volPct != null ? `${volPct.toFixed(0)}%` : '—'}
          sub="fração do volume nas altas"
          color={volPct != null && volPct >= 50 ? 'var(--green, #2ecc71)' : 'var(--red, #e74c3c)'}
        />
        <Kpi
          label="Variação média"
          value={fmtPct(breadth.avgChangePct)}
          sub={`mediana ${fmtPct(breadth.medianChangePct)}`}
          color={breadth.avgChangePct >= 0 ? 'var(--green, #2ecc71)' : 'var(--red, #e74c3c)'}
        />
      </div>

      <div className="mk-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))' }}>
        <section className="mk-group" aria-label="Distribuição das variações">
          <div className="mk-group-head">
            <span className="mk-group-title">Distribuição das variações (nº de ações)</span>
          </div>
          <div className="mk-dist">
            {breadth.distribution.map((d) => (
              <div key={d.label} className="mk-dist-col">
                <span className="mk-dist-count">{d.count}</span>
                <span
                  className="mk-dist-bar"
                  style={{ height: `${Math.max(4, (d.count / maxCount) * 100)}%`, background: d.up ? 'var(--green, #2ecc71)' : 'var(--red, #e74c3c)' }}
                  aria-hidden="true"
                />
                <span className="mk-dist-label">{d.label}</span>
              </div>
            ))}
          </div>
        </section>

        {breadth.sectors.length > 0 && (
          <section className="mk-group" aria-label="Breadth por setor">
            <div className="mk-group-head">
              <span className="mk-group-title">Breadth por setor · % acima do fechamento anterior</span>
            </div>
            {[...breadth.sectors].sort((a, b) => b.pctAbove - a.pctAbove).map((b) => (
              <div key={b.id} className="mk-breadth-row">
                <span className="mk-breadth-name">{b.label}</span>
                <span className="mk-breadth-bar" aria-hidden="true">
                  <span className="mk-breadth-fill" style={{ width: `${(b.pctAbove * 100).toFixed(0)}%` }} />
                </span>
                <span className="mk-breadth-pct">
                  {(b.pctAbove * 100).toFixed(0)}%
                  <span className={changeClass(b.etfChangePct)} style={{ marginLeft: 8 }}>{fmtPct(b.etfChangePct, 1)}</span>
                </span>
              </div>
            ))}
          </section>
        )}
      </div>

      <section className="mk-group" aria-label="Temas">
        <div className="mk-group-head">
          <span className="mk-group-title">Temas · onde o dinheiro está rotacionando</span>
        </div>
        {themes.length === 0 ? <div className="mk-empty">Sem dados de temas.</div> : (
          <div className="mk-bh-list">
            {themes.map((b) => <BasketMini key={b.id} b={b} />)}
          </div>
        )}
      </section>

      <section className="mk-group" aria-label="Fatores">
        <div className="mk-group-head">
          <span className="mk-group-title">Fatores · estilos que estão funcionando</span>
        </div>
        {factors.length === 0 ? <div className="mk-empty">Sem dados de fatores.</div> : (
          <div className="mk-bh-list">
            {factors.map((b) => <BasketMini key={b.id} b={b} />)}
          </div>
        )}
      </section>
    </div>
  );
}
