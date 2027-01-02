// Payouts/Withdrawals (engine-driven). Cria payout (gross + split por peso + fee%) e
// aplica no ledger via `onCreate`. Usa `computePayoutSplitByWeight` (fórmula única).
// UX reaproveitada do app antigo: cards de resumo, líquido por firm (com cor), busca,
// filtro por status, tabela ordenável e form completo. Nenhuma fórmula nova.
//
// Fonte: DOCS/05_STAGE4_MONEY_OS/00-produto.md + DOCS/10_MODULES/propfirm.

import { fmtMoney } from './currency';
import React, { useMemo, useState } from 'react';
import { computePayoutSplitByWeight, payoutFormDefaults, payoutNetShares } from '@apps/lib/db';
import { Search, Plus, Trash2, X, Download, Ghost, Pencil } from 'lucide-react';

const STATUSES = ['Pending', 'Approved', 'Paid'];
const DEFAULT_FIRM_COLOR = '#7c5cff';

interface PayoutRow {
  id: string;
  accountIds?: string[];
  firmId?: string;
  destinationAccountId?: string;
  gross: number;
  fee: number;
  net: number;
  splitByAccount?: Record<string, { gross: number; fee: number; net: number }>;
  status: string;
  method: string;
  attachments?: Record<string, unknown>;
  date?: string;
  updatedAt?: string;
}
interface AccountRow { id: string; name: string; firmId?: string; kind?: string; currency?: string; disabled?: boolean }
interface FirmRow { id: string; name: string; color: string; icon?: string; logo?: string }

const ACCOUNT_KIND_LABEL: Record<string, string> = {
  bank: 'Banco', wallet: 'Carteira', cash: 'Dinheiro', crypto: 'Cripto',
  investment: 'Investimento', prop: 'Prop',
};

interface PayoutsProps {
  payouts?: PayoutRow[];
  accounts?: AccountRow[];
  firms?: FirmRow[];
  /** Contas elegíveis como destino do líquido (wallet/banco/cash/crypto/outra conta). */
  destinations?: AccountRow[];
  onCreate?: (payout: Record<string, unknown>) => Promise<void> | void;
  onUpdate?: (payout: Record<string, unknown>) => Promise<void> | void;
  onDelete?: (payoutId: string) => Promise<void> | void;
  loading?: boolean;
}

const statusClass = (s: string) => (s === 'Paid' ? 'py-st-paid' : s === 'Approved' ? 'py-st-approved' : 'py-st-pending');

interface PayoutForm {
  gross: string;
  keptPct: number;
  method: string;
  status: string;
  date: string;
  firmId: string;
  destinationAccountId: string;
  weights: Record<string, number>;
  attachments: Record<string, unknown>;
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Form novo: repete método/parte/status/firm/destino/contas do último payout preenchido. */
function initialForm(
  payouts: PayoutRow[],
  accounts: AccountRow[],
  destinations: AccountRow[],
): PayoutForm {
  const defaults = payoutFormDefaults(payouts, accounts);
  const validDestination = destinations.some((d) => d.id === defaults.destinationAccountId);
  return {
    gross: '',
    ...defaults,
    destinationAccountId: validDestination ? defaults.destinationAccountId : '',
    date: todayIsoDate(),
    attachments: {},
  };
}

/**
 * @param {object} props
 * @param {Array<object>} [props.payouts]
 * @param {Array<{id:string;name:string;firmId?:string}>} [props.accounts]
 * @param {Array<{id:string;name:string;color:string}>} [props.firms]
 * @param {Array<{id:string;name:string;kind?:string}>} [props.destinations]
 * @param {(payout:object)=>Promise<void>|void} props.onCreate
 * @param {(payoutId:string)=>Promise<void>|void} [props.onDelete]
 * @param {boolean} [props.loading]
 */
export default function Payouts({ payouts = [], accounts = [], firms = [], destinations = [], onCreate, onUpdate, onDelete, loading = false }: PayoutsProps) {
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<PayoutForm>(() => initialForm([], [], []));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sortKey, setSortKey] = useState('date');
  const [sortAsc, setSortAsc] = useState(false);

