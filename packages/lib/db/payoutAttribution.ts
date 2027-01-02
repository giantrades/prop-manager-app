// Atribuição de payout -> firm/conta para gráficos, cards e defaults do form.
// Um payout pode não ter conta (conta perdida/removida): nesse caso `firmId` é o
// fallback para o payout continuar aparecendo nos gráficos por firm. Nenhuma fórmula nova.

export interface PayoutAccountRef {
  id: string;
  firmId?: string;
  disabled?: boolean;
}

export type PayoutAccountLookup =
  | Record<string, PayoutAccountRef | undefined>
  | Map<string, PayoutAccountRef>;

export interface PayoutAttributionInput {
  accountIds?: string[];
  splitByAccount?: Record<string, { net?: number; gross?: number } | undefined>;
  firmId?: string;
  destinationAccountId?: string;
  net?: number;
  gross?: number;
  fee?: number;
  method?: string;
  status?: string;
  date?: string;
  updatedAt?: string;
}

export interface PayoutNetShare {
  accountId?: string;
  firmId?: string;
  net: number;
}

function accountOf(lookup: PayoutAccountLookup, id: string): PayoutAccountRef | undefined {
  return lookup instanceof Map ? lookup.get(id) : lookup[id];
}

/**
 * Fatia o net do payout para atribuição em gráficos por firm/conta.
 * - Com `splitByAccount`: uma fatia por conta (usa a firm da conta; fallback `payout.firmId`).
 * - Sem split e com contas: divide igualmente (mesma regra dos cards existentes).
 * - Sem contas (payout "firm-only"): fatia única na `payout.firmId`.
 */
export function payoutNetShares(
  payout: PayoutAttributionInput,
  accounts: PayoutAccountLookup,
): PayoutNetShare[] {
  const split = payout.splitByAccount;
  if (split && Object.keys(split).length > 0) {
    return Object.entries(split).map(([accountId, s]) => {
      const acc = accountOf(accounts, accountId);
      return {
        accountId,
        firmId: acc?.firmId || payout.firmId,
        net: Number(s?.net) || 0,
      };
    });
  }
  const accountIds = payout.accountIds ?? [];
  if (accountIds.length > 0) {
    const each = (Number(payout.net) || 0) / Math.max(1, accountIds.length);
    return accountIds.map((accountId) => {
      const acc = accountOf(accounts, accountId);
      return {
        accountId,
        firmId: acc?.firmId || payout.firmId,
        net: each,
      };
    });
  }
  if (payout.firmId) {
    return [{ firmId: payout.firmId, net: Number(payout.net) || 0 }];
  }
  return [];
}

/** IDs de firms às quais o payout pertence (para cards/gráficos por firm). */
export function payoutFirmIds(
  payout: PayoutAttributionInput,
  accounts: PayoutAccountLookup,
): string[] {
  const ids = new Set<string>();
  for (const share of payoutNetShares(payout, accounts)) {
    if (share.firmId) ids.add(share.firmId);
  }
  return [...ids];
}

/** Firm principal do payout (para cabeçalhos/detalhes). */
export function payoutFirmId(
  payout: PayoutAttributionInput,
  accounts: PayoutAccountLookup,
): string | undefined {
  if (payout.firmId) return payout.firmId;
  return payoutNetShares(payout, accounts).find((s) => s.firmId)?.firmId;
}

export interface PayoutFormDefaults {
  method: string;
  keptPct: number;
  status: string;
  firmId: string;
  destinationAccountId: string;
  weights: Record<string, number>;
}

/**
 * Defaults do form de novo payout: repete método, parte (net/gross), status,
 * firm e contas/pesos do último payout preenchido (por `updatedAt`, depois `date`).
 * Gross, data e anexos continuam novos.
 */
export function payoutFormDefaults(
  payouts: PayoutAttributionInput[],
  accounts: PayoutAccountRef[],
): PayoutFormDefaults {
  const base: PayoutFormDefaults = {
    method: '',
    keptPct: 0.8,
    status: 'Pending',
    firmId: '',
    destinationAccountId: '',
    weights: {},
  };
  if (payouts.length === 0) return base;

  const stamp = (p: PayoutAttributionInput) => `${p.updatedAt || ''}|${p.date || ''}`;
  let latest = payouts[0];
  for (const p of payouts) {
    if (stamp(p) > stamp(latest)) latest = p;
  }

  const gross = Number(latest.gross) || 0;
  const net = Number(latest.net) || 0;
  const keptPct = gross > 0 && net >= 0
    ? Math.round((net / gross) * 10000) / 10000
    : base.keptPct;

  const lookup: Record<string, PayoutAccountRef> = Object.fromEntries(
    accounts.map((a) => [a.id, a]),
  );

  let firmId = latest.firmId || '';
  if (!firmId) {
    const firms = new Set<string>();
    for (const id of latest.accountIds ?? []) {
      const f = lookup[id]?.firmId;
      if (f) firms.add(f);
    }
    if (firms.size === 1) firmId = [...firms][0];
  }

  const ids = new Set<string>([
    ...(latest.accountIds ?? []),
    ...Object.keys(latest.splitByAccount ?? {}),
  ]);
  const weights: Record<string, number> = {};
  for (const id of ids) {
    const acc = lookup[id];
    if (!acc || acc.disabled) continue;
    const splitGross = Number(latest.splitByAccount?.[id]?.gross) || 0;
    weights[id] = splitGross > 0 ? splitGross : 1;
  }

  return {
    method: latest.method || '',
    keptPct,
    status: latest.status || 'Pending',
    firmId,
    destinationAccountId: latest.destinationAccountId || '',
    weights,
  };
}
