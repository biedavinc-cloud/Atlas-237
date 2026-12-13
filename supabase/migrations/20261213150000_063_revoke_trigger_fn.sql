-- 063 — trading_tx_after_change() only runs as a trigger: no API access (advisor 0028/0029).
revoke all on function public.trading_tx_after_change() from public, anon, authenticated;
