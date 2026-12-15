-- 077: optional second Cloudflare token for Email Routing rules (the main token keeps Workers,
-- Pages and DNS). Stored like every platform secret: Vault, name platform.CLOUDFLARE_EMAIL_TOKEN,
-- never returned to a browser. The value itself is set from /super-admin/keys (not in this file).
insert into public.platform_setting_defs (key, scope, pattern, allowed)
values ('CLOUDFLARE_EMAIL_TOKEN', 'secret', null, null)
on conflict (key) do nothing;