  const accountList = accounts as AccountRow[];
  const firmList = firms as FirmRow[];
  const destinationList = useMemo(() => destinations.filter((a) => !a.disabled), [destinations]);
  // Contas desabilitadas não entram no split de um payout novo (só em histórico/ghost).
  const selectableAccounts = useMemo(() => accounts.filter((a) => !a.disabled), [accounts]);
  const accountById = useMemo(() => Object.fromEntries(accountList.map((a) => [a.id, a])), [accountList]);
  const destinationById = useMemo(() => Object.fromEntries((destinations as AccountRow[]).map((a) => [a.id, a])), [destinations]);
  const firmById = useMemo(() => Object.fromEntries(firmList.map((f) => [f.id, f])), [firmList]);
  // Conta desabilitada/excluída: o nome ainda resolve, mas marca ghost.
  const isGhost = (accountId: string) => !!accountById[accountId]?.disabled;
  const payoutColor = (p: PayoutRow): string => {
    const share = payoutNetShares(p, accountById).find((s) => s.firmId && firmById[s.firmId]);
    const firmId = share?.firmId || p.firmId;
    return (firmId && firmById[firmId]?.color) || DEFAULT_FIRM_COLOR;
  };

  const summary = useMemo(() => {
    const gross = payouts.reduce((s, p) => s + (Number(p.gross) || 0), 0);
    const fee = payouts.reduce((s, p) => s + (Number(p.fee) || 0), 0);
    const net = payouts.reduce((s, p) => s + (Number(p.net) || 0), 0);
    return { gross, fee, net, count: payouts.length };
  }, [payouts]);

