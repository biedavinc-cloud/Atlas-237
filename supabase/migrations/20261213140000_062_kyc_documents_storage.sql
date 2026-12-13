-- 062 — KYC documents: private bucket, one folder per org and per trader
-- (<org_id>/<contact_id>/<file>). Reading needs to see the trader (portfolio
-- rules through the contacts RLS); adding or deleting is reserved to
-- compliance roles (owner, admin, manager, QC). 10 MB, PDF and images only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('kyc-documents', 'kyc-documents', false, 10485760, array['application/pdf', 'image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy kyc_docs_select on storage.objects for select to authenticated
  using (bucket_id = 'kyc-documents'
         and (storage.foldername(name))[1] = (select public.user_org_id())::text
         and exists (select 1 from public.contacts c where c.id::text = (storage.foldername(name))[2]));
create policy kyc_docs_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'kyc-documents'
              and (storage.foldername(name))[1] = (select public.user_org_id())::text
              and public.org_role_in(array['owner', 'admin', 'manager', 'qc'])
              and exists (select 1 from public.contacts c where c.id::text = (storage.foldername(name))[2]));
create policy kyc_docs_delete on storage.objects for delete to authenticated
  using (bucket_id = 'kyc-documents'
         and (storage.foldername(name))[1] = (select public.user_org_id())::text
         and public.org_role_in(array['owner', 'admin', 'manager', 'qc']));
