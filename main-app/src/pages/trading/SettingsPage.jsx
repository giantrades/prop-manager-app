// Settings principal — enxuto: sincronização automática (Supabase), moeda e conta.
// Notificações/ações/push ficam na aba própria (/settings/notificacoes); conexões
// da ponte ficam em Quantower; backup extra (Drive/Proton) fica recolhido.

import React, { useCallback, useEffect, useState } from 'react';
import ModuleTabs from '../../ModuleTabs';
import { useFinance, useCloudStatus } from '@apps/state';
import { useCurrency } from '@apps/state';
import { supabase } from '@apps/supabase/client';
import SyncConflicts from '@apps/ui/SyncConflicts';
import { useToast } from '@apps/ui/Toast';
import { useDrive } from '@apps/state/DriveContext';

function CloudBackupCard() {
  const {
    logged, login, logout, backup,
    protonReady, protonLogged, protonLogin, protonLogout, backupToProton, protonSupported,
  } = useDrive();
  const { toast } = useToast();
  const finance = useFinance();
  const [busy, setBusy] = useState(false);

  const run = async (fn, label) => {
    if (!finance) return;
    setBusy(true);
    try {
      const { dumpAppDb } = await import('@apps/lib/db');
      const all = await dumpAppDb(finance.ds);
      await fn(JSON.stringify(all));
      toast(`Backup salvo — ${label}`);
    } catch (e) {
      toast(`Falha no backup: ${e instanceof Error ? e.message : e}`, { type: 'error' });
    } finally { setBusy(false); }
  };

  return (
    <div className="st-card">
      <div className="st-title">Google Drive / Proton</div>
      <div className="st-cloud">
        <div className="st-cloud-row">
          <span className="st-cloud-name">Google Drive <span className={logged ? 'st-on' : 'st-off'}>●</span></span>
          {logged ? (
            <span className="st-row">
              <button className="st-btn" disabled={busy} onClick={() => run(backup, 'Google Drive')}>Backup agora</button>
              <button className="st-btn" onClick={logout}>Desconectar</button>
            </span>
          ) : (
            <button className="st-btn" onClick={login}>Conectar</button>
          )}
        </div>
        <div className="st-cloud-row">
          <span className="st-cloud-name">Proton Drive <span className={protonLogged ? 'st-on' : 'st-off'}>●</span></span>
          {protonLogged ? (
            <span className="st-row">
              <button className="st-btn" disabled={busy} onClick={() => run(backupToProton, 'Proton Drive')}>Backup agora</button>
              <button className="st-btn" onClick={protonLogout}>Desconectar</button>
            </span>
          ) : protonSupported ? (
            <button className="st-btn" onClick={protonLogin}>Conectar pasta</button>
          ) : (
            <button className="st-btn" disabled={busy} onClick={() => run(backupToProton, 'download')}>Baixar backup</button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function SettingsPage() {
  const finance = useFinance();
  const { currency, setCurrency, rate, setRate } = useCurrency();
  const cloudStatus = useCloudStatus();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [conflicts, setConflicts] = useState([]);
  const [syncLog, setSyncLog] = useState('');

  const errText = (e) => {
    if (!e) return 'erro desconhecido';
    if (typeof e === 'string') return e;
    const m = e.message ?? e.details ?? e.hint;
    if (m) return String(m);
    try { return JSON.stringify(e); } catch { return String(e); }
  };

  const pullNow = useCallback(async () => {
    const f = finance;
    if (!f?.cloud) { toast('O app ainda está carregando — tente de novo em instantes.', { type: 'warn' }); return; }
    const pulled = await f.cloud.pull();
    const lines = [
      `puxados ${pulled?.applied ?? 0}`,
      ...Object.entries(pulled?.entityCounts ?? {}).map(([k, v]) => `${k} ${v}`),
    ];
    if (pulled?.errors?.length) lines.push(`falhas: ${pulled.errors.slice(0, 3).join(' | ')}`);
    setSyncLog(lines.join(' · '));
    return pulled;
  }, [finance, toast]);

  const pushNow = useCallback(async () => {
    const f = finance;
    if (!f?.cloud) { toast('O app ainda está carregando — tente de novo em instantes.', { type: 'warn' }); return; }
    const pushed = await f.cloud.pushAll();
    const lines = [
      `enviados ${pushed?.count ?? 0}`,
      ...Object.entries(pushed?.entityCounts ?? {}).map(([k, v]) => `${k} ${v}`),
    ];
    setSyncLog(lines.join(' · '));
    return pushed;
  }, [finance, toast]);

  const loadConflicts = useCallback(async () => {
    if (!finance?.cloud) return;
    try {
      setConflicts(await finance.cloud.listConflicts());
    } catch {
      /* sem sync = sem conflitos */
    }
  }, [finance]);

  useEffect(() => {
    loadConflicts();
  }, [loadConflicts]);

  const runSync = useCallback(async () => {
    setBusy(true);
    setSyncLog('');
    try {
      try {
        const p = await pullNow();
        toast(`Nuvem → aparelho: ${p?.applied ?? 0} registro(s).`, { type: p?.errors?.length ? 'warn' : 'success' });
      } catch (e) { toast(`Falha ao baixar: ${errText(e)}`, { type: 'error' }); }
      try {
        const p = await pushNow();
        toast(`Aparelho → nuvem: ${p?.count ?? 0} registro(s).`);
      } catch (e) { toast(`Falha ao enviar: ${errText(e)}`, { type: 'error' }); }
      await loadConflicts();
    } finally {
      setBusy(false);
    }
  }, [pullNow, pushNow, loadConflicts, toast]);

  const handleLogout = useCallback(async () => {
    await supabase.auth.signOut();
  }, []);

  const handleResolve = useCallback(async (conflictId, choice) => {
    if (!finance?.cloud) return;
    setBusy(true);
    try {
      await finance.cloud.resolveConflictChoice(conflictId, choice);
      await loadConflicts();
      toast(choice === 'mine' ? 'Mantido o valor local (enviado à nuvem).' : 'Aplicado o valor da nuvem.');
    } catch (e) {
      toast(`Falha ao resolver: ${e instanceof Error ? e.message : e}`, { type: 'error' });
    } finally {
      setBusy(false);
    }
  }, [finance, loadConflicts, toast]);

  // Resolve todos os conflitos de uma vez (evita clicar item por item).
  const handleResolveAll = useCallback(async (choice) => {
    if (!finance?.cloud || conflicts.length === 0) return;
    setBusy(true);
    let ok = 0;
    let failed = 0;
    try {
      for (const c of conflicts) {
        try {
          const done = await finance.cloud.resolveConflictChoice(c.id, choice);
          if (done) ok += 1;
          else failed += 1;
        } catch {
          failed += 1;
        }
      }
      setConflicts(await finance.cloud.listConflicts());
      toast(
        failed > 0
          ? `${ok} conflito(s) resolvido(s); ${failed} falharam.`
          : `${ok} conflito(s) resolvido(s).`,
        { type: failed > 0 ? 'warn' : 'success' },
      );
    } finally {
      setBusy(false);
    }
  }, [finance, conflicts, toast]);

  return (
    <div className="cmd-page">
      <div className="cmd-page-head"><h1 className="cmd-page-title">Settings</h1></div>
      <ModuleTabs module="system" />

      {/* Sincronização com a nuvem — automática, status compacto */}
      <div className="st-card">
        <div className="st-title">Sincronização (Supabase)</div>
        <p className="st-hint">
          Automática entre seus aparelhos (ao abrir, focar e em tempo real). Sincroniza contas,
          trades, gastos, metas, firms, estratégias, robôs, regras de estratégia e opções.
          Research Lab e Backtests ficam só neste aparelho (arquivos grandes).
        </p>
        {cloudStatus && (
          <div className="st-hint" aria-live="polite">
            {cloudStatus.userId === 'sem-login'
              ? <b>Sessão: sem login (o sync não roda)</b>
              : <span>Sessão: logada ✓{cloudStatus.email ? ` (${cloudStatus.email})` : ''}</span>}
            {cloudStatus.at ? ` · último evento ${new Date(cloudStatus.at).toLocaleTimeString('pt-BR')}` : ''}
            {typeof cloudStatus.applied === 'number' ? ` · puxados ${cloudStatus.applied}` : ''}
            {typeof cloudStatus.pushed === 'number' ? ` · enviados ${cloudStatus.pushed}` : ''}
            {cloudStatus.error ? <> · <b className="st-err">erro: {cloudStatus.error}</b></> : ''}
          </div>
        )}
        {syncLog && <div className="st-hint" aria-live="polite">{syncLog}</div>}
        <div className="st-actions">
          <button className="st-btn" disabled={busy || !finance} onClick={runSync}>
            {busy ? 'Sincronizando…' : 'Sincronizar agora'}
          </button>
        </div>
        {conflicts.length > 0 && (
          <div className="st-conflicts" role="region" aria-label="Conflitos de sincronização">
            <div className="st-conflicts-head">
              <strong>{conflicts.length} conflito(s) pendente(s)</strong>
              <span className="st-hint">Escolha o que vale para todos de uma vez:</span>
            </div>
            <div className="st-actions">
              <button className="st-btn" disabled={busy} onClick={() => handleResolveAll('mine')}>Manter este aparelho</button>
              <button className="st-btn" disabled={busy} onClick={() => handleResolveAll('theirs')}>Usar a nuvem</button>
            </div>
            <details className="st-details">
              <summary>Ver conflitos individualmente</summary>
              <SyncConflicts conflicts={conflicts} onResolve={handleResolve} />
            </details>
          </div>
        )}
      </div>

      {/* Backup extra — recolhido para não poluir */}
      <details className="st-details st-details-card">
        <summary>Backup extra (Google Drive / Proton)</summary>
        <CloudBackupCard />
      </details>

      {/* Moeda */}
      <div className="st-card">
        <div className="st-title">Moeda</div>
        <div className="st-row">
          <button className={`st-btn${currency === 'USD' ? ' active' : ''}`} onClick={() => setCurrency('USD')}>USD</button>
          <button className={`st-btn${currency === 'BRL' ? ' active' : ''}`} onClick={() => setCurrency('BRL')}>BRL</button>
        </div>
        <label className="st-field">
          <span className="st-label">USD → BRL</span>
          <input
            className="st-input"
            type="number" step="0.01" min="0"
            value={rate}
            onChange={(e) => setRate(parseFloat(e.target.value || '0') || 0)}
            onBlur={async () => {
              // TAXA ÚNICA: grava também no motor (meta fx:USDBRL) para exibição e
              // cálculos usarem exatamente o mesmo câmbio.
              try {
                if (finance?.ds && rate > 0) {
                  const { saveFxUSD } = await import('@apps/lib/db');
                  await saveFxUSD(finance.ds, rate);
                }
              } catch { /* noop */ }
            }}
            aria-label="Cotação USD para BRL"
          />
        </label>
        <p className="st-hint">
          Esse valor é aplicado ao seletor de moeda (USD/BRL) e converte todos os valores do app.
        </p>
      </div>

      {/* Conta */}
      <div className="st-card">
        <div className="st-title">Conta</div>
        <div className="st-actions">
          <button className="st-btn st-btn-danger" onClick={handleLogout}>Sair</button>
        </div>
      </div>
    </div>
  );
}

const ST_CSS = `
.st-card { background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.07); border-radius: 14px; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.st-title { font-size: 14px; font-weight: 800; }
.st-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.st-rate { font-size: 12px; color: var(--muted, #a1a7b3); }
.st-err { color: var(--red, #e74c3c); }
.st-field { display: flex; flex-direction: column; gap: 6px; max-width: 260px; }
.st-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.4px; color: var(--muted, #a1a7b3); }
.st-input { background: var(--bg, #111623); border: 1px solid var(--soft, #273044); border-radius: 10px; padding: 10px 12px; color: var(--text, #e7eaf0); font-size: 14px; min-height: 42px; width: 100%; font-family: inherit; font-variant-numeric: tabular-nums; }
.st-input:focus { outline: none; border-color: var(--brand, #7c5cff); }
.st-hint { font-size: 12px; color: var(--muted, #a1a7b3); margin: 0; }
.st-cloud { display: flex; flex-direction: column; gap: 10px; }
.st-cloud-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 8px 0; border-bottom: 1px solid rgba(255,255,255,0.05); }
.st-cloud-row:last-child { border-bottom: none; }
.st-cloud-name { font-size: 13px; font-weight: 600; }
.st-on { color: var(--green, #2ecc71); }
.st-off { color: var(--red, #e74c3c); }
.st-actions { display: flex; gap: 10px; flex-wrap: wrap; }
.st-btn { padding: 10px 16px; border-radius: 10px; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.1); color: var(--text, #e7eaf0); font-size: 13px; cursor: pointer; min-height: 40px; }
.st-btn.active { background: rgba(124,92,255,0.14); border-color: rgba(124,92,255,0.4); font-weight: 700; }
.st-btn-danger { color: var(--red, #e74c3c); border-color: rgba(231,76,60,0.3); }
.st-msg { padding: 12px; border-radius: 10px; background: rgba(46,204,113,0.1); border: 1px solid rgba(46,204,113,0.25); color: var(--green, #2ecc71); font-size: 13px; }
.st-conflicts { display: flex; flex-direction: column; gap: 10px; padding: 12px; border-radius: 12px; background: rgba(225,177,44,0.08); border: 1px solid rgba(225,177,44,0.3); }
.st-conflicts-head { display: flex; flex-direction: column; gap: 2px; font-size: 13px; }
.st-details { font-size: 12px; color: var(--muted, #a1a7b3); }
.st-details > summary { cursor: pointer; font-weight: 700; color: var(--text, #e7eaf0); padding: 4px 0; }
.st-details-card { background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.07); border-radius: 14px; padding: 12px 16px; }
.st-details-card[open] { display: flex; flex-direction: column; gap: 10px; }
.st-details-card .st-card { border: none; padding: 4px 0; background: transparent; }
`;
if (typeof document !== 'undefined' && !document.getElementById('st-styles')) {
  const style = document.createElement('style');
  style.id = 'st-styles';
  style.textContent = ST_CSS;
  document.head.appendChild(style);
}
