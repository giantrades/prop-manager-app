// Atribuição de payout (firm-only) + defaults do form a partir do último payout.
import { describe, it, expect } from 'vitest';
import { MemoryDbAdapter, createMemoryBackend } from '../adapter';
import { DataService } from '../DataService';
import { DataChainEngine } from '../DataChainEngine';
import { EventBus } from '../events';
import {
  payoutNetShares,
  payoutFirmIds,
  payoutFirmId,
  payoutFormDefaults,
} from '../payoutAttribution';
import { computeFreeCash, incomeByKind, lifestyleCoverage } from '../money';
import { computeNetWorth } from '../wealth';
import type { Account, Payout, Transaction } from '../types';

const accounts = [
  { id: 'acc-ftmo', firmId: 'firm-ftmo' },
  { id: 'acc-e8', firmId: 'firm-e8' },
  { id: 'acc-off', firmId: 'firm-ftmo', disabled: true },
];
const accountById = Object.fromEntries(accounts.map((a) => [a.id, a]));

describe('payoutNetShares / payoutFirmIds', () => {
  it('payout só com firm (sem contas) atribui o net inteiro à firm', () => {
    const payout = { accountIds: [], splitByAccount: {}, firmId: 'firm-ftmo', net: 800 };
    expect(payoutNetShares(payout, accountById)).toEqual([
      { accountId: undefined, firmId: 'firm-ftmo', net: 800 },
    ]);
    expect(payoutFirmIds(payout, accountById)).toEqual(['firm-ftmo']);
    expect(payoutFirmId(payout, accountById)).toBe('firm-ftmo');
  });

  it('com split usa a firm da conta; conta desconhecida cai para payout.firmId', () => {
    const payout = {
      accountIds: ['acc-ftmo', 'conta-perdida'],
      firmId: 'firm-e8',
      splitByAccount: {
        'acc-ftmo': { gross: 600, fee: 120, net: 480 },
        'conta-perdida': { gross: 400, fee: 80, net: 320 },
      },
    };
    expect(payoutNetShares(payout, accountById)).toEqual([
      { accountId: 'acc-ftmo', firmId: 'firm-ftmo', net: 480 },
      { accountId: 'conta-perdida', firmId: 'firm-e8', net: 320 },
    ]);
    expect(payoutFirmIds(payout, accountById).sort()).toEqual(['firm-e8', 'firm-ftmo']);
  });

  it('sem split divide igual entre contas (regra dos cards existentes)', () => {
    const payout = { accountIds: ['acc-ftmo', 'acc-e8'], splitByAccount: {}, net: 1000 };
    expect(payoutNetShares(payout, accountById)).toEqual([
      { accountId: 'acc-ftmo', firmId: 'firm-ftmo', net: 500 },
      { accountId: 'acc-e8', firmId: 'firm-e8', net: 500 },
    ]);
  });

  it('sem conta e sem firm não inventa atribuição', () => {
    const payout = { accountIds: [], splitByAccount: {}, net: 1000 };
    expect(payoutNetShares(payout, accountById)).toEqual([]);
    expect(payoutFirmIds(payout, accountById)).toEqual([]);
    expect(payoutFirmId(payout, accountById)).toBeUndefined();
  });
});

