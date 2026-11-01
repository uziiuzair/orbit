-- 005 the git collector reads every author, not only the founder. Clearing the git
-- cursors makes the next collect read each repo's whole history once, so teammates'
-- earlier commits reach the ledger too; (source, source_ref) keeps the founder's
-- commits from being ledgered twice.
UPDATE sync_state SET cursor = NULL WHERE source LIKE 'git://%';
