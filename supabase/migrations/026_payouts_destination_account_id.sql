-- 026 — payouts.destination_account_id: conta onde o líquido do payout cai.
-- Permite creditar o ledger na conta certa (wallet/banco/cash/crypto/outra conta)
-- para o patrimônio e a matemática por conta ficarem corretos.

alter table payouts add column if not exists destination_account_id text;
