// One plain table per knowledge release (owner order 2026-12-04). The Worker reads passages only by rowid, so no
// full-text table is needed in the cloud, and a full-text table's own merges read more the more it holds (2026-12-03:
// 325,269 and then 1,291,677 rows read for two full publishes). A plain table costs the same for every release, and an
// old release can later go with one DROP TABLE.
// The table name is built only from a release id that is exactly 20 lowercase hexadecimal characters; anything else is
// refused before any SQL is written.
export const RELEASE_ID=/^[0-9a-f]{20}$/;
export function passagesTable(release){
 if(typeof release!=='string'||!RELEASE_ID.test(release))throw new Error('KNOWLEDGE_RELEASE_INVALID');
 return 'knowledge_passages_'+release;
}
// Same columns the Worker reads from the shared full-text table; n is the rowid (the release's rowBase + passage number),
// so a release's search index finds its passages in either place.
export const passagesTableSchema=release=>`CREATE TABLE IF NOT EXISTS ${passagesTable(release)} (n INTEGER PRIMARY KEY,id TEXT,title TEXT,heading TEXT,text TEXT,url TEXT,kind TEXT,date TEXT)`;
export const PASSAGE_STORAGE='table';
