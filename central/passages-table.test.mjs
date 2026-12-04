import test from 'node:test';
import assert from 'node:assert/strict';
import {passagesTable,passagesTableSchema} from './passages-table.mjs';

test('a release table name is built only from exactly 20 lowercase hex characters; anything else is refused',()=>{
 assert.equal(passagesTable('6f305aedaa700967e8f4'),'knowledge_passages_6f305aedaa700967e8f4');
 assert.match(passagesTableSchema('0123456789abcdef0123'),/^CREATE TABLE IF NOT EXISTS knowledge_passages_0123456789abcdef0123 \(/);
 const refused=['','current','6f305aedaa700967e8f','6f305aedaa700967e8f40','6F305AEDAA700967E8F4','6f305aedaa700967e8g4',
  '6f305aedaa700967e8f4 ',' 6f305aedaa700967e8f4','6f305aedaa700967e8f4\n','6f305aedaa700967e8f4;','6f305aed-a700967e8f4',
  "x; DROP TABLE knowledge_meta; --","6f305aedaa700967e8f4; DROP TABLE knowledge_search",'knowledge_search','٦f305aedaa700967e8f4',
  null,undefined,12345678901234567890,['6f305aedaa700967e8f4'],{toString:()=>'6f305aedaa700967e8f4'}];
 for(const release of refused){
  assert.throws(()=>passagesTable(release),/KNOWLEDGE_RELEASE_INVALID/,JSON.stringify(String(release)));
  assert.throws(()=>passagesTableSchema(release),/KNOWLEDGE_RELEASE_INVALID/);
 }
});
