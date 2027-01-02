// Settings principal — enxuto: sincronização automática (Supabase), moeda e conta.
// Notificações/ações/push ficam na aba própria (/settings/notificacoes); conexões
// da ponte ficam em Quantower; backup extra (Drive/Proton) fica recolhido.

import React, { useCallback, useState } from 'react';
import ModuleTabs from '../../ModuleTabs';
import { useFinance, useCloudStatus } from '@apps/state';
import { useCurrency } from '@apps/state';
import { supabase } from '@apps/supabase/client';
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
  const { currency, setCurrency, rate, setRate, fxMode, setFxMode, fxAt } = useCurrency();
  const cloudStatus = useCloudStatus();

  const handleLogout = useCallback(async () => {
    await supabase.auth.signOut();
  }, []);

  return (
    <div className="cmd-page">
      <div className="cmd-page-head"><h1 className="cmd-page-title">Settings</h1></div>
      <ModuleTabs module="system" />

      {/* Sincronização com a nuvem — 100% automática, só status */}
      <div className="st-card">
        <div className="st-title">Sincronização automática (Supabase)</div>
        <p className="st-hint">
          Tudo o que você salva sobe sozinho e aparece no outro aparelho em poucos segundos
          (e vice-versa). Se o mesmo registro for alterado nos dois lados, vence automaticamente
          a versão mais recente — não há botões de conflito nem necessidade de sincronizar manualmente.
          Exclusões também são propagadas: o que você apaga não volta.
        </p>
        <p className="st-hint">
          Sincroniza contas, trades, gastos, metas, firms, estratégias, robôs, regras e opções.
          Research Lab e Backtests ficam só neste aparelho (arquivos grandes).
        </p>
        {cloudStatus && (
          <div className="st-hint" aria-live="polite">
            {cloudStatus.userId === 'sem-login'
              ? <b>Sessão: sem login (o sync não roda)</b>
              : <span>Sincronização ativa ✓{cloudStatus.email ? ` (${cloudStatus.email})` : ''}</span>}
            {cloudStatus.at ? ` · última atividade ${new Date(cloudStatus.at).toLocaleTimeString('pt-BR')}` : ''}
            {cloudStatus.error ? <> · <b className="st-err">erro: {cloudStatus.error}</b></> : ''}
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
        <div className="st-row" role="group" aria-label="Modo do câmbio USD para BRL">
          <button
            type="button"
            className={`st-btn${fxMode === 'auto' ? ' active' : ''}`}
            onClick={() => setFxMode('auto')}
          >
            Automático (PTAX)
          </button>
          <button
            type="button"
            className={`st-btn${fxMode === 'manual' ? ' active' : ''}`}
            onClick={() => setFxMode('manual')}
          >
            Manual
          </button>
        </div>
        <label className="st-field">
          <span className="st-label">USD → BRL {fxMode === 'auto' ? '(PTAX venda)' : '(manual)'}</span>
          <input
            className="st-input"
            type="number" step="0.01" min="0"
            value={rate}
            onChange={(e) => setRate(parseFloat(e.target.value || '0') || 0)}
            aria-label="Cotação USD para BRL"
          />
        </label>
        <p className="st-hint">
          {fxMode === 'auto'
            ? `Atualizado automaticamente pela PTAX venda do Banco Central${fxAt ? ` (${new Date(fxAt).toLocaleDateString('pt-BR')})` : ''}. Editar o valor muda para manual; dá para voltar para Automático quando quiser.`
            : 'Valor manual em uso. Clique em Automático (PTAX) para voltar a atualizar pelo Banco Central.'}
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