describe('payoutFormDefaults', () => {
  it('sem histórico devolve defaults neutros (sem Wise hardcoded)', () => {
    expect(payoutFormDefaults([], accounts)).toEqual({
      method: '', keptPct: 0.8, status: 'Pending', firmId: '', destinationAccountId: '', weights: {},
    });
  });

  it('repete método/parte/status/firm/contas-pesos do último payout preenchido', () => {
    const payouts = [
      {
        id: 'antigo', accountIds: ['acc-e8'], gross: 1000, fee: 200, net: 800,
        splitByAccount: { 'acc-e8': { gross: 1000, net: 800, fee: 200 } },
        status: 'Paid', method: 'Wise', date: '2026-01-01', updatedAt: '2026-01-01T10:00:00Z',
      },
      {
        id: 'recente', accountIds: ['acc-ftmo', 'acc-e8'], gross: 1000, fee: 150, net: 850,
        splitByAccount: {
          'acc-ftmo': { gross: 700, net: 595, fee: 105 },
          'acc-e8': { gross: 300, net: 255, fee: 45 },
        },
        status: 'Approved', method: 'Pix', destinationAccountId: 'acc-wallet',
        date: '2026-02-01', updatedAt: '2026-02-01T10:00:00Z',
      },
    ];
    expect(payoutFormDefaults(payouts, accounts)).toEqual({
      method: 'Pix',
      keptPct: 0.85,
      status: 'Approved',
      firmId: '',
      destinationAccountId: 'acc-wallet',
      weights: { 'acc-ftmo': 700, 'acc-e8': 300 },
    });
  });

  it('último payout firm-only repete a firm/destino e não marca contas', () => {
    const payouts = [{
      id: 'p', accountIds: [], splitByAccount: {}, firmId: 'firm-ftmo',
      destinationAccountId: 'acc-wallet',
      gross: 2000, fee: 400, net: 1600, status: 'Pending', method: 'Pix',
      date: '2026-03-01', updatedAt: '2026-03-01T12:00:00Z',
    }];
    expect(payoutFormDefaults(payouts, accounts)).toEqual({
      method: 'Pix', keptPct: 0.8, status: 'Pending', firmId: 'firm-ftmo',
      destinationAccountId: 'acc-wallet', weights: {},
    });
  });

  it('ignora conta desabilitada no pré-preenchimento e deriva firm única', () => {
    const payouts = [{
      id: 'p', accountIds: ['acc-ftmo', 'acc-off'], gross: 1000, fee: 200, net: 800,
      splitByAccount: {
        'acc-ftmo': { gross: 700, net: 560, fee: 140 },
        'acc-off': { gross: 300, net: 240, fee: 60 },
      },
      status: 'Paid', method: 'Pix', date: '2026-03-01', updatedAt: '2026-03-01T12:00:00Z',
    }];
    expect(payoutFormDefaults(payouts, accounts)).toEqual({
      method: 'Pix', keptPct: 0.8, status: 'Paid', firmId: 'firm-ftmo',
      destinationAccountId: '', weights: { 'acc-ftmo': 700 },
    });
  });
});

