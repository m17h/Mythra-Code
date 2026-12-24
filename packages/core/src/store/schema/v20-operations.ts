// `snapshots.merging` notes a rebase, cherry-pick or revert under way too, not only a merge. The version
// before wrote "" while one was, so its "" doesn't say that nothing was: nobody looked.
export const V20_OPERATIONS = `
UPDATE snapshots SET merging = NULL WHERE merging = '';
`;
