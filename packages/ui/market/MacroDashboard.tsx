// MACRO — Dashboard principal: pulso de risco, leitura do dia, cartões por grupo,
// alerts objetivos, breadth intraday e movers. Sem o gráfico multi-linha confuso.
import React, { useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import Sparkline from './Sparkline';
import { changeClass, fmtPct, fmtPrice, injectMarketStyles } from './marketUi';
import type {
  IntradayBreadth,
  MacroGroup,
  MacroMover,
  MacroPulse,
  MacroSummaryLine,
  MarketAlert,
} from '@apps/lib/db';

const SEV_CLASS: Record<string, string> = { high: 'mk-imp-high', med: 'mk-imp-med', low: 'mk-imp-low' };
const SEV_LABEL: Record<string, string> = { high: 'Alta', med: 'Média', low: 'Baixa' };

function toneColor(tone: 'pos' | 'neg' | 'neu'): string {
  return tone === 'pos' ? 'var(--green, #2ecc71)' : tone === 'neg' ? 'var(--red, #e74c3c)' : 'var(--muted, #a1a7b3)';
}

function fmtSummaryItem(item: MacroSummaryLine['items'][number]): string {
  if (item.bp != null && item.value != null) {
    return `${item.label} ${item.value.toFixed(2)}% (${item.bp >= 0 ? '+' : ''}${item.bp.toFixed(0)}bp)`;
  }
  if (item.value != null) return `${item.label} ${item.value.toFixed(2)}`;
  return `${item.label} ${fmtPct(item.changePct, 1)}`;
}

interface MacroDashboardProps {
  groups: MacroGroup[];
  summary: MacroSummaryLine[];
  pulse: MacroPulse;
  movers: { up: MacroMover[]; down: MacroMover[] };
  alerts: MarketAlert[];
  intraday: IntradayBreadth | null;
  at?: string | null;
  loading?: boolean;
  stale?: boolean;
  error?: string | null;
  onRefresh?: () => void;
}

export default function MacroDashboard({
  groups, summary, pulse, movers, alerts, intraday, at, loading = false, stale = false, error = null, onRefresh,
}: MacroDashboardProps) {
  useEffect(() => { injectMarketStyles(); }, []);
  const pulseClass = pulse.label === 'RISK-ON' ? 'pos' : pulse.label === 'RISK-OFF' ? 'neg' : 'neu';
  const intradayMax = intraday ? Math.max(0.001, ...intraday.rows.map((r) => Math.abs(r.changePct ?? 0))) : 1;

  return (
    <div className="mk-page">
      <div className="mk-toolbar">
        <span className="mk-status">
          <span className={`mk-live-dot${stale ? ' stale' : ''}`} aria-hidden="true" />
          {stale ? 'Dados em cache' : 'Macro ao vivo'}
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
        <strong>Macro</strong> = o que está acontecendo agora. O pulso resume ações, vol, crédito,
        dólar e juros; abaixo, os grupos mostram preço, variação e sparkline de 5 dias.
      </div>

      <div className="mk-pulse">
        <span className={`mk-pulse-chip ${pulseClass}`}>
          {pulse.label} · {(pulse.score * 100).toFixed(0)}
        </span>
        {pulse.signals.map((s) => (
          <span key={s.id} className={`mk-pulse-chip ${s.tone}`}>
            {s.label}: {s.reading}
          </span>
        ))}
      </div>

      <section className="mk-group" aria-label="Leitura do dia">
        <div className="mk-group-head">
          <span className="mk-group-title">Leitura do dia</span>
        </div>
        <div className="mk-summary">
          {summary.map((line) => (
            <div key={line.id} className="mk-summary-line">
              <span className="mk-summary-dot" style={{ background: toneColor(line.tone) }} aria-hidden="true" />
              <span>
                <strong>{line.label}:</strong>{' '}
                {line.items.map((it) => fmtSummaryItem(it)).join(' · ')}
              </span>
            </div>
          ))}
        </div>
      </section>

      {alerts.length > 0 && (
        <section className="mk-group" aria-label="Alertas">
          <div className="mk-group-head">
            <span className="mk-group-title">Alertas objetivos</span>
          </div>
          <div className="mk-events">
            {alerts.map((a) => (
              <div key={a.id} className="mk-alert-row">
                <span className={`mk-imp ${SEV_CLASS[a.severity] ?? 'mk-imp-low'}`}>{SEV_LABEL[a.severity] ?? a.severity}</span>
                <span>
                  <span className={`mk-alert-title ${a.tone === 'pos' ? 'mk-up' : a.tone === 'neg' ? 'mk-down' : 'mk-flat'}`}>{a.title}</span>
                  <span className="mk-alert-detail"> — {a.detail}</span>
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {groups.map((g) => (
        <section key={g.id} className="mk-group" aria-label={g.label}>
          <div className="mk-group-head">
            <span className="mk-group-title">{g.label}</span>
          </div>
          <div className="mk-asset-grid">
            {g.rows.map((r) => (
              <div key={r.symbol} className="mk-asset-card">
                <div className="mk-asset-head">
                  <span className="mk-asset-label">{r.label}</span>
                  <span className="mk-asset-sym">{r.symbol}</span>
                </div>
                <span className="mk-asset-price">
                  {r.unit === 'yield' ? `${r.price.toFixed(2)}%` : fmtPrice(r.price)}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span className={`mk-asset-chg ${changeClass(r.changePct)}`}>{fmtPct(r.changePct, 2)}</span>
                  {r.series.length > 1 && (
                    <Sparkline series={r.series} changePct={r.changePct} width={70} height={22} ariaLabel={`${r.label} sparkline`} />
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}

      {intraday && intraday.total > 0 && (
        <section className="mk-group" aria-label="Breadth intraday">
          <div className="mk-group-head">
            <span className="mk-group-title">Sessão (intraday) · {(intraday.pctUp * 100).toFixed(0)}% acima do open</span>
            <span className="mk-group-breadth">
              <span className="mk-up">{intraday.advancers}</span>
              {' / '}
              <span className="mk-down">{intraday.decliners}</span>
            </span>
          </div>
          <div className="mk-live-rows">
            {intraday.rows.slice(0, 8).map((r) => {
              const v = r.changePct ?? 0;
              const w = (Math.abs(v) / intradayMax) * 50;
              return (
                <div key={r.symbol} className="mk-live-row">
                  <span>{r.label}</span>
                  <span className="mk-live-bar" aria-hidden="true">
                    <span
                      className="mk-live-fill"
                      style={{
                        left: '50%',
                        width: `${w}%`,
                        transform: v < 0 ? 'translateX(-100%)' : undefined,
                        background: v >= 0 ? 'var(--green, #2ecc71)' : 'var(--red, #e74c3c)',
                      }}
                    />
                  </span>
                  <span className={`mk-num ${changeClass(r.changePct)}`}>{fmtPct(r.changePct, 2)}</span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section className="mk-group" aria-label="Maiores movimentos">
        <div className="mk-group-head">
          <span className="mk-group-title">Maiores movimentos do painel</span>
        </div>
        <div className="mk-macro-movers">
          <div>
            <div className="mk-field-label" style={{ marginBottom: 4 }}>Altas</div>
            {movers.up.map((m) => (
              <div key={`up-${m.symbol}`} className="mk-macro-mover-row">
                <span>{m.label}</span>
                <span className="mk-up">{fmtPct(m.changePct, 2)}</span>
              </div>
            ))}
          </div>
          <div>
            <div className="mk-field-label" style={{ marginBottom: 4 }}>Baixas</div>
            {movers.down.map((m) => (
              <div key={`down-${m.symbol}`} className="mk-macro-mover-row">
                <span>{m.label}</span>
                <span className="mk-down">{fmtPct(m.changePct, 2)}</span>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
