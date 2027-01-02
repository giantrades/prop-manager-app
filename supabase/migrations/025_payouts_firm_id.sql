-- 025 — payouts.firm_id: atribuição opcional de firm no payout.
-- Permite lançar payout sem conta (conta perdida/removida) mantendo os gráficos
-- por firm funcionando; payouts antigos usam a firm da conta como fallback.

alter table payouts add column if not exists firm_id text;
