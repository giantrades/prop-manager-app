// Payouts e Withdrawals (engine-driven). Cria Payout e aplica no ledger
// (`applyPayout`). A alocação (Tax→Living→Invest→Cash) é feita AQUI, inline — sem
// aba separada (antes era /payout-center). Ver DOCS/11_PAGE_MAP.md.

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useFinance } from '@apps/state';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';
import { ChartLegend, CHART_MARGIN, CHART_GRID_STROKE, CHART_TOOLTIP_STYLE, X_AXIS_PROPS, Y_AXIS_PROPS } from '@apps/ui/chartUi';
import ModuleTabs from '../../ModuleTabs';
import usePageData from '../../usePageData';
import Payouts from '@apps/ui/Payouts';
import PayoutCenter from '@apps/ui/PayoutCenter';
import { fmtMoney } from '@apps/ui/currency';
import { listFirms } from '@apps/lib/db';

export default function PayoutsPage() {
  const finance = useFinance();
  const { loading, data, reload: load } = usePageData('payouts', async (f) => {
    const [p, a, txs, firms] = await Promise.all([
      f.ds.payouts.list(), f.ds.accounts.list(), f.ds.transactions.list(), listFirms(f.ds),
    ]);
    return {
      payouts: p.sort((x, y) => (y.date || y.updatedAt || '').localeCompare(x.date || x.updatedAt || '')),
      accounts: a.filter((x) => x.kind === 'prop'),
      wallets: a.filter((x) => ['wallet', 'bank', 'cash', 'crypto'].includes(x.kind)),
      destinations: a,
      allocIds: txs.filter((t) => t.ref?.type === 'payoutId' && t.ref?.id).map((t) => t.ref.id),
      firms,
    };
  });
  const payouts = data?.payouts ?? [];
  const accounts = data?.accounts ?? [];
  const wallets = data?.wallets ?? [];
  const destinations = data?.destinations ?? [];
  const allocIds = data?.allocIds ?? [];
  const firms = data?.firms ?? [];
  const [accountFilter, setAccountFilter] = useState('');
  const [allocating, setAllocating] = useState(null);
  const [done, setDone] = useState(null);
  const financeRef = useRef(finance);
  financeRef.current = finance;

  const handleCreate = useCallback(async (payout) => {
    const f = financeRef.current;
    if (!f) return;
    await f.ds.payouts.put(payout, { source: 'local' });
    await f.chain.applyPayout(payout);
    load();
  }, [load]);

  const handleUpdate = useCallback(async (payout) => {
    const f = financeRef.current;
    if (!f) return;
    const existing = await f.ds.payouts.get(payout.id);
    const next = { ...(existing || {}), ...payout };
    await f.ds.payouts.put(next, { source: 'local' });
    // Só reescreve o ledger se algo financeiro (valor/data/destino/contas/firm) mudou.
    const ledgerSig = (p) => JSON.stringify({
      accountIds: [...(p?.accountIds ?? [])].sort(),
      firmId: p?.firmId ?? '',
      destinationAccountId: p?.destinationAccountId ?? '',
      gross: Number(p?.gross) || 0,
      fee: Number(p?.fee) || 0,
      net: Number(p?.net) || 0,
      splitByAccount: p?.splitByAccount ?? {},
      date: String(p?.date || '').slice(0, 10),
    });
    if (ledgerSig(existing) !== ledgerSig(next)) {
      await f.chain.updatePayout(next);
    }
    load();
  }, [load]);

  const handleDelete = useCallback(async (payoutId) => {
    const f = financeRef.current;
    if (!f) return;
    await f.chain.deletePayout(payoutId);
    await f.ds.payouts.remove(payoutId, { source: 'local' });
    load();
  }, [load]);

  const handleAllocate = useCallback(async (plan) => {
    const f = financeRef.current;
    if (!f || !allocating) return;
    try {
      await f.money.applyPayoutAllocation(allocating, plan);
      setDone(`Alocação aplicada ao payout ${allocating.id.slice(0, 12)}.`);
      setAllocating(null);
      load();
      setTimeout(() => setDone(null), 4000);
    } catch (e) {
      setDone(`Falha ao alocar: ${e instanceof Error ? e.message : e}`);
    }
  }, [allocating, load]);

  const visible = accountFilter
    ? payouts.filter((p) => (p.accountIds || []).includes(accountFilter))
    : payouts;
  const pending = visible.filter((p) => !allocIds.includes(p.id));

  const payoutSeries = useMemo(() => {
    const byMonth = new Map();
    for (const p of visible) {
      const ym = String(p.date || p.updatedAt || '').slice(0, 7);
      if (!ym) continue;
      byMonth.set(ym, (byMonth.get(ym) ?? 0) + (Number(p.net) || 0));
    }
    const months = [...byMonth.keys()].sort().slice(-12);
    return months.map((ym) => ({ ym: ym.slice(5, 7) + '/' + ym.slice(2, 4), payout: Number((byMonth.get(ym) ?? 0).toFixed(2)) }));
  }, [visible]);

  return (
    <div className="cmd-page">
      <div className="cmd-page-head">
        <h1 className="cmd-page-title">Payouts e Withdrawals</h1>
        <select
          className="cmd-select"
          value={accountFilter}
          onChange={(e) => setAccountFilter(e.target.value)}
          aria-label="Filtrar payouts por conta"
        >
          <option value="">Todas as contas</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
      </div>
      <ModuleTabs module="investimentos" />
      {done && <div className="cmd-msg" role="status">{done}</div>}

      {payoutSeries.length > 1 && (
        <div className="dash-section">
          <div className="dash-title"><span>Payouts por mês</span></div>
          <div className="chart-box">
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={payoutSeries} margin={CHART_MARGIN}>
                <CartesianGrid stroke={CHART_GRID_STROKE} vertical={false} />
                <XAxis dataKey="ym" {...X_AXIS_PROPS} />
                <YAxis {...Y_AXIS_PROPS} width={56} />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} formatter={(v) => fmtMoney(v, 'USD')} />
                <Bar dataKey="payout" name="Payouts" fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={42} />
              </BarChart>
            </ResponsiveContainer>
            <ChartLegend align="center" items={[{ name: 'Payouts (líquido)', color: '#10b981', shape: 'bar' }]} />
          </div>
        </div>
      )}

      <Payouts payouts={visible} accounts={accounts} firms={firms} destinations={destinations} loading={loading} onCreate={handleCreate} onUpdate={handleUpdate} onDelete={handleDelete} />

      {/* Alocação inline dos payouts ainda não alocados. */}
      {pending.length > 0 && (
        <div className="dash-section">
          <div className="dash-title"><span>Alocar payout recebido</span></div>
          {pending.map((p) => (
            <div key={p.id} className="dash-row">
              <span className="dash-row-name">{p.net}</span>
              <span className="dash-row-sub">{String(p.date ?? '').slice(0, 10)} · {p.status ?? 'pendente'}</span>
              <button className="cmd-refresh" onClick={() => setAllocating(p)}>Alocar</button>
            </div>
          ))}
        </div>
      )}

      {allocating && (
        <div className="ac3-overlay" onClick={() => setAllocating(null)}>
          <div className="ac3-sheet" style={{ maxWidth: 620 }} role="dialog" aria-modal="true" aria-label="Alocar payout" onClick={(e) => e.stopPropagation()}>
            <div className="ac3-sheet-head">
              <span className="ac3-sheet-title">Alocar payout · {allocating.net}</span>
              <button className="ac3-icon" onClick={() => setAllocating(null)} aria-label="Fechar">✕</button>
            </div>
            <div style={{ padding: '14px 18px 20px' }}>
              <PayoutCenter
                payout={{ ...allocating, firmName: firms.find((f) => f.id === allocating.firmId)?.name }}
                wallets={wallets}
                onAllocate={handleAllocate}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
