-- 074: security advisor follow-up. Trigger functions (068) and the role seeder (only called by
-- set_business_type) must not be callable through /rest/v1/rpc; triggers fire regardless of grants.
revoke all on function public.brokerage_on_ftd() from public, anon, authenticated;
revoke all on function public.brokerage_on_withdrawal() from public, anon, authenticated;
revoke all on function public.brokerage_on_customer_event() from public, anon, authenticated;
revoke all on function public.seed_brokerage_roles() from public, anon, authenticated;
alter function public.default_call_dispositions() set search_path = public;