describe('DataChainEngine.applyPayout — payout sem conta (firm-only)', () => {
  it('cria payout_in + fee no ledger preservando a firm', async () => {
    const adapter = new MemoryDbAdapter(createMemoryBackend());
    const bus = new EventBus();
    const ds = new DataService({ adapter, deviceId: 'dev-test', bus, channel: null });
    const chain = new DataChainEngine(ds);
    const payout: Payout = {
      id: 'payout-firm-only',
      accountIds: [],
      firmId: 'firm-ftmo',
      gross: 1000,
      fee: 200,
      net: 800,
      splitByAccount: {},
      status: 'Paid',
      method: 'Pix',
      attachments: {},
      date: '2026-03-01T12:00:00Z',
      updatedAt: '2026-03-01T12:00:00Z',
      deviceId: 'dev-test',
      version: 0,
    };
    const result = await chain.applyPayout(payout);
    expect(result.totalNet).toBe(800);
    expect(result.totalFee).toBe(200);
    const txs = await ds.transactions.list();
    const inTx = txs.find((t) => t.kind === 'payout_in');
    const feeTx = txs.find((t) => t.kind === 'fee');
    expect(inTx).toMatchObject({ amount: 1000, firmId: 'firm-ftmo', accountId: '' });
    expect(feeTx).toMatchObject({ amount: -200, firmId: 'firm-ftmo', accountId: '' });
    // Nenhuma conta é quebrada/inventada no ledger.
    const acct: Account | undefined = await ds.accounts.get('firm-ftmo');
    expect(acct).toBeUndefined();
  });

  it('credita o líquido na conta de destino escolhida (payout.destinationAccountId)', async () => {
    const adapter = new MemoryDbAdapter(createMemoryBackend());
    const bus = new EventBus();
    const ds = new DataService({ adapter, deviceId: 'dev-test', bus, channel: null });
    const chain = new DataChainEngine(ds);
    const payout: Payout = {
      id: 'payout-dest', accountIds: ['acct-prop'], firmId: 'firm-ftmo',
      destinationAccountId: 'acct-wallet',
      gross: 10000, fee: 2000, net: 8000,
      splitByAccount: { 'acct-prop': { gross: 10000, net: 8000, fee: 2000 } },
      status: 'Paid', method: 'Pix', attachments: {}, date: '2026-03-10T12:00:00Z',
      updatedAt: '2026-03-10T12:00:00Z', deviceId: 'dev-test', version: 0,
    };
    await chain.applyPayout(payout);
    const txs = await ds.transactions.list();
    expect(txs.find((t) => t.kind === 'payout_in')).toMatchObject({ accountId: 'acct-wallet', amount: 10000 });
    expect(txs.find((t) => t.kind === 'fee')).toMatchObject({ accountId: 'acct-wallet', amount: -2000 });
    expect(txs.filter((t) => t.accountId === 'acct-wallet').reduce((s, t) => s + t.amount, 0)).toBe(8000);
  });

  it('updatePayout remove lançamentos antigos e recria com novo valor/destino; deletePayout limpa tudo', async () => {
    const adapter = new MemoryDbAdapter(createMemoryBackend());
    const bus = new EventBus();
    const ds = new DataService({ adapter, deviceId: 'dev-test', bus, channel: null });
    const chain = new DataChainEngine(ds);
    const base: Payout = {
      id: 'payout-edit', accountIds: ['acct-prop'], firmId: 'firm-ftmo',
      destinationAccountId: 'acct-wallet-a',
      gross: 1000, fee: 200, net: 800,
      splitByAccount: { 'acct-prop': { gross: 1000, net: 800, fee: 200 } },
      status: 'Paid', method: 'Pix', attachments: {}, date: '2026-03-10T12:00:00Z',
      updatedAt: '2026-03-10T12:00:00Z', deviceId: 'dev-test', version: 0,
    };
    await chain.applyPayout(base);
    const updated: Payout = {
      ...base,
      destinationAccountId: 'acct-wallet-b',
      gross: 2000, fee: 400, net: 1600,
      splitByAccount: { 'acct-prop': { gross: 2000, net: 1600, fee: 400 } },
      method: 'Bank',
    };
    await chain.updatePayout(updated);
    let txs = await ds.transactions.list();
    expect(txs.find((t) => t.kind === 'payout_in')).toMatchObject({ accountId: 'acct-wallet-b', amount: 2000 });
    expect(txs.find((t) => t.kind === 'fee')).toMatchObject({ accountId: 'acct-wallet-b', amount: -400 });
    expect(txs.some((t) => t.accountId === 'acct-wallet-a')).toBe(false);
    expect(txs).toHaveLength(2);

    await chain.deletePayout('payout-edit');
    txs = await ds.transactions.list();
    expect(txs).toHaveLength(0);
  });

  it('destinationAccountId vazio (gasto imediato) não credita a conta de origem', async () => {
    const adapter = new MemoryDbAdapter(createMemoryBackend());
    const bus = new EventBus();
    const ds = new DataService({ adapter, deviceId: 'dev-test', bus, channel: null });
    const chain = new DataChainEngine(ds);
    const payout: Payout = {
      id: 'payout-imediato', accountIds: ['acct-prop'], firmId: 'firm-ftmo',
      destinationAccountId: '',
      gross: 1000, fee: 200, net: 800,
      splitByAccount: { 'acct-prop': { gross: 1000, net: 800, fee: 200 } },
      status: 'Paid', method: 'Pix', attachments: {}, date: '2026-03-10T12:00:00Z',
      updatedAt: '2026-03-10T12:00:00Z', deviceId: 'dev-test', version: 0,
    };
    await chain.applyPayout(payout);
    const txs = await ds.transactions.list();
    expect(txs.every((t) => t.accountId === '')).toBe(true);
    expect(txs.find((t) => t.kind === 'payout_in')?.firmId).toBe('acct-prop');
  });
});

