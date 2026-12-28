// Node 24. Run with implementation root as argument. Uses temporary homes only.
import {strict as a} from 'node:assert';
import {mkdtemp,rm,cp,readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
const mod=await import(pathToFileURL(resolve(process.argv[2]||'.','src/host/index.mjs')));
a.deepEqual(Object.keys(mod),['open']);
const {open}=mod;
const root=await mkdtemp(join(tmpdir(),'ofs-contract-'));
const fixtures=join(root,'fixtures');
let api,human;
const calls=[],checked=[],spaces=[];
let release;
const held=new Promise(r=>{release=r});
const check=async ({text,dir})=>{a.ok(dir);checked.push(text);return {ok:text.startsWith('def '),reason:'expected a function'}};
const workspace=async x=>{
  a.ok(x.effect && x.task && x.request);
  const dir=await mkdtemp(join(root,'space-'));
  spaces.push({...x,dir});
  return {dir};
};
const turn=async (x,signal,report)=>{
  calls.push(x);
  a.ok(x.effect && x.session && x.model==='local' && x.system && 'dir' in x);
  if(x.request==='slow'){await held;report({note:'half'})}
  if(x.kind==='judge'){
    a.equal(x.worker,'lead');
    if(x.prompt.startsWith('The reader requested'))return {yes:x.previous==='revise'};
    if(x.prompt.startsWith('The reader accepted'))return {yes:x.previous==='accept'};
    return {yes:true};
  }
  a.equal(x.kind,'work');
  if(x.worker==='author')return {text:x.request==='bad'?'invalid':x.previous==='revise'?'def f(): return 2':'def f(): return 1'};
  if(x.worker==='reader')return {text:x.previous.endsWith('2')?'accept':'revise'};
  return {text:x.stage};
};
turn.version=check.version=workspace.version='1';
async function boot(){
  human={};
  api=await open({home:join(root,'home'),human,turn,checks:{parses:check},workspace});
  a.deepEqual(Object.keys(api).sort(),['close','read','send','watch']);
}
function start(dir,key=dir,request='test'){
  return {kind:'start',key,dir:join(fixtures,dir),request};
}
const bad=async (operation,code)=>a.rejects(operation,e=>e.code===code && !!e.message && !!e.next);
async function until(id,status,after=0){
  const events=[];
  for await(const e of api.watch(id,after)){
    a.equal(e.id,id);a.equal(e.seq,after+events.length+1);events.push(e);
    if(status==='waiting' && e.type==='gate.opened')break;
  }
  const s=await api.read(id);
  a.equal(s.status,status);a.equal(events.at(-1)?.seq,s.seq);
  if(status!=='waiting')a.equal(events.at(-1).type,status);
  return s;
}
async function mutate(name,change,code){
  const dir=join(fixtures,name);
  await cp(join(fixtures,'maintenance'),dir,{recursive:true});
  const path=join(dir,'factory.yaml'),before=await readFile(path,'utf8'),n=calls.length;
  const after=change(before);a.notEqual(before,after);await writeFile(path,after);
  await bad(api.send(start(name)),code);a.equal(calls.length,n);
}
const timeout=setTimeout(()=>{console.error('Contract timed out');process.exit(1)},15000);
try{
  await cp(resolve(import.meta.dirname,'../fixtures'),fixtures,{recursive:true});
  await boot();
  await bad(api.send({kind:'publish',key:'unknown'},human),'invalid');
  const cmd=start('writing'),{id}=await api.send(cmd);
  const s=await until(id,'waiting');a.equal(s.gate.name,'editor');
  a.equal((await api.send(cmd)).id,id);a.equal(calls.length,1);
  await bad(api.send({...cmd,request:'other'}),'conflict');
  const reply={kind:'answer',key:'editor',id,gate:s.gate.id,text:'approve'};
  await bad(api.send(reply,{}),'forbidden');
  await bad(api.send({...reply,text:'no'},human),'answer');
  a.equal((await api.read(id)).seq,s.seq);
  await api.close();api=null;
  await writeFile(join(cmd.dir,'factory.yaml'),'broken: [');
  await boot();
  a.deepEqual(await api.read(id),s);
  await api.send(reply,human);
  const s2=await until(id,'waiting',s.seq);a.equal(s2.gate.name,'owner');
  a.notEqual(s.gate.id,s2.gate.id);
  await bad(api.send({...reply,key:'stale'},human),'conflict');
  await api.send({...reply,key:'owner',gate:s2.gate.id,text:'confirm'},human);
  a.equal((await until(id,'completed')).output,'finalize');
  a.equal(calls.length,2);a.equal(calls[0].session,calls[1].session);
  a.equal(calls[0].dir,null);a.equal(spaces.length,0);
  console.log('ok: durable pause, identity, ordered gates, replay and pinned plan');
  await cp(resolve(import.meta.dirname,'../fixtures/writing'),join(fixtures,'slow'),{recursive:true});
  const slow=await api.send(start('slow','slow','slow'));
  let seen=0,last=0;
  for await(const e of api.watch(slow.id)){
    a.equal(e.id,slow.id);
    if(e.type==='progress'){
      a.equal(e.seq,undefined);a.equal(e.data.note,'half');a.ok(e.data.effect && e.data.stage);seen++;continue;
    }
    a.equal(e.seq,++last);
    if(e.type==='requested')release();
    if(e.type==='gate.opened')break;
  }
  a.equal(seen,1);a.equal((await api.read(slow.id)).seq,last);
  console.log('ok: progress reaches a live watcher and stays out of the record');
  const m=await api.send(start('maintenance'));
  a.equal((await until(m.id,'completed')).output,'priority');
  a.equal(calls.filter(x=>x.task===m.id && x.kind==='judge').length,1);
  console.log('ok: first true wins, disconnected leaf allowed');
  const r=await api.send(start('repair','repair','Make f return 2'));
  const hold=await until(r.id,'waiting');
  const work=calls.filter(x=>x.task===r.id && x.kind==='work');
  a.deepEqual(work.map(x=>x.worker),['author','reader','author','reader','lead']);
  a.equal(new Set(work.map(x=>x.session)).size,3);
  a.equal(work[0].session,work[2].session);a.equal(work[1].session,work[3].session);
  a.equal(spaces.length,1);a.equal(spaces[0].task,r.id);
  a.deepEqual(spaces[0].repositories,[{owner:'example',name:'library'}]);
  a.ok(calls.filter(x=>x.task===r.id).every(x=>x.dir===spaces[0].dir));
  a.equal(hold.dir,spaces[0].dir);
  a.deepEqual(checked,['def f(): return 1','def f(): return 2']);
  await api.send({kind:'answer',key:'keep',id:r.id,gate:hold.gate.id,text:'keep'},human);
  await until(r.id,'completed');
  const b=await api.send(start('repair','invalid-code','bad'));
  a.equal((await until(b.id,'failed')).error.code,'check');
  a.equal(calls.filter(x=>x.task===b.id).length,1);
  a.equal(new Set(calls.map(x=>x.effect)).size,calls.length);
  a.equal(spaces.length,2);a.notEqual(spaces[0].dir,spaces[1].dir);
  console.log('ok: independent review, rework in one session, workspace, veto and human decision');
  await mutate('wrong-version',s=>s.replace('0.2.0','0.1'),'unsupported');
  await mutate('missing-target',s=>s.replace('stage: priority','stage: absent'),'invalid');
  await mutate('bad-root',s=>s.replace('worker: lead','worker: nobody'),'invalid');
  await mutate('unknown',s=>s+'\nstrange: true\n','invalid');
  await mutate('foreign',s=>s+'\nx-other: true\n','unsupported');
  await mutate('hooks',s=>s+'\nhooks: [{format: cursor, path: /hooks, strict: false}]\n','unsupported');
  await mutate('deferred',s=>s.replace('repositories: []','repositories: [{owner: example, name: tools, deferred: true}]'),'unsupported');
  await mutate('unbound',s=>s.replace('prompt: Classify','x-ref: {check: ghost}\n      prompt: Classify'),'unbound');
  console.log('ok: invalid and unsupported inputs refused before dispatch');
}finally{
  clearTimeout(timeout);
  await api?.close();
  await rm(root,{recursive:true,force:true});
}