  // Líquido por firm: resolve pela conta e cai para `payout.firmId` (payout sem conta).
  const netByFirm = useMemo<Array<{ label: string; net: number; color: string }>>(() => {
    const acc: Record<string, { label: string; net: number; color: string }> = {};
    for (const p of payouts) {
      for (const share of payoutNetShares(p, accountById)) {
        const firm = share.firmId ? firmById[share.firmId] : null;
        const a = share.accountId ? accountById[share.accountId] : null;
        const key = share.firmId || share.accountId || 'sem-firm';
        const label = firm?.name || share.firmId || a?.name || 'Sem firm';
        if (!acc[key]) acc[key] = { label, net: 0, color: firm?.color || DEFAULT_FIRM_COLOR };
        acc[key].net += share.net;
      }
    }
    return Object.values(acc).filter((r) => r.net !== 0);
  }, [payouts, accountById, firmById]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = payouts.filter((p) => {
      if (statusFilter && p.status !== statusFilter) return false;
      if (!q) return true;
      const names = (p.accountIds ?? []).map((id) => accountById[id]?.name ?? '').join(' ');
      const firmNames = payoutNetShares(p, accountById)
        .map((s) => (s.firmId ? firmById[s.firmId]?.name ?? s.firmId : ''))
        .join(' ');
      const destinationName = p.destinationAccountId ? destinationById[p.destinationAccountId]?.name ?? '' : '';
      return `${p.method} ${p.status} ${p.gross} ${p.net} ${names} ${firmNames} ${destinationName}`.toLowerCase().includes(q);
    });
    list = list.slice().sort((a, b) => {
      let av: unknown = (a as unknown as Record<string, unknown>)[sortKey];
      let bv: unknown = (b as unknown as Record<string, unknown>)[sortKey];
      if (sortKey === 'date') { av = a.date || a.updatedAt || ''; bv = b.date || b.updatedAt || ''; return sortAsc ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av)); }
      av = Number(av) || 0; bv = Number(bv) || 0;
      return sortAsc ? (av as number) - (bv as number) : (bv as number) - (av as number);
    });
    return list;
  }, [payouts, query, statusFilter, sortKey, sortAsc, accountById, firmById, destinationById]);

  const net = form.gross ? Number(form.gross) * Number(form.keptPct) : 0;
  const selectedAccounts = selectableAccounts.filter((a) => (form.weights[a.id] ?? 0) > 0);
  const hasAttribution = selectedAccounts.length > 0 || !!form.firmId;
  const openForm = () => {
    setEditingId(null);
    setFormError('');
    setForm(initialForm(payouts, accountList, destinationList));
    setShowForm(true);
  };
  const openEdit = (p: PayoutRow) => {
    const ids = Array.from(new Set([
      ...(p.accountIds ?? []),
      ...Object.keys(p.splitByAccount ?? {}),
    ]));
    const weights: Record<string, number> = {};
    for (const id of ids) {
      if (!selectableAccounts.some((a) => a.id === id)) continue;
      const splitGross = Number(p.splitByAccount?.[id]?.gross) || 0;
      weights[id] = splitGross > 0 ? splitGross : 1;
    }
    const grossVal = Number(p.gross) || 0;
    const netVal = Number(p.net) || 0;
    const keptPct = grossVal > 0 && netVal >= 0
      ? Math.round((netVal / grossVal) * 10000) / 10000
      : 0.8;
    const destination = p.destinationAccountId && destinationById[p.destinationAccountId]
      ? p.destinationAccountId
      : '';
    setEditingId(p.id);
    setFormError('');
    setForm({
      gross: grossVal > 0 ? String(grossVal) : '',
      keptPct,
      method: p.method || '',
      status: p.status || 'Pending',
      date: (p.date || p.updatedAt || todayIsoDate()).slice(0, 10),
      firmId: p.firmId || '',
      destinationAccountId: destination,
      weights,
      attachments: p.attachments ? { ...p.attachments } : {},
    });
    setShowForm(true);
  };
  const currentDest = form.destinationAccountId ? destinationById[form.destinationAccountId] : undefined;
  const destinationOptions = currentDest && !destinationList.some((a) => a.id === currentDest.id)
    ? [...destinationList, currentDest]
    : destinationList;
  const preview = useMemo(() => {
    if (!form.gross || selectedAccounts.length === 0) return null;
    const weightMap = Object.fromEntries(selectedAccounts.map((a) => [a.id, form.weights[a.id]]));
    return computePayoutSplitByWeight(Number(form.gross), 1 - Number(form.keptPct), weightMap);
  }, [form.gross, form.keptPct, form.weights, selectedAccounts]);

  const toggleAccount = (id: string) => setForm((f) => {
    const next = { ...f.weights };
    if (next[id]) delete next[id]; else next[id] = 1;
    return { ...f, weights: next };
  });
  const setWeight = (id: string, v: string | number) => setForm((f) => ({ ...f, weights: { ...f.weights, [id]: Number(v) || 0 } }));

  const handleSubmit = async () => {
    const gross = Number(form.gross);
    if (!form.gross || gross <= 0) return;
    const accountIds = selectedAccounts.map((a) => a.id);
    const selectedFirmIds = Array.from(new Set(
      selectedAccounts.map((a) => a.firmId).filter((x): x is string => !!x),
    ));
    const derivedFirmId = selectedFirmIds.length === 1 ? selectedFirmIds[0] : '';
    const firmId = form.firmId || derivedFirmId;
    if (accountIds.length === 0 && !firmId) return;
    const weightMap = selectedAccounts.length > 0
      ? Object.fromEntries(selectedAccounts.map((a) => [a.id, form.weights[a.id]]))
      : {};
    const splitByAccount = computePayoutSplitByWeight(gross, 1 - Number(form.keptPct), weightMap);
    const fee = gross * (1 - Number(form.keptPct));
    const original = editingId ? payouts.find((x) => x.id === editingId) : null;
    const originalDate = (original?.date || original?.updatedAt || '').slice(0, 10);
    const dateIso = original && originalDate === form.date
      ? (original.date || new Date().toISOString())
      : (form.date ? new Date(form.date).toISOString() : new Date().toISOString());

    // Nada mudou? Fecha sem reescrever o ledger (evita travar em "Aplicando…").
    if (original) {
      const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
      const sameIds = same([...(original.accountIds ?? [])].sort(), [...accountIds].sort());
      const unchanged = sameIds
        && Math.abs(Number(original.gross) - gross) < 0.005
        && Math.abs(Number(original.fee) - fee) < 0.005
        && Math.abs(Number(original.net) - net) < 0.005
        && same(original.splitByAccount ?? {}, splitByAccount)
        && same(original.firmId ?? '', firmId)
        && same(original.destinationAccountId ?? '', form.destinationAccountId || '')
        && same(original.status ?? '', form.status)
        && same(original.method ?? '', form.method)
        && same(original.attachments ?? {}, form.attachments)
        && originalDate === form.date;
      if (unchanged) {
        setShowForm(false);
        setEditingId(null);
        return;
      }
    }

    setSaving(true);
    setFormError('');
    try {
      const payload = {
        id: editingId || `payout-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        accountIds,
        firmId: firmId || undefined,
        // '' = gasto imediato/sem conta (não credita nenhuma conta); ausente = legado.
        destinationAccountId: form.destinationAccountId || '',
        gross,
        fee,
        net,
        splitByAccount,
        status: form.status,
        method: form.method,
        attachments: form.attachments,
        date: dateIso,
      };
      if (editingId) await onUpdate?.(payload);
      else await onCreate?.(payload);
      setShowForm(false);
      setEditingId(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const payoutAccountLabel = (p: PayoutRow): string => {
    const ids = p.accountIds ?? [];
    const source = ids.length > 0
      ? ids.map((id) => {
        const accName = accountById[id]?.name;
        if (accName) return accName;
        const firmName = p.firmId ? firmById[p.firmId]?.name ?? p.firmId : '';
        return firmName || id;
      }).join(' | ')
      : (p.firmId ? firmById[p.firmId]?.name ?? p.firmId : '');
    const dest = p.destinationAccountId
      ? ` → ${destinationById[p.destinationAccountId]?.name ?? p.destinationAccountId}`
      : '';
    return `${source}${dest}`;
  };

  const renderDestination = (p: PayoutRow) => {
    if (!p.destinationAccountId) return null;
    const dest = destinationById[p.destinationAccountId];
    return (
      <span className="py-dest-chip">
        <span className="py-dest-arrow" aria-hidden="true">→</span>
        {dest?.name ?? p.destinationAccountId}
      </span>
    );
  };

  const renderAttribution = (p: PayoutRow) => {
    const ids = p.accountIds ?? [];
    if (ids.length === 0) {
      if (!p.firmId) return <span className="py-hint">Sem conta/firm</span>;
      const firm = firmById[p.firmId];
      return (
        <span className="py-acct-chip">
          {firm?.icon ? <span>{firm.icon}</span> : <span className="py-firm-dot" style={{ background: firm?.color || DEFAULT_FIRM_COLOR }} />}
          {firm?.name || p.firmId}
        </span>
      );
    }
    return ids.map((id) => {
      const acc = accountById[id];
      const firm = (acc?.firmId ? firmById[acc.firmId] : null) || (p.firmId ? firmById[p.firmId] : null);
      const label = acc?.name ?? firm?.name ?? id;
      return (
        <span key={id} className="py-acct-chip">
          {firm?.icon ? <span>{firm.icon}</span> : <span className="py-firm-dot" style={{ background: firm?.color || DEFAULT_FIRM_COLOR }} />}
          {label}
          {isGhost(id) && <Ghost size={11} className="py-ghost" aria-label="Conta desabilitada" />}
        </span>
      );
    });
  };

  const exportCsv = () => {
    const head = 'date,gross,fee,net,method,status,accounts';
    const lines = filtered.map((p) => [
      (p.date || p.updatedAt || '').slice(0, 10), p.gross, p.fee, p.net, p.method, p.status,
      `"${payoutAccountLabel(p)}"`,
    ].join(','));
    const blob = new Blob([[head, ...lines].join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `payouts-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div className="py-root py-loading" role="status" aria-live="polite">
        <div className="py-skeleton" /><div className="py-skeleton" />
        <span className="py-screen-reader">Carregando payouts…</span>
      </div>
    );
  }

  return (
    <div className="py-root">
      {/* Resumo */}
      <div className="py-summary">
        <div className="py-sum-card"><span className="py-sum-label">Gross solicitado</span><span className="py-sum-value">{fmtMoney(summary.gross)}</span><span className="py-sum-sub">{summary.count} payout(s)</span></div>
        <div className="py-sum-card py-sum-fee"><span className="py-sum-label">Total de taxas</span><span className="py-sum-value">- {fmtMoney(summary.fee)}</span></div>
        <div className="py-sum-card py-sum-net"><span className="py-sum-label">Líquido recebido</span><span className="py-sum-value">+ {fmtMoney(summary.net)}</span></div>
        {netByFirm.length > 0 && (
          <div className="py-sum-card py-sum-firms">
            <span className="py-sum-label">Líquido por firm</span>
            <div className="py-firm-list">
              {netByFirm.map((f) => (
                <span key={f.label} className="py-firm-chip" style={{ color: f.color, borderColor: f.color }}>
                  <span className="py-firm-dot" style={{ background: f.color }} />{f.label} {fmtMoney(f.net)}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Toolbar */}
      <div className="py-toolbar">
        <div className="py-search">
          <Search size={15} />
          <input className="py-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar por conta, firm, método, valor…" aria-label="Buscar payout" />
        </div>
        <select className="py-input" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filtrar por status" style={{ maxWidth: 160 }}>
          <option value="">Todos os status</option>
          {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select className="py-input" value={`${sortKey}:${sortAsc ? 'asc' : 'desc'}`} onChange={(e) => { const [k, d] = e.target.value.split(':'); setSortKey(k); setSortAsc(d === 'asc'); }} aria-label="Ordenar" style={{ maxWidth: 190 }}>
          <option value="date:desc">Data (recente)</option>
          <option value="date:asc">Data (antiga)</option>
          <option value="net:desc">Líquido (maior)</option>
          <option value="gross:desc">Gross (maior)</option>
        </select>
        <button className="py-btn" onClick={exportCsv} disabled={filtered.length === 0}><Download size={14} /> CSV</button>
        <button className="py-btn py-btn-primary" onClick={openForm}><Plus size={15} /> Novo payout</button>
      </div>

      {/* Lista: tabela no desktop, cards no mobile */}
      {filtered.length === 0 ? (
        <div className="py-empty" role="status">{payouts.length === 0 ? 'Nenhum payout ainda.' : 'Nenhum payout encontrado.'}</div>
      ) : (
        <>
          <div className="py-table-wrap">
            <table className="py-table">
              <thead>
                <tr>
                  <th scope="col">Data</th>
                  <th scope="col">Contas / firm</th>
                  <th scope="col">Método</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="py-num">Gross</th>
                  <th scope="col" className="py-num">Fee</th>
                  <th scope="col" className="py-num">Líquido</th>
                  <th scope="col" aria-label="Ações" />
                </tr>
              </thead>
              <tbody>
                {filtered.map((p) => (
                  <tr key={p.id} style={{ ['--py-firm-color']: payoutColor(p) } as React.CSSProperties}>
                    <td>{(p.date || p.updatedAt || '').slice(0, 10)}</td>
                    <td>
                      <div className="py-attr-cell">
                        {renderAttribution(p)}
                        {renderDestination(p)}
                      </div>
                    </td>
                    <td>{p.method}</td>
                    <td><span className={`py-status ${statusClass(p.status)}`}>{p.status}</span></td>
                    <td className="py-num">{fmtMoney(p.gross)}</td>
                    <td className="py-num py-neg">- {fmtMoney(p.fee)}</td>
                    <td className="py-num py-pos">{fmtMoney(p.net)}</td>
                    <td>
                      <div className="py-row-actions">
                        {onUpdate && <button className="py-icon-btn" onClick={() => openEdit(p)} aria-label="Editar payout"><Pencil size={14} /></button>}
                        {onDelete && <button className="py-icon-btn py-danger" onClick={() => onDelete(p.id)} aria-label="Excluir payout"><Trash2 size={14} /></button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="py-cards">
            {filtered.map((p) => (
              <div key={p.id} className="py-card" style={{ ['--py-firm-color']: payoutColor(p) } as React.CSSProperties}>
                <div className="py-card-head">
                  <span className="py-card-date">{(p.date || p.updatedAt || '').slice(0, 10)}</span>
                  <span className={`py-status ${statusClass(p.status)}`}>{p.status}</span>
                </div>
                <div className="py-card-net py-pos">{fmtMoney(p.net)}</div>
                <div className="py-card-meta">gross {fmtMoney(p.gross)} · fee {fmtMoney(p.fee)} · {p.method}</div>
                <div className="py-card-accts">{renderAttribution(p)}{renderDestination(p)}</div>
                {(onUpdate || onDelete) && (
                  <div className="py-row-actions">
                    {onUpdate && <button className="py-btn py-btn-sm" onClick={() => openEdit(p)}><Pencil size={13} /> Editar</button>}
                    {onDelete && <button className="py-btn py-btn-sm py-btn-danger" onClick={() => onDelete(p.id)}>Excluir</button>}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {/* Form */}
      {showForm && (
        <div className="py-overlay" onClick={() => setShowForm(false)}>
          <div className="py-sheet" role="dialog" aria-modal="true" aria-label={editingId ? 'Editar payout' : 'Novo payout'} onClick={(e) => e.stopPropagation()}>
            <div className="py-sheet-head">
              <span className="py-sheet-title">{editingId ? <Pencil size={16} /> : <Plus size={16} />} {editingId ? 'Editar payout' : 'Novo payout'}</span>
              <button className="py-icon-btn" onClick={() => setShowForm(false)} aria-label="Fechar"><X size={16} /></button>
            </div>
            <div className="py-form">
              <div className="py-grid py-grid-2">
                <label className="py-field"><span className="py-label">Gross ($)</span>
                  <input className="py-input" type="number" step="0.01" value={form.gross} onChange={(e) => setForm((f) => ({ ...f, gross: e.target.value }))} placeholder="0.00" />
                </label>
                <label className="py-field"><span className="py-label">Sua parte (%)</span>
                  <div className="py-pct-wrap">
                    <input
                      className="py-input py-pct-input"
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      value={Math.round(Number(form.keptPct) * 10000) / 100}
                      onChange={(e) => setForm((f) => ({ ...f, keptPct: (Number(e.target.value) || 0) / 100 }))}
                    />
                    <span className="py-pct-suffix">%</span>
                  </div>
                </label>
              </div>

              <div className="py-dest-box">
                <div className="py-dest-info">
                  <span className="py-label">Conta de destino</span>
                  <span className="py-hint">Onde o líquido cai · N/A = gasto imediato</span>
                </div>
                <select
                  className="py-input"
                  value={form.destinationAccountId}
                  onChange={(e) => setForm((f) => ({ ...f, destinationAccountId: e.target.value }))}
                  aria-label="Conta de destino do payout"
                >
                  <option value="">N/A</option>
                  {destinationOptions.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}{a.kind ? ` · ${ACCOUNT_KIND_LABEL[a.kind] ?? a.kind}` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div className="py-grid py-grid-2">
                <label className="py-field"><span className="py-label">Status</span>
                  <select className="py-input" value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))}>
                    {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </label>
                <label className="py-field"><span className="py-label">Data</span>
                  <input className="py-input" type="date" value={form.date} onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} />
                </label>
                <label className="py-field"><span className="py-label">Método</span>
                  <input className="py-input" value={form.method} onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))} placeholder="Ex.: Pix, Rise…" />
                </label>
                <label className="py-field"><span className="py-label">Firm</span>
                  <select className="py-input" value={form.firmId} onChange={(e) => setForm((f) => ({ ...f, firmId: e.target.value }))} aria-label="Firm do payout">
                    <option value="">Sem firm</option>
                    {firmList.map((firm) => <option key={firm.id} value={firm.id}>{firm.name}</option>)}
                  </select>
                </label>
              </div>

              <div className="py-split">
                <div className="py-split-title">Contas de origem</div>
                <div className="py-hint">Marque e defina o peso. Sem conta? Use a Firm acima.</div>
                {selectableAccounts.length === 0 && <div className="py-hint">Nenhuma conta prop disponível.</div>}
                {selectableAccounts.map((a) => {
                  const on = (form.weights[a.id] ?? 0) > 0;
                  const firm = a.firmId ? firmById[a.firmId] : null;
                  const part = preview?.[a.id]?.net;
                  return (
                    <div key={a.id} className={`py-split-row${on ? ' on' : ''}`}>
                      <label className="py-split-check">
                        <input type="checkbox" checked={on} onChange={() => toggleAccount(a.id)} />
                        <span className="py-firm-dot" style={{ background: firm?.color || DEFAULT_FIRM_COLOR }} />
                        <span className="py-split-name">{a.name}{firm ? ` · ${firm.name}` : ''}</span>
                      </label>
                      <input className="py-input py-split-input" type="number" min="0" placeholder="peso" value={form.weights[a.id] ?? ''} onChange={(e) => setWeight(a.id, e.target.value)} disabled={!on} aria-label={`Peso ${a.name}`} />
                      <span className="py-split-net">{part != null ? fmtMoney(part) : '—'}</span>
                    </div>
                  );
                })}
              </div>

              <div className="py-preview">
                <div><span className="py-label">Gross</span> <b>{fmtMoney(Number(form.gross) || 0)}</b></div>
                <div><span className="py-label">Fee</span> <b className="py-neg">{fmtMoney((Number(form.gross) || 0) * (1 - Number(form.keptPct)))}</b></div>
                <div><span className="py-label">Líquido</span> <b className="py-pos">{fmtMoney(net)}</b></div>
              </div>

              <div className="py-split">
                <div className="py-split-title">Comprovante</div>
                <input className="py-input" type="file" accept="image/*,.pdf" onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = () => setForm((f) => ({ ...f, attachments: { ...f.attachments, [file.name]: { name: file.name, dataUrl: reader.result } } }));
                  reader.readAsDataURL(file);
                }} />
                {Object.keys(form.attachments).length > 0 && (
                  <div className="py-attach-list">
                    {Object.keys(form.attachments).map((name) => (
                      <div key={name} className="py-attach-item">
                        <span>{name}</span>
                        <button className="py-btn py-btn-sm py-btn-danger" onClick={() => setForm((f) => { const n = { ...f.attachments }; delete n[name]; return { ...f, attachments: n }; })}>x</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {!hasAttribution && (
                <div className="py-hint py-warn" role="status">Selecione ao menos uma conta ou uma firm.</div>
              )}
              {formError && <div className="py-hint py-warn" role="alert">Erro ao salvar: {formError}</div>}
              <div className="py-actions">
                <button className="py-btn py-btn-primary" onClick={handleSubmit} disabled={saving || !form.gross || Number(form.gross) <= 0 || !hasAttribution}>{saving ? 'Aplicando…' : editingId ? 'Salvar alterações' : 'Criar e aplicar'}</button>
                <button className="py-btn" onClick={() => { setShowForm(false); setEditingId(null); }}>Cancelar</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const PY_CSS = `
.py-root { display: flex; flex-direction: column; gap: 14px; }
.py-screen-reader { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); }
.py-loading { gap: 8px; }
.py-skeleton { height: 14px; border-radius: 8px; background: rgba(255,255,255,0.06); animation: py-pulse 1.4s ease-in-out infinite; }

.py-summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)) minmax(220px, 1.6fr); gap: 12px; }
.py-sum-card { display: flex; flex-direction: column; gap: 4px; background: linear-gradient(180deg, #161b25 0%, #131825 100%); border: 1px solid #1a2232; border-radius: 16px; padding: 14px; box-shadow: 0 8px 20px rgba(0,0,0,0.25); }
.py-sum-fee { background: linear-gradient(180deg, #3a1a1a 0%, #241414 100%); border-color: rgba(231,76,60,0.25); }
.py-sum-fee .py-sum-value { color: var(--red, #e74c3c); }
.py-sum-net { background: linear-gradient(180deg, #1a3a2b 0%, #142428 100%); border-color: rgba(46,204,113,0.25); }
.py-sum-net .py-sum-value { color: var(--green, #2ecc71); }
.py-sum-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; color: var(--muted, #a1a7b3); }
.py-sum-value { font-size: 22px; font-weight: 800; font-variant-numeric: tabular-nums; }
.py-sum-sub { font-size: 11px; color: var(--muted, #a1a7b3); }
.py-firm-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
.py-firm-chip { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 999px; border: 1px solid; background: rgba(255,255,255,0.03); font-variant-numeric: tabular-nums; }
.py-firm-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex-shrink: 0; }

.py-toolbar { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.py-search { position: relative; display: flex; align-items: center; flex: 1; min-width: 200px; }
.py-search svg { position: absolute; left: 12px; color: var(--muted, #a1a7b3); }
.py-search .py-input { padding-left: 34px; }

.py-table-wrap { overflow-x: auto; background: linear-gradient(180deg, #161b25 0%, #131825 100%); border: 1px solid #1a2232; border-radius: 16px; padding: 6px 14px; box-shadow: 0 8px 20px rgba(0,0,0,0.25); }
.py-table { width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; }
.py-table th, .py-table td { padding: 10px 8px; text-align: left; border-bottom: 1px solid rgba(255,255,255,0.05); }
.py-table thead th { color: var(--muted, #a1a7b3); font-size: 10px; text-transform: uppercase; letter-spacing: 0.4px; }
.py-table tbody tr:hover { background: rgba(255,255,255,0.02); }
.py-table th.py-num, .py-table td.py-num { text-align: right; }
.py-pos { color: var(--green, #2ecc71); }
.py-neg { color: var(--red, #e74c3c); }
.py-acct-chip { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; margin-right: 6px; white-space: nowrap; }
.py-row-actions { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.py-attr-cell { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 6px; }
.py-dest-chip { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--text, #e7eaf0); padding: 2px 7px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.04); white-space: nowrap; }
.py-dest-arrow { color: var(--muted, #a1a7b3); }
.py-table tbody tr td:first-child { border-left: 3px solid var(--py-firm-color, transparent); padding-left: 10px; }
.py-ghost { color: #c9b8ff; flex-shrink: 0; }
.py-status { font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.3px; padding: 3px 8px; border-radius: 999px; border: 1px solid; }
.py-st-paid { color: var(--green, #2ecc71); border-color: rgba(46,204,113,0.45); background: rgba(46,204,113,0.1); }
.py-st-approved { color: var(--blue, #3498db); border-color: rgba(52,152,219,0.45); background: rgba(52,152,219,0.1); }
.py-st-pending { color: var(--yellow, #e1b12c); border-color: rgba(225,177,44,0.45); background: rgba(225,177,44,0.1); }
.py-cards { display: none; }

.py-btn { padding: 9px 14px; border-radius: 10px; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.1); color: var(--text, #e7eaf0); font-size: 13px; cursor: pointer; min-height: 40px; display: inline-flex; align-items: center; gap: 6px; }
.py-btn:hover:not(:disabled) { filter: brightness(1.1); }
.py-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.py-btn-primary { background: linear-gradient(135deg, #7c5cff, #6d4df2); border-color: transparent; color: #fff; font-weight: 700; box-shadow: 0 6px 16px rgba(124,92,255,0.28); }
.py-btn-sm { padding: 5px 10px; min-height: 36px; font-size: 12px; border-radius: 8px; }
.py-btn-danger { color: var(--red, #e74c3c); border-color: rgba(231,76,60,0.3); }
.py-icon-btn { width: 34px; height: 34px; display: inline-flex; align-items: center; justify-content: center; border-radius: 9px; background: transparent; border: 1px solid rgba(255,255,255,0.12); color: var(--text, #e7eaf0); cursor: pointer; }
.py-icon-btn.py-danger { color: var(--red, #e74c3c); border-color: rgba(231,76,60,0.3); }

.py-form { background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.07); border-radius: 14px; padding: 16px; display: flex; flex-direction: column; gap: 14px; }
.py-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
.py-grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.py-field { display: flex; flex-direction: column; gap: 4px; }
.py-pct-wrap { position: relative; display: flex; align-items: center; }
.py-pct-input { padding-right: 30px; }
.py-pct-suffix { position: absolute; right: 12px; font-size: 12px; color: var(--muted, #a1a7b3); pointer-events: none; }
.py-dest-box { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr); gap: 12px; align-items: center; padding: 12px; border: 1px solid rgba(124,92,255,0.22); background: rgba(124,92,255,0.06); border-radius: 12px; }
.py-dest-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.py-dest-box .py-input { background: rgba(255,255,255,0.05); }
.py-label { font-size: 11px; color: var(--muted, #a1a7b3); text-transform: uppercase; letter-spacing: 0.4px; }
.py-input { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); border-radius: 10px; padding: 9px 12px; color: var(--text, #e7eaf0); font-size: 13px; min-height: 40px; width: 100%; font-family: inherit; }
.py-input:focus { outline: none; border-color: var(--brand, #7c5cff); }
.py-split { display: flex; flex-direction: column; gap: 8px; }
.py-split-title { font-size: 12px; font-weight: 700; }
.py-split-row { display: grid; grid-template-columns: 1fr 90px 90px; align-items: center; gap: 10px; padding: 6px 8px; border-radius: 10px; border: 1px solid transparent; }
.py-split-row.on { background: rgba(124,92,255,0.06); border-color: rgba(124,92,255,0.22); }
.py-split-check { display: flex; align-items: center; gap: 8px; cursor: pointer; font-size: 13px; }
.py-split-check input { width: 18px; height: 18px; accent-color: var(--brand, #7c5cff); }
.py-split-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.py-split-input { text-align: right; }
.py-split-net { text-align: right; font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--green, #2ecc71); }
.py-hint { font-size: 12px; color: var(--muted, #a1a7b3); }
.py-warn { color: var(--yellow, #e1b12c); }
.py-attach-list { display: flex; flex-direction: column; gap: 6px; }
.py-attach-item { display: flex; align-items: center; justify-content: space-between; font-size: 12px; padding: 6px 10px; border-radius: 8px; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.06); }
.py-preview { display: flex; gap: 18px; flex-wrap: wrap; font-size: 13px; padding: 10px 12px; border-radius: 10px; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.07); }
.py-actions { display: flex; gap: 10px; }

.py-empty { padding: 28px; text-align: center; color: var(--muted, #a1a7b3); font-size: 13px; border: 1px dashed rgba(255,255,255,0.12); border-radius: 14px; }

.py-overlay { position: fixed; inset: 0; z-index: 60; background: rgba(7,9,14,0.72); backdrop-filter: blur(3px); display: flex; align-items: center; justify-content: center; padding: 20px; }
.py-sheet { width: 100%; max-width: 680px; max-height: 92vh; overflow-y: auto; background: linear-gradient(180deg, #171c27 0%, #12161f 100%); border: 1px solid #1f2734; border-radius: 18px; box-shadow: 0 20px 60px rgba(0,0,0,0.55); }
.py-sheet-head { position: sticky; top: 0; display: flex; justify-content: space-between; align-items: center; padding: 16px 18px; background: rgba(23,28,39,0.96); backdrop-filter: blur(6px); border-bottom: 1px solid rgba(255,255,255,0.06); }
.py-sheet-title { font-size: 15px; font-weight: 800; }
.py-sheet .py-form { border: none; background: transparent; border-radius: 0; padding: 16px 18px 22px; }

@media (max-width: 900px) {
  .py-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .py-grid { grid-template-columns: 1fr; }
  .py-dest-box { grid-template-columns: 1fr; }
  .py-table-wrap { display: none; }
  .py-cards { display: flex; flex-direction: column; gap: 10px; }
  .py-card { background: linear-gradient(180deg, #161b25 0%, #131825 100%); border: 1px solid #1a2232; border-left: 3px solid var(--py-firm-color, transparent); border-radius: 14px; padding: 14px; display: flex; flex-direction: column; gap: 8px; }
  .py-card-head { display: flex; justify-content: space-between; align-items: center; }
  .py-card-date { font-size: 12px; color: var(--muted, #a1a7b3); }
  .py-card-net { font-size: 20px; font-weight: 800; font-variant-numeric: tabular-nums; }
  .py-card-meta { font-size: 11px; color: var(--muted, #a1a7b3); }
  .py-card-accts { display: flex; flex-wrap: wrap; gap: 6px; }
}
@media (max-width: 560px) { .py-summary { grid-template-columns: 1fr; } }
@keyframes py-pulse { 0%,100% { opacity: 0.5; } 50% { opacity: 1; } }
`;
if (typeof document !== 'undefined' && !document.getElementById('py-styles')) {
  const style = document.createElement('style');
  style.id = 'py-styles';
  style.textContent = PY_CSS;
  document.head.appendChild(style);
}