describe('Payout líquido nos agregadores pessoais (gross − fee)', () => {
  it('computeFreeCash/incomeByKind/lifestyleCoverage contam NET, não gross', async () => {
    const adapter = new MemoryDbAdapter(createMemoryBackend());
    const bus = new EventBus();
    const ds = new DataService({ adapter, deviceId: 'dev-test', bus, channel: null });
    const chain = new DataChainEngine(ds);
    const payout: Payout = {
      id: 'payout-net',
      accountIds: ['acct-prop'],
      firmId: 'firm-ftmo',
      gross: 10000,
      fee: 2000,
      net: 8000,
      splitByAccount: { 'acct-prop': { gross: 10000, net: 8000, fee: 2000 } },
      status: 'Paid',
      method: 'Pix',
      attachments: {},
      date: '2026-03-10T12:00:00Z',
      updatedAt: '2026-03-10T12:00:00Z',
      deviceId: 'dev-test',
      version: 0,
    };
    await chain.applyPayout(payout);
    const txs = await ds.transactions.list();
    expect(txs.find((t) => t.kind === 'payout_in')?.amount).toBe(10000);
    expect(txs.find((t) => t.kind === 'fee')?.amount).toBe(-2000);

    expect(computeFreeCash(txs, '2026-03')).toEqual({ income: 8000, expenses: 0, freeCash: 8000 });
    expect(incomeByKind(txs, '2026-03')).toEqual([{ kind: 'payout_in', total: 8000, count: 1 }]);
    expect(lifestyleCoverage(txs, '2026-03')).toMatchObject({ payouts: 8000, income: 8000 });
  });

  it('netWorth só conta payout Paid pela conta de destino; sem destino não vira patrimônio', () => {
    const wallet: Account = {
      id: 'acct-wallet', kind: 'wallet', name: 'Wise', currency: 'USD', hidden: false, defaultWeight: 1,
      updatedAt: '2026-03-01T00:00:00Z', deviceId: 'dev-test', version: 0,
    } as Account;
    const paid = {
      id: 'p-paid', accountIds: ['acct-prop'], firmId: 'firm-ftmo', gross: 10000, fee: 2000, net: 8000,
      splitByAccount: {}, status: 'Paid', method: 'Pix', attachments: {},
      updatedAt: '2026-03-10T12:00:00Z', deviceId: 'dev-test', version: 0,
    } as Payout;

    // Pago sem crédito em conta de caixa (sem destino / gasto imediato): não é patrimônio.
    const uncredited = computeNetWorth({
      accounts: [], transactions: [], positions: [], payouts: [paid], now: '2026-07-01T12:00:00Z',
    });
    expect(uncredited.components.cash).toBe(0);
    expect(uncredited.netWorth).toBe(0);

    // Creditado numa wallet (gross + fee = net no ledger): entra no cash.
    const txIn: Transaction = {
      id: 'p-paid:acct-wallet:payout_in', accountId: 'acct-wallet', kind: 'payout_in', amount: 10000,
      currency: 'USD', date: '2026-03-10T12:00:00Z', ref: { type: 'payoutId', id: 'p-paid' },
      updatedAt: '2026-03-10T12:00:00Z', deviceId: 'dev-test', version: 0,
    };
    const txFee: Transaction = {
      id: 'p-paid:acct-wallet:fee', accountId: 'acct-wallet', kind: 'fee', amount: -2000,
      currency: 'USD', date: '2026-03-10T12:00:00Z', ref: { type: 'payoutId', id: 'p-paid' },
      updatedAt: '2026-03-10T12:00:00Z', deviceId: 'dev-test', version: 0,
    };
    const credited = computeNetWorth({
      accounts: [wallet], transactions: [txIn, txFee], positions: [], payouts: [paid], now: '2026-07-01T12:00:00Z',
    });
    expect(credited.components.cash).toBe(8000);
    expect(credited.netWorth).toBe(8000);

    // Payout aprovado ainda não pago entra como recebível.
    const approved = computeNetWorth({
      accounts: [], transactions: [], positions: [], payouts: [{ ...paid, status: 'Approved' }], now: '2026-07-01T12:00:00Z',
    });
    expect(approved.components.receivables).toBe(8000);
    expect(approved.netWorth).toBe(8000);
  });
});
