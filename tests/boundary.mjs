// Run from CI against all shipped source. Requires @babel/parser as a dev dependency for parsing.
import {readFileSync,readdirSync,realpathSync} from 'node:fs';
import {resolve,relative,dirname,join,sep} from 'node:path';
import {createRequire} from 'node:module';
const root=realpathSync(process.argv[2]||'.');
const {parse}=createRequire(join(root,'package.json'))('@babel/parser');
const src=join(root,'src'), problems=[], counts={engine:0,ofs:0,host:0,cli:0};
const edges={engine:[],ofs:[],host:['engine','ofs'],cli:['host']};
const io={
 engine:[],
 ofs:['node:fs','node:fs/promises','node:path','yaml','ajv/dist/2020.js','ajv-formats'],
 host:['node:fs','node:fs/promises','node:path','node:sqlite','node:crypto','node:events','node:timers/promises'],
 cli:['node:readline/promises','node:process','node:path','node:os','node:util']
};
const inside=path=>relative(src,path).split(sep).join('/');
function scan(dir){
 for(const e of readdirSync(dir,{withFileTypes:true})){
  const path=join(dir,e.name),name=inside(path),layer=name.split('/')[0];
  const fail=m=>problems.push(name+' '+m);
  if(e.isSymbolicLink() || !Object.hasOwn(edges,layer)){fail('outside declared layout');continue}
  if(e.isDirectory()){scan(path);continue}
  if(!e.isFile() || !name.endsWith('.mjs')){fail('only .mjs shipped here');continue}
  const code=readFileSync(path,'utf8'),lines=code.split(/\r?\n/).filter(l=>l.trim());
  counts[layer]+=lines.length;
  if(lines.some(l=>l.length>140))fail('format source, line exceeds 140 characters');
  const file=parse(code,{sourceType:'module',createImportExpressions:true});
  function walk(n){
   if(!n||typeof n!=='object')return;
   if(Array.isArray(n)){n.forEach(walk);return}
   if(['ImportDeclaration','ExportNamedDeclaration','ExportAllDeclaration'].includes(n.type)&&n.source){
    const dep=n.source.value;
    if(dep.startsWith('./')||dep.startsWith('../')){
     const target=resolve(dirname(path),dep);
     const other=inside(target).split('/')[0];
     if(!dep.endsWith('.mjs')||/[?#%\\]/.test(dep)||!Object.hasOwn(edges,other)||
        (other!==layer&&!edges[layer].includes(other)))fail('forbidden edge '+dep);
    }else if(!io[layer].includes(dep))fail('disallowed import '+dep);
   }
   if(n.type==='ImportExpression'||n.type==='Import'||n.type==='Identifier'&&['require','eval','Function','globalThis','fetch','WebSocket'].includes(n.name))fail('dynamic loading or global I/O');
   if(n.type==='Identifier'&&n.name==='process'&&layer!=='cli')fail('process access');
   if(layer==='engine'&&n.type==='Identifier'&&['Date','performance','crypto','random','setTimeout','setInterval','console'].includes(n.name))fail('impure '+n.name);
   Object.values(n).forEach(walk);
  }
  walk(file);
 }
}
scan(src);
const total=Object.values(counts).reduce((a,b)=>a+b,0);
for(const [layer,n] of Object.entries(counts))if(!n)problems.push('empty '+layer);
if(counts.engine>600||total>3000)problems.push('size budget exceeded');
console.log(JSON.stringify({counts,total,problems},null,2));
if(problems.length)process.exitCode=1;
