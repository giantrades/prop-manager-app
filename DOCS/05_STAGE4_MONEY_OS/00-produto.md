# STAGE 4 — Money OS (payout vira cadeia financeira)

## Payout Center (`PayoutCenter.tsx`)

```
Payout #12 | FTMO 100K | Eligible YES | Gross $3,200 | Fee $640 | Recebe $2,560
Wise 3-5d | Tax est $384 | Disponível investir $1,700
"O que fez com esse payout?" -> $384 Tax reserve / $700 Living / $1,000 Invest / $476 Cash
```

Regras por firm: minProfit, minDays, fee%, method fee. Botão `Sacar $X -> líquido $Y`.

## Wallets (`Wallets.tsx`)

`Wise $12k | C6 R$18k | Nubank R$4k | Pix | Crypto $3k`, multi-moeda USD/BRL/EUR/Crypto.
Ledger unificado: inflows payouts, outflows despesas, aportes. Responde "quanto realmente tenho?".

## Expenses (lite, trader-first)

Categorias: Moradia/Alimentação/Transporte/Saúde/Lazer/Impostos/Trading/Invest/Educação.
`Income = Payouts + Trading + Other - Expenses = Free Cash`. Sem YNAB completo.

## Tax Cockpit (`TaxCockpit.tsx`, cockpit não ERP)

Month, day-trade net, swing net, fees, carry prejuízo, `Taxable`, `Est tax`, `⚠ Prepare DARF`.
Separar Day 20% / Swing 15% / Payout internacional. Contador prazo DARF.

## Firm P&L (exigência: "quanto gastei com cada propfirm?")

Painel hoje confuso porque custo não existe no schema. Novo:

```
FIRM E8
  Challenges pagos .... $499 (3x)
  Resets .............. $150 (1x)
  Mensalidades ........ $0
  Payouts recebidos ... $2,560
  Fees firm ........... -$640
  Comissões/swap ...... -$87
  Rebates ............. +$42
  LUCRO FIRM .......... +$1,376
```

- Todo custo entra como `Transaction kind=challenge_cost|reset_fee|monthly_fee` com `firmId+accountId`.
- Rebates como `kind=rebate` positivo (nunca abater direto na fee — auditoria).
- Trade carrega `commission+swap+rebate` separados (não só `result_net`).
- View por firm E por conta: `Accounts.jsx` mostra `recebido - gasto - fees + rebates`, não só `currentFunding`.

## Payout sem conta (firm-only) + defaults do form

- `Payout.firmId` (aditivo, migration `025_payouts_firm_id`): permite lançar payout sem
  conta quando a conta foi perdida/removida. Gráficos e cards por firm resolvem a firm
  pela conta e caem para `payout.firmId` (`payoutNetShares`/`payoutFirmIds` em
  `payoutAttribution.ts`). Payouts antigos continuam usando a firm da conta.
- O form de novo payout pré-preenche método, parte (`keptPct = net/gross`), status, firm
  e contas/pesos do último payout preenchido (`payoutFormDefaults`); gross, data e
  anexos continuam novos. Sem histórico, método fica vazio (sem `Wise` hardcoded).

## Payout líquido (net) nos agregadores pessoais

- O ledger mantém `payout_in` = gross e `fee` irmã = −fee (Firm P&L precisa disso).
  Caixa pessoal/Gastos/Home/Investimentos/Relatórios/Goals usam o **NET** via
  `personalIncomeAmount` / `payoutFeeByIncomeTxId` (gross − fee irmã; fallback
  `payout_in` sem fee = valor já líquido).
- `computeNetWorth`: payouts `Paid` sem crédito em conta de caixa entram no caixa
  (senão o patrimônio ficava zerado com payouts recebidos); `Pending`/`Approved` entram
  em recebíveis. Payout creditado em wallet/bank/cash não é contado duas vezes.
- `WidgetGrid`: sem barra “Restaurar padrão”; o reset é um botão pequeno de seta ao lado
  do seletor de período (`WidgetResetButton`), sem tooltip.
- `Payout.destinationAccountId` (migration `026_payouts_destination_account_id`): conta de
  destino do líquido (opcional; N/A = gasto imediato, não entra no patrimônio).
  `applyPayout` credita o ledger nessa conta (gross + fee negativa = net); o form
  pré-preenche o destino do último payout e o payout mostra `→ conta destino` na lista.
- Payouts são editáveis na lista (lápis): o form reabre preenchido; salvar atualiza o
  `Payout` e `DataChainEngine.updatePayout` remove os `payout_in`/`fee` antigos e
  reaplica no ledger (novo valor/data/destino/firm). Excluir payout limpa também os
  lançamentos ligados a ele (`deletePayout`). Payout Pago sem destino NÃO entra no
  patrimônio (gasto imediato); só entra pela conta de destino escolhida.
