// OptionSmile — IV por strike (smile/skew) de um vencimento + estrutura a termo (IV ATM por
// vencimento). IV vem da cadeia (bridge/manual) ou calculada localmente (marcada). Sem
// fórmula aqui. Cores só por variável CSS.
// Fonte: DOCS/10_MODULES/options/00-spec.md (sub-aba Smile).
import React, { useMemo, useState } from 'react';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine } from 'recharts';
import { ChartLegend, CHART_MARGIN, CHART_GRID_STROKE, CHART_TOOLTIP_STYLE } from '../chartUi';

import type { OptionChainQuote } from '@apps/lib/db';
import { ensureOptionStyles } from './optionStyles';

ensureOptionStyles();

interface Props {
  quotes: OptionChainQuote[];
  spots?: Record<string, number>;
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

export default function OptionSmile({ quotes, spots }: Props) {
  const underlyings = useMemo(() => [...new Set(quotes.map((q) => q.underlying))].sort(), [quotes]);
  const [underlying, setUnderlying] = useState('');
  const activeUnderlying = underlyings.includes(underlying) ? underlying : underlyings[0] || '';
  const spot = spots?.[activeUnderlying];
  const expiries = useMemo(
    () => [...new Set(quotes.filter((q) => q.underlying === activeUnderlying).map((q) => q.expiry))].sort(),
    [quotes, activeUnderlying],
  );
  const [expiry, setExpiry] = useState('');
  const activeExpiry = expiries.includes(expiry) ? expiry : expiries[0] || '';

  const data = useMemo(() => {
    const forExp = quotes.filter((q) => q.underlying === activeUnderlying && q.expiry === activeExpiry && q.iv != null);
    const strikes = [...new Set(forExp.map((q) => q.strike))].sort((a, b) => a - b);
    return strikes.map((strike) => ({
      strike,
      call: (forExp.find((q) => q.strike === strike && q.right === 'call')?.iv ?? null) as number | null,
      put: (forExp.find((q) => q.strike === strike && q.right === 'put')?.iv ?? null) as number | null,
    }));
  }, [quotes, activeUnderlying, activeExpiry]);

  // Estrutura a termo: IV do strike mais próximo do spot em cada vencimento (média call/put).
  const term = useMemo(() => {
    if (!(spot && spot > 0)) return [];
    const out: Array<{ expiry: string; iv: number }> = [];
    for (const exp of expiries) {
      const rows = quotes.filter((q) => q.underlying === activeUnderlying && q.expiry === exp && q.iv != null);
      if (rows.length === 0) continue;
      const nearest = rows.reduce((b, q) => (Math.abs(q.strike - spot) < Math.abs(b.strike - spot) ? q : b), rows[0]).strike;
      const atm = rows.filter((q) => q.strike === nearest).map((q) => q.iv as number);
      out.push({ expiry: exp, iv: atm.reduce((s, v) => s + v, 0) / atm.length });
    }
    return out;
  }, [quotes, activeUnderlying, expiries, spot]);

  if (quotes.length === 0) {
    return <div className="card opx-empty" role="status"><b>Sem cadeia para o smile</b><span>Cadastre cotações com IV (ou com bid/ask + spot, que calculam a IV).</span></div>;
  }

  const hasData = data.some((d) => d.call != null || d.put != null);

  return (
    <div className="opx-stack">
      <div className="opx-row">
        <label className="opx-field"><span>Ativo</span>
          <select className="select" value={activeUnderlying} onChange={(e) => { setUnderlying(e.target.value); setExpiry(''); }}>
            {underlyings.map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
        </label>
        <label className="opx-field"><span>Vencimento</span>
          <select className="select" value={activeExpiry} onChange={(e) => setExpiry(e.target.value)}>
            {expiries.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </label>
        {spot != null && <span className="opx-muted opx-small">spot ≈ {spot.toFixed(2)}</span>}
      </div>

      {hasData ? (
        <div className="card opx-panel">
          <span className="opx-title">Smile — IV por strike</span>
          <div className="chart-box">
            <ResponsiveContainer width="100%" height={260}>
              <LineChart data={data} margin={CHART_MARGIN}>
                <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_STROKE} vertical={false} />
                <XAxis dataKey="strike" type="number" domain={['dataMin', 'dataMax']} tick={{ fontSize: 11, fill: '#a1a7b3' }} tickLine={false} axisLine={{ stroke: 'rgba(255,255,255,0.12)' }} tickMargin={8} tickFormatter={(v: number) => v.toFixed(0)} />
                <YAxis tick={{ fontSize: 11, fill: '#a1a7b3' }} tickLine={false} axisLine={false} tickMargin={6} tickFormatter={(v: number) => `${(v * 100).toFixed(0)}%`} width={46} />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} formatter={(v: number) => pct(v)} labelFormatter={(v: number) => `Strike ${Number(v).toFixed(2)}`} />
                {spot != null && <ReferenceLine x={spot} stroke="#3498db" strokeDasharray="4 4" />}
                <Line type="monotone" dataKey="call" name="Call IV" stroke="#2ecc71" strokeWidth={2} dot={{ r: 3 }} connectNulls isAnimationActive={false} />
                <Line type="monotone" dataKey="put" name="Put IV" stroke="#e74c3c" strokeWidth={2} dot={{ r: 3 }} connectNulls isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
            <ChartLegend
              align="center"
              items={[
                { name: 'Call IV', color: '#2ecc71', shape: 'line' },
                { name: 'Put IV', color: '#e74c3c', shape: 'line' },
              ]}
            />
          </div>
        </div>
      ) : (
        <div className="card opx-empty">Sem IV disponível para este vencimento.</div>
      )}

      {term.length >= 2 ? (
        <div className="card opx-panel">
          <span className="opx-title">Estrutura a termo — IV ATM por vencimento</span>
          <div className="chart-box">
            <ResponsiveContainer width="100%" height={200}>
              <LineChart data={term} margin={CHART_MARGIN}>
                <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_STROKE} vertical={false} />
                <XAxis dataKey="expiry" tick={{ fontSize: 11, fill: '#a1a7b3' }} tickLine={false} axisLine={{ stroke: 'rgba(255,255,255,0.12)' }} tickMargin={8} minTickGap={16} />
                <YAxis tick={{ fontSize: 11, fill: '#a1a7b3' }} tickLine={false} axisLine={false} tickMargin={6} tickFormatter={(v: number) => `${(v * 100).toFixed(0)}%`} width={46} />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} formatter={(v: number) => pct(v)} />
                <Line type="monotone" dataKey="iv" name="IV ATM" stroke="#7c5cff" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
            <ChartLegend align="center" items={[{ name: 'IV ATM', color: '#7c5cff', shape: 'line' }]} />
          </div>
        </div>
      ) : (
        <span className="opx-small opx-muted">{spot ? 'A estrutura a termo aparece com IV em ao menos 2 vencimentos.' : 'Informe o spot para ver a estrutura a termo.'}</span>
      )}
    </div>
  );
}
