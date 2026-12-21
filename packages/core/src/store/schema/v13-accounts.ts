// Schema v13 (PLAN M3.38, decisions/0013): more than one Claude and Codex account. A logged request
// remembers the account whose folder logged it; NULL is the user's own sign-in, the first account.
// A request in a session Mythra ran counts as the account of the turn it ran in (the turn's binding
// says), whichever folder holds it: a conversation carried to another account is in both. No
// extra account logged anything before this, so no log is read again.
export const V13_ACCOUNTS = `
ALTER TABLE usage_history ADD COLUMN account TEXT;
`;
