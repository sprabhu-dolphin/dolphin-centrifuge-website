// SQLite FTS5's own porter stemmer (fts5_tokenize.c), ported rule for rule, so the Worker finds the same index terms
// the knowledge_search table holds without asking the database. Checked against SQLite on every word of the corpus
// (central/search-index.mjs builds with it); words where they would differ travel with the index as exceptions.
const isVowel=(c,yIsVowel)=>c==='a'||c==='e'||c==='i'||c==='o'||c==='u'||(yIsVowel&&c==='y');
function gobbleVC(s,from,n,prevCons){
 let i=from,cons=prevCons;
 for(;i<n;i++){cons=!isVowel(s[i],cons);if(!cons)break;}
 for(i++;i<n;i++){cons=!isVowel(s[i],cons);if(cons)return i+1-from;}
 return 0;
}
const mGt0=(s,n)=>gobbleVC(s,0,n,false)>0;
const mGt1=(s,n)=>{const k=gobbleVC(s,0,n,false);return k>0&&gobbleVC(s,k,n,true)>0;};
const mEq1=(s,n)=>{const k=gobbleVC(s,0,n,false);return k>0&&gobbleVC(s,k,n,true)===0;};
function oStar(s,n){
 const last=s[n-1];if(last==='w'||last==='x'||last==='y')return false;
 let mask=0,cons=false;for(let i=0;i<n;i++){cons=!isVowel(s[i],cons);mask=((mask<<1)+(cons?1:0))&0xffff;}
 return (mask&7)===5;
}
function hasVowel(s,n){for(let i=0;i<n;i++)if(isVowel(s[i],i>0))return true;return false;}
const sOrT=(s,n)=>(s[n-1]==='s'||s[n-1]==='t')&&mGt1(s,n);
// [suffix, replacement, condition on the stem]; the first suffix that matches decides, as in SQLite's switch.
const step2=[['ational','ate'],['tional','tion'],['enci','ence'],['anci','ance'],['izer','ize'],['logi','log'],['bli','ble'],['alli','al'],['entli','ent'],['eli','e'],['ousli','ous'],['ization','ize'],['ation','ate'],['ator','ate'],['alism','al'],['iveness','ive'],['fulness','ful'],['ousness','ous'],['aliti','al'],['iviti','ive'],['biliti','ble']].map(([a,b])=>[a,b,mGt0]);
const step3=[['ical','ic'],['ness',''],['icate','ic'],['iciti','ic'],['ful',''],['ative',''],['alize','al']].map(([a,b])=>[a,b,mGt0]);
const step4=[['al'],['ance'],['ence'],['er'],['ic'],['able'],['ible'],['ant'],['ement'],['ment'],['ent'],['ion',null,sOrT],['ou'],['ism'],['ate'],['iti'],['ous'],['ive'],['ize']].map(([a,,c])=>[a,'',c||mGt1]);
function applyRules(s,rules){
 const n=s.length;
 for(const [suffix,replacement,cond] of rules){
  const L=suffix.length;
  if(n>L&&s.endsWith(suffix)&&s[n-2]===suffix[L-2]){return cond(s,n-L)?s.slice(0,n-L)+replacement:s;}
 }
 return s;
}
export function porterStem(token){
 let s=String(token);const n0=s.length;if(n0>64||n0<3)return s;
 // Step 1A
 if(s[s.length-1]==='s'){
  const n=s.length;
  if(s[n-2]==='e'){s=(n>4&&s[n-4]==='s'&&s[n-3]==='s')||(n>3&&s[n-3]==='i')?s.slice(0,n-2):s.slice(0,n-1);}
  else if(s[n-2]!=='s')s=s.slice(0,n-1);
 }
 // Step 1B
 let stepped=false;{
  const n=s.length;
  if(s[n-2]==='e'){
   if(n>3&&s.endsWith('eed')){if(mGt0(s,n-3))s=s.slice(0,n-3)+'ee';}
   else if(n>2&&s.endsWith('ed')){if(hasVowel(s,n-2)){s=s.slice(0,n-2);stepped=true;}}
  }else if(s[n-2]==='n'){
   if(n>3&&s.endsWith('ing')){if(hasVowel(s,n-3)){s=s.slice(0,n-3);stepped=true;}}
  }
 }
 if(stepped){
  const n=s.length;let b2=false;
  if(n>2&&(s.endsWith('at')||s.endsWith('bl')||s.endsWith('iz'))){s=s+'e';b2=true;}
  if(!b2){
   const c=s[s.length-1];
   if(!isVowel(c,false)&&c!=='l'&&c!=='s'&&c!=='z'&&c===s[s.length-2])s=s.slice(0,-1);
   else if(mEq1(s,s.length)&&oStar(s,s.length))s=s+'e';
  }
 }
 // Step 1C
 if(s[s.length-1]==='y'&&hasVowel(s,s.length-1))s=s.slice(0,-1)+'i';
 s=applyRules(s,step2);s=applyRules(s,step3);s=applyRules(s,step4);
 // Step 5a
 if(s[s.length-1]==='e'){const n=s.length-1;if(mGt1(s,n)||(mEq1(s,n)&&!oStar(s,n)))s=s.slice(0,-1);}
 // Step 5b
 if(s.length>1&&s[s.length-1]==='l'&&s[s.length-2]==='l'&&mGt1(s,s.length-1))s=s.slice(0,-1);
 return s;
}
// Which search-index row holds a term (FNV-1a), shared by the index builder and the Worker.
export function bucketOf(term,buckets){let h=0x811c9dc5;for(let i=0;i<term.length;i++){h^=term.charCodeAt(i);h=Math.imul(h,0x01000193)>>>0;}return h%buckets;}
