-- A deterministic, mailbox-scoped Personal rule condition for repetitive mail.
alter table public.email_triage_rule_conditions
  drop constraint email_triage_rule_conditions_match_type_check,
  add constraint email_triage_rule_conditions_match_type_check
    check (match_type in (
      'exact_sender', 'authenticated_sender', 'list_id', 'authenticated_domain',
      'subject_contains', 'text_contains', 'semantic_matches', 'sender_domain',
      'recipient', 'account', 'sender_name_contains', 'has_attachment', 'notification_pattern'
    ));
