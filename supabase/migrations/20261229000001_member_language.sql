-- Each person picks the language Homebase speaks to them in: the app and their notifications.
-- Anyone who can edit a person (themselves, or an admin) can change it, like their name.
alter table public.household_members
  add column if not exists language text not null default 'en'
  constraint household_members_language_check check (language in ('en', 'vi'));
