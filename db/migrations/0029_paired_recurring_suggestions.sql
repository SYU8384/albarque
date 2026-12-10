-- Recurring-context learning (om_finish_recurring_context) offers a person or
-- organization twice: a memory suggestion under Knowledge > Memory and a
-- Relationship suggestion, both carrying the same identity key. Deciding one
-- now settles the other, so the owner answers once and the same text is never
-- saved in both places.
--
-- Memory remembered or not saved -> the open Relationship suggestion closes.
-- Relationship card approved     -> the memory suggestion is archived; the card holds it.
-- Relationship card dismissed    -> the memory suggestion is dropped.
--
-- A Relationship suggestion the owner already edited is left open, as the
-- source-withdrawal triggers do. The archived memory keeps withdrawn=false, so
-- om_finish_recurring_context treats it as an owner decision and never
-- re-suggests it.

-- Memory reconciliation (om_apply_memory_reconciliation) replaces a suggestion's
-- reconciliation, which drops recurringContext, and archives the suggestions it
-- merged. The pairing must survive that, so a reconciled suggestion keeps the
-- identities in reconciliation.recurringIdentities, and the merged siblings are
-- found through supersededIds.

create or replace function public.om_recurring_identity_list(r jsonb) returns text[]
  language sql immutable set search_path to 'public' as $$
  select array_remove(array[r->'recurringContext'->>'identity'],null)||coalesce(array(
    select jsonb_array_elements_text(case when jsonb_typeof(r->'recurringIdentities')='array' then r->'recurringIdentities' else '[]'::jsonb end)),'{}')
$$;

create or replace function public.om_recurring_identities(p_user_id uuid, r jsonb) returns text[]
  language sql stable security definer set search_path to 'public' as $$
  select coalesce(array(select distinct x from unnest(public.om_recurring_identity_list(r)||coalesce((
    select array_agg(i) from canonical_memory_entries e, unnest(public.om_recurring_identity_list(e.reconciliation)) i
    where e.user_id=p_user_id and jsonb_typeof(r->'supersededIds')='array'
      and e.id::text in (select jsonb_array_elements_text(r->'supersededIds'))),'{}')) x where x is not null),'{}')
$$;

create or replace function public.om_keep_recurring_identities() returns trigger
  language plpgsql set search_path to 'public' as $$
declare kept text[] := public.om_recurring_identities(old.user_id, old.reconciliation);
begin
  if cardinality(kept)=0 or new.reconciliation->'recurringContext' is not null then return new; end if;
  new.reconciliation := coalesce(new.reconciliation,'{}'::jsonb)||jsonb_build_object('recurringIdentities',
    to_jsonb(array(select distinct x from unnest(kept||public.om_recurring_identity_list(new.reconciliation)) x)));
  return new;
end $$;

drop trigger if exists recurring_memory_keeps_identities on public.canonical_memory_entries;
create trigger recurring_memory_keeps_identities
  before update of reconciliation on public.canonical_memory_entries
  for each row when (old.reconciliation is distinct from new.reconciliation)
  execute function public.om_keep_recurring_identities();

create or replace function public.om_settle_paired_relationship_suggestion() returns trigger
  language plpgsql security definer set search_path to 'public' as $$
declare identities text[] := public.om_recurring_identities(new.user_id, new.reconciliation);
begin
  if cardinality(identities)=0 or old.status <> 'suggested' or new.status not in ('active','deleted') then return new; end if;
  update workspace_proposal_batches b set status='superseded',resolved_at=now(),updated_at=now(),
    reason=case when new.status='active' then 'Kept in Memory instead.' else 'Not saved from Memory.' end
  where b.user_id=new.user_id and b.canonical_identity_key=any(identities) and b.status in ('pending','partially_approved')
    and coalesce(cardinality(b.user_edited_fields),0)=0
    and not exists(select 1 from pending_workspace_mutations m where m.user_id=new.user_id
      and m.proposal_batch_id=b.id and coalesce(cardinality(m.user_edited_fields),0)>0);
  return new;
end $$;

drop trigger if exists recurring_memory_settles_relationship on public.canonical_memory_entries;
create trigger recurring_memory_settles_relationship
  after update of status on public.canonical_memory_entries
  for each row when (old.status = 'suggested' and new.status in ('active','deleted'))
  execute function public.om_settle_paired_relationship_suggestion();

create or replace function public.om_settle_paired_memory_suggestion() returns trigger
  language plpgsql security definer set search_path to 'public' as $$
declare kept boolean := new.status in ('approved','partially_approved'); entry public.canonical_memory_entries;
begin
  if new.canonical_identity_key is null or new.canonical_identity_key not like 'recurring:%' then return new; end if;
  for entry in select * from canonical_memory_entries e where e.user_id=new.user_id and e.status='suggested'
    and new.canonical_identity_key=any(public.om_recurring_identities(e.user_id,e.reconciliation)) for update loop
    update canonical_memory_entries e set status=case when kept then 'archived' else 'deleted' end,
      revision=e.revision+1,last_reviewed_at=now(),updated_at=now(),
      reconciliation=case when e.reconciliation ? 'recurringContext'
        then jsonb_set(e.reconciliation,'{recurringContext}',e.reconciliation->'recurringContext'||jsonb_build_object('settledBy','relationship'))
        else e.reconciliation||jsonb_build_object('settledBy','relationship') end
    where e.id=entry.id;
    insert into canonical_memory_entry_events(user_id,entry_id,event_type,reason,source,before_json,after_json)
    values(new.user_id,entry.id,case when kept then 'archived' else 'deleted' end,
      case when kept then 'Saved as a Relationship card instead.' else 'Dismissed from Relationships.' end,
      'relationship_review',to_jsonb(entry),jsonb_build_object('status',case when kept then 'archived' else 'deleted' end));
  end loop;
  return new;
end $$;

drop trigger if exists recurring_relationship_settles_memory on public.workspace_proposal_batches;
create trigger recurring_relationship_settles_memory
  after update of status on public.workspace_proposal_batches
  for each row when (old.status in ('pending','partially_approved') and new.status in ('approved','partially_approved','rejected')
    and old.status is distinct from new.status)
  execute function public.om_settle_paired_memory_suggestion();
