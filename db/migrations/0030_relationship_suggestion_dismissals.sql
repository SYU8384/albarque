-- People suggestions on Relationships: Albarque offers the people the owner
-- writes to, from stored mail, with or without AI. "Not a relationship" is kept
-- here so that address is never offered again. Adding a person needs no row:
-- a saved Relationship with that address is enough to stop the suggestion.

create table if not exists public.relationship_suggestion_dismissals (
  user_id uuid not null references auth.users(id) on delete cascade,
  email_normalized text not null check (email_normalized = lower(email_normalized) and position('@' in email_normalized) > 1),
  dismissed_at timestamptz not null default now(),
  primary key (user_id, email_normalized)
);
alter table public.relationship_suggestion_dismissals enable row level security;
