// MARKET — Juros, curva Treasury e volatilidade em uma página só (substitui as
// antigas abas separadas de juros, curva e vol regime).
import React, { useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';
import { changeClass, fmtPct, fmtPrice, injectMarketStyles } from './marketUi';
import type { CreditStress, RateRow, VolRegime, YieldPoint, YieldSpreads } from '@apps/lib/db';

function Kpi({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div className="mk-kpi">
      <div className="mk-kpi-label">{label}</div>
      <div className="mk-kpi-value" style={color ? { color } : undefined}>{value}</div>
      {sub && <div className="mk-kpi-sub">{sub}</div>}
    </div>
  );
}

function spreadColor(v: number | null): string {
  if (v == null) return 'var(--muted, #a1a7b3)';
  return v < 0 ? 'var(--red, #e74c3c)' : 'var(--green, #2ecc71)';
}

function fmtBp(v: number | null): string {
  if (v == null || Number.isNaN(v)) return '—';
  return `${v >= 0 ? '+' : ''}${(v * 100).toFixed(0)} bp`;
}

interface MacroRatesVolProps {
  rows: RateRow[];
  credit: CreditStress;
  curve: YieldPoint[];
  spreads: YieldSpreads;
  vol: VolRegime;
  at?: string | null;
  loading?: boolean;
  stale?: boolean;
  error?: string | null;
  onRefresh?: () => void;
}

export default function MacroRatesVol({
  rows, credit, curve, spreads, vol, at, loading = false, stale = false, error = null, onRefresh,
}: MacroRatesVolProps) {
  useEffect(() => { injectMarketStyles(); }, []);
  const riskColor = credit.riskAppetite == null ? undefined : credit.riskAppetite >= 0 ? 'var(--green, #2ecc71)' : 'var(--red, #e74c3c)';
  const regimeColor =
    vol.regime === 'ALTA' ? 'var(--red, #e74c3c)' :
    vol.regime === 'ELEVADA' ? 'var(--yellow, #e1b12c)' :
    vol.regime === 'NORMAL' ? 'var(--text, #e7eaf0)' : 'var(--green, #2ecc71)';
  const structColor = vol.structure === 'BACKWARDATION' ? 'var(--red, #e74c3c)' : 'var(--green, #2ecc71)';

  return (
    <div className="mk-page">
      <div className="mk-toolbar">
        <span className="mk-status">
          <span className={`mk-live-dot${stale ? ' stale' : ''}`} aria-hidden="true" />
          {stale ? 'Dados em cache' : 'Juros, curva e volatilidade'}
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

      <section className="mk-group" aria-label="Juros e crédito">
        <div className="mk-group-head">
          <span className="mk-group-title">Juros &amp; crédito</span>
        </div>
        <div className="mk-kpis">
          <Kpi label="Apetite a risco (crédito)" value={credit.label} sub="HY vs Treasury" color={riskColor} />
          <Kpi label="High yield (1m)" value={fmtPct(credit.hyg1m)} sub="HYG" color={credit.hyg1m != null && credit.hyg1m >= 0 ? 'var(--green, #2ecc71)' : 'var(--red, #e74c3c)'} />
          <Kpi label="Investment grade (1m)" value={fmtPct(credit.lqd1m)} sub="LQD" />
          <Kpi label="Treasury longo (1m)" value={fmtPct(credit.tlt1m)} sub="TLT" />
        </div>
        <div className="mk-table">
          <div className="mk-table-head">
            <span>Instrumento</span>
            <span className="mk-num">Último</span>
            <span className="mk-num">1d</span>
            <span className="mk-num">Período</span>
          </div>
          {rows.map((r) => (
            <div key={r.symbol} className="mk-table-row">
              <span className="mk-table-name">
                <span className="mk-table-sym">{r.label}</span>
                <span className="mk-table-sub">{r.symbol}</span>
              </span>
              <span className="mk-num">{r.kind === 'yield' ? (r.value != null ? `${r.value.toFixed(2)}%` : '—') : fmtPrice(r.value)}</span>
              <span className={`mk-num ${changeClass(r.change1d)}`}>{fmtPct(r.change1d, 2)}</span>
              <span className={`mk-num ${r.changeBp != null ? (r.changeBp >= 0 ? 'mk-up' : 'mk-down') : changeClass(r.changePeriod)}`}>
                {r.kind === 'yield' && r.changeBp != null ? `${r.changeBp >= 0 ? '+' : ''}${r.changeBp.toFixed(0)} bp` : fmtPct(r.changePeriod, 2)}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="mk-group" aria-label="Curva de juros">
        <div className="mk-group-head">
          <span className="mk-group-title">Curva US Treasury</span>
        </div>
        <div className="mk-kpis">
          <Kpi label="10y − 3m" value={spreads.s10m3m != null ? `${spreads.s10m3m.toFixed(2)}%` : '—'} sub={spreads.inverted ? 'curva invertida' : 'curva positiva'} color={spreadColor(spreads.s10m3m)} />
          <Kpi label="30y − 10y" value={spreads.s30m10 != null ? `${spreads.s30m10.toFixed(2)}%` : '—'} sub="prêmio de prazo longo" color={spreadColor(spreads.s30m10)} />
          <Kpi label="10y − 5y" value={spreads.s10m5 != null ? `${spreads.s10m5.toFixed(2)}%` : '—'} sub="inclinação intermediária" color={spreadColor(spreads.s10m5)} />
          <Kpi label="10y" value={spreads.y10 != null ? `${spreads.y10.toFixed(2)}%` : '—'} sub="yield de referência" />
        </div>
        {curve.length < 2 ? (
          <div className="mk-empty">Sem dados de yield ainda.</div>
        ) : (
          <>
            <div style={{ width: '100%', height: 260 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={curve} margin={{ top: 10, right: 14, bottom: 0, left: -14 }}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="2 4" />
                  <XAxis dataKey="label" tick={{ fill: 'var(--muted, #a1a7b3)', fontSize: 11 }} tickLine={false} axisLine={false} />
                  <YAxis domain={['auto', 'auto']} tick={{ fill: 'var(--muted, #a1a7b3)', fontSize: 10 }} tickLine={false} axisLine={false} width={44} tickFormatter={(v) => `${Number(v).toFixed(1)}%`} />
                  <Tooltip
                    contentStyle={{ background: 'rgba(18,20,26,0.96)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8, fontSize: 12 }}
                    formatter={(v) => [`${Number(v).toFixed(2)}%`, 'Yield']}
                  />
                  <Line type="monotone" dataKey="value" stroke="#4f8cff" strokeWidth={2.2} dot={{ r: 3 }} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <div className="mk-table">
              <div className="mk-table-head">
                <span>Vencimento</span>
                <span className="mk-num">Yield</span>
                <span className="mk-num">Período</span>
              </div>
              {curve.map((p) => (
                <div key={p.symbol} className="mk-table-row">
                  <span className="mk-table-name">
                    <span className="mk-table-sym">{p.label}</span>
                    <span className="mk-table-sub">{p.symbol}</span>
                  </span>
                  <span className="mk-num">{p.value.toFixed(2)}%</span>
                  <span className={`mk-num ${p.changeBp == null ? 'mk-flat' : p.changeBp >= 0 ? 'mk-up' : 'mk-down'}`}>{fmtBp(p.changeBp)}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </section>

      <section className="mk-group" aria-label="Volatilidade">
        <div className="mk-group-head">
          <span className="mk-group-title">Volatilidade</span>
        </div>
        <div className="mk-kpis">
          <Kpi label="VIX" value={vol.vix != null ? vol.vix.toFixed(2) : '—'} sub="índice de volatilidade" color={regimeColor} />
          <Kpi label="Regime" value={vol.regime} sub="por nível de VIX" color={regimeColor} />
          <Kpi label="Estrutura" value={vol.structure} sub="VIX vs 3M" color={structColor} />
          <Kpi label="VIX / VIX3M" value={vol.contangoRatio != null ? vol.contangoRatio.toFixed(3) : '—'} sub={vol.structure === 'CONTANGO' ? 'normal (contango)' : 'estresse (backwardation)'} />
        </div>
        <div className="mk-table">
          <div className="mk-table-head">
            <span>Índice</span>
            <span className="mk-num">Valor</span>
            <span className="mk-num">1d</span>
          </div>
          {vol.term.map((t) => (
            <div key={t.symbol} className="mk-table-row">
              <span className="mk-table-name">
                <span className="mk-table-sym">{t.label}</span>
                <span className="mk-table-sub">{t.symbol}</span>
              </span>
              <span className="mk-num">{t.value != null ? t.value.toFixed(2) : '—'}</span>
              <span className={`mk-num ${changeClass(t.changePct)}`}>{fmtPct(t.changePct, 2)}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
