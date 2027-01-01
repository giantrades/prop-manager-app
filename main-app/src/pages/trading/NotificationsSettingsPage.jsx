// Settings → Notificações. Aba separada para regras de ações/alertas e push do aparelho,
// mantendo a página principal de Settings enxuta.
import React, { useEffect, useState } from 'react';
import ModuleTabs from '../../ModuleTabs';
import { useFinance, useCommandSnapshot } from '@apps/state';
import { useToast } from '@apps/ui/Toast';
import { usePush } from '../../usePush';
import { ALL_ACTION_KINDS, ACTION_KIND_LABEL, getActionRules } from '@apps/lib/db';

export function ActionRulesCard() {
  const finance = useFinance();
  const { updateActionRules } = useCommandSnapshot();
  const [enabled, setEnabled] = useState(null);
  useEffect(() => {
    if (!finance) return;
    let alive = true;
    getActionRules(finance.ds).then((r) => { if (alive) setEnabled(r.enabled); }).catch(() => setEnabled(ALL_ACTION_KINDS));
    return () => { alive = false; };
  }, [finance]);

  const toggle = (k) => {
    const next = (enabled ?? []).includes(k) ? (enabled ?? []).filter((x) => x !== k) : [...(enabled ?? []), k];
    setEnabled(next);
    updateActionRules({ enabled: next });
  };

  return (
    <div className="st-card">
      <div className="st-title">Ações / notificações</div>
      <p className="st-hint">Escolha quais regras geram notificação na Home e na gaveta da navbar.</p>
      {ALL_ACTION_KINDS.map((k) => (
        <label key={k} className="st-check">
          <input type="checkbox" checked={(enabled ?? ALL_ACTION_KINDS).includes(k)} onChange={() => toggle(k)} />
          {ACTION_KIND_LABEL[k] ?? k}
        </label>
      ))}
    </div>
  );
}

export function PushSettingsCard() {
  const { supported, permission, subscribed, busy, subscribe, unsubscribe, hasVapidKey } = usePush();
  const finance = useFinance();
  const { toast } = useToast();
  const [digest, setDigest] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!finance?.ds) return;
      try {
        const rec = await finance.ds.meta.getKey('push:digest');
        if (alive) setDigest(rec?.value?.enabled !== false);
      } catch {
        /* sem preferência salva = ligado por padrão */
      }
    })();
    return () => { alive = false; };
  }, [finance]);

  // B8 — resumo diário (o job `push-digest` lê este flag em app_meta).
  const toggleDigest = async () => {
    const next = !digest;
    setDigest(next);
    try {
      await finance?.ds?.meta.setKey('push:digest', { enabled: next });
      toast(next ? 'Resumo diário ativado.' : 'Resumo diário desativado.');
    } catch {
      setDigest(!next);
      toast('Não foi possível salvar a preferência.', { type: 'warn' });
    }
  };

  if (!supported) return null;

  const onToggle = async () => {
    if (subscribed) {
      await unsubscribe();
    } else {
      const res = await subscribe();
      if (!res.ok) {
        toast(
          res.reason === 'denied'
            ? 'Permissão de notificação negada no navegador.'
            : res.reason === 'no-vapid-key'
              ? 'VITE_VAPID_PUBLIC_KEY não configurada (ver supabase/README-push.md).'
              : `Falha ao ativar push: ${res.reason}`,
          { type: 'warn', durationMs: 8000 },
        );
      } else {
        toast('Push ativado neste dispositivo.');
      }
    }
  };

  return (
    <div className="st-card">
      <div className="st-title">Notificações push</div>
      <div className="st-row">
        <button className={`st-btn${subscribed ? ' active' : ''}`} onClick={onToggle} disabled={busy}>
          {subscribed ? 'Ativado ✓' : 'Ativar neste dispositivo'}
        </button>
        <span className="st-rate">
          {!hasVapidKey ? 'sem chave VAPID' : `permissão: ${permission}`}
        </span>
      </div>
      <div className="st-row">
        <button className={`st-btn${digest ? ' active' : ''}`} onClick={toggleDigest}>
          {digest ? 'Resumo diário ✓' : 'Resumo diário'}
        </button>
        <span className="st-rate">retrospecto 1x/dia das últimas 24h (precisa de push ativo)</span>
      </div>
    </div>
  );
}

export default function NotificationsSettingsPage() {
  return (
    <div className="cmd-page">
      <div className="cmd-page-head"><h1 className="cmd-page-title">Notificações</h1></div>
      <ModuleTabs module="system" />
      <ActionRulesCard />
      <PushSettingsCard />
    </div>
  );
}

const ST_CSS = `
.st-card { background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.07); border-radius: 14px; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.st-title { font-size: 14px; font-weight: 800; }
.st-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.st-rate { font-size: 12px; color: var(--muted, #a1a7b3); }
.st-hint { font-size: 12px; color: var(--muted, #a1a7b3); margin: 0; }
.st-check { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text, #e7eaf0); }
.st-check input { width: 18px; height: 18px; }
.st-btn { padding: 10px 16px; border-radius: 10px; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.1); color: var(--text, #e7eaf0); font-size: 13px; cursor: pointer; min-height: 40px; }
.st-btn.active { background: rgba(124,92,255,0.14); border-color: rgba(124,92,255,0.4); font-weight: 700; }
`;
if (typeof document !== 'undefined' && !document.getElementById('nt-styles')) {
  const style = document.createElement('style');
  style.id = 'nt-styles';
  style.textContent = ST_CSS;
  document.head.appendChild(style);
}
