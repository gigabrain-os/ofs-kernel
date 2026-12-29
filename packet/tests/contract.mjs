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
const check=async ({text,dir,results})=>{a.ok(dir && results);checked.push(text);return {ok:text.startsWith('def '),reason:'expected a function'}};
const workspace=async x=>{
  a.ok(x.effect && x.task && x.request);
  const dir=await mkdtemp(join(root,'space-'));
  spaces.push({...x,dir});
  return {dir};
};
const turn=async (x,signal,report)=>{
  calls.push(x);
  a.ok(x.effect && x.session && x.model==='local' && x.system && 'dir' in x && x.results && x.answers);
  if(x.request==='slow'){await held;report({note:'half'})}
  if(x.kind==='judge'){
    a.equal(x.worker,'lead');
    if(x.prompt.startsWith('The reader requested'))return {yes:x.previous==='revise'};
    if(x.prompt.startsWith('The reader accepted'))return {yes:x.previous==='accept'};
    if(x.prompt.startsWith('The owner answered'))return {yes:x.prompt===`The owner answered ${x.answers.decision.text}.`};
    return {yes:true};
  }
  a.equal(x.kind,'work');
  if(x.worker==='author')return {text:x.request==='bad'?'invalid':x.previous==='revise'?'def f(): return 2':'def f(): return 1'};
  if(x.worker==='reader')return {text:x.previous.endsWith('2')?'accept':'revise'};
  if(x.worker==='writer')return {text:'entry '+x.visit};
  if(x.worker==='publisher')return {text:x.results.approve.answers.decision.text+' '+x.results.compose.text};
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
  for(const by of ['',7,null,{name:'ana'}])await bad(api.send({...start('writing'),by}),'invalid');
  for(const x of [undefined,'',7])await bad(api.watch(x).next(),'invalid');
  await bad(api.watch('absent').next(),'missing');
  const cmd=start('writing'),{id}=await api.send(cmd);
  const s=await until(id,'waiting');a.equal(s.gate.name,'editor');
  a.equal((await api.send(cmd)).id,id);a.equal(calls.length,1);
  await bad(api.send({...cmd,request:'other'}),'conflict');
  const reply={kind:'answer',key:'editor',id,gate:s.gate.id,text:'approve'};
  await bad(api.send(reply,{}),'forbidden');
  await bad(api.send({...reply,by:'owner'}),'forbidden');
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
  const whole=(async()=>{const got=[];for await(const e of api.watch(null)){got.push(e);if(e.id===slow.id && e.type==='gate.opened')return got}})();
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
  a.ok((await whole).every(e=>e.type!=='progress'));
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
  const l=await api.send(start('listing')),ask=await until(l.id,'waiting');
  a.equal(ask.gate.outputs,'publish | revise');
  const back={kind:'answer',key:'back',id:l.id,gate:ask.gate.id,text:'revise',note:'Shorter title'};
  for(const text of ['no','publish | revise','publish '])await bad(api.send({...back,text},human),'answer');
  await api.close();api=null;turn.version='2';
  await boot();
  const stuck=await api.read(l.id);
  a.equal(stuck.status,'waiting');a.equal(stuck.seq,ask.seq);a.equal(stuck.error.code,'unbound');
  await api.close();api=null;turn.version='1';
  await boot();
  a.deepEqual(await api.read(l.id),ask);
  await api.send(back,human);
  await bad(api.send({...back,note:'Longer title'},human),'conflict');
  const again=await until(l.id,'waiting',ask.seq);
  await api.send({kind:'answer',key:'publish',id:l.id,gate:again.gate.id,text:'publish'},human);
  a.equal((await until(l.id,'completed')).output,'publish entry 3');
  const jobs=calls.filter(x=>x.task===l.id && x.kind==='work');
  a.deepEqual(jobs.map(x=>[x.visit,x.stage]),[[1,'compose'],[2,'approve'],[3,'compose'],[4,'approve'],[5,'publish']]);
  a.equal(jobs[0].previous,null);a.deepEqual(jobs[0].answers,{});a.deepEqual(jobs[0].results,{});
  const sentBack={decision:{text:'revise',note:'Shorter title'}},accepted={decision:{text:'publish',note:null}};
  a.equal(jobs[2].previous,'approve');a.deepEqual(jobs[2].answers,sentBack);
  a.deepEqual(jobs[2].results,{compose:{visit:1,text:'entry 1',answers:{}},approve:{visit:2,text:'approve',answers:sentBack}});
  a.deepEqual(jobs[3].answers,{});
  a.deepEqual(jobs[4].answers,accepted);
  a.deepEqual(jobs[4].results,{compose:{visit:3,text:'entry 3',answers:{}},approve:{visit:4,text:'approve',answers:accepted}});
  const log=[];
  for await(const e of api.watch(l.id))log.push(e);
  a.ok(log.some(e=>e.type==='returned' && e.data.stage==='compose' && e.data.visit===3 && e.data.text==='entry 3'));
  a.deepEqual(log.filter(e=>e.type==='gate.answered').map(e=>[e.data.text,e.data.note]),[['revise','Shorter title'],['publish',null]]);
  console.log('ok: several answers, a note, earlier results and a held binding');
  const from={...start('writing','from-abroad'),dir:join(fixtures,'slow'),by:'factory:shop'};
  const f=await api.send(from),open1=await until(f.id,'waiting');
  a.equal((await api.send(from)).id,f.id);
  await bad(api.send({...from,by:'factory:other'}),'conflict');
  await api.send({kind:'answer',key:'by-ana',id:f.id,gate:open1.gate.id,text:'approve',by:'user:ana'},human);
  await until(f.id,'waiting',open1.seq);
  await api.send({kind:'cancel',key:'by-ben',id:f.id,by:'user:ben'},human);
  await until(f.id,'cancelled');
  const trail=[];
  for await(const e of api.watch(f.id))trail.push(e);
  a.equal(trail[0].type,'started');a.equal(trail[0].data.factory,from.dir);a.equal(trail[0].data.request,'test');
  a.deepEqual(trail.filter(e=>'by' in e.data).map(e=>[e.type,e.data.by]),[['started','factory:shop'],['gate.answered','user:ana'],['cancelled','user:ben']]);
  a.equal(log[0].data.by,null);a.ok(log.filter(e=>e.type==='gate.answered').every(e=>e.data.by===null));
  a.ok(calls.concat(spaces).every(x=>!('by' in x)));
  console.log('ok: a sender is recorded, passed to no function and gives no authority');
  const ids=[id,slow.id,m.id,r.id,b.id,l.id,f.id];
  let size=0;
  for(const x of ids)size+=(await api.read(x)).seq;
  const take=async (feed,n)=>{const got=[];while(got.length<n)got.push((await feed.next()).value);return got};
  const feed=api.watch(null),all=await take(feed,size);
  a.deepEqual([...new Set(all.map(e=>e.id))].sort(),[...ids].sort());
  a.ok(all.every((e,i)=>Number.isInteger(e.pos) && e.pos>(all[i-1]?.pos??0)));
  a.deepEqual(all.filter(e=>e.id===l.id),log);a.deepEqual(all.filter(e=>e.id===f.id),trail);
  const live=feed.next(),late=await api.send(start('maintenance','late')),first=(await live).value;
  a.equal(first.id,late.id);a.equal(first.type,'started');a.ok(first.pos>all.at(-1).pos);
  await until(late.id,'completed');
  await feed.return();
  const idle=api.watch(null,Number.MAX_SAFE_INTEGER).next();
  await api.close();api=null;a.equal((await idle).done,true);
  await boot();
  const rest=api.watch(null,all[size-3].pos);
  a.deepEqual(await take(rest,3),[...all.slice(-2),first]);
  await rest.return();
  console.log('ok: one feed of every task, live after replay and resumed after a restart');
  await mutate('wrong-version',s=>s.replace('0.2.0','0.1'),'unsupported');
  await mutate('missing-target',s=>s.replace('stage: priority','stage: absent'),'invalid');
  await mutate('bad-root',s=>s.replace('worker: lead','worker: nobody'),'invalid');
  await mutate('unknown',s=>s+'\nstrange: true\n','invalid');
  await mutate('foreign',s=>s+'\nx-other: true\n','unsupported');
  await mutate('hooks',s=>s+'\nhooks: [{format: cursor, path: /hooks, strict: false}]\n','unsupported');
  await mutate('deferred',s=>s.replace('repositories: []','repositories: [{owner: example, name: tools, deferred: true}]'),'unsupported');
  await mutate('unbound',s=>s.replace('prompt: Classify','x-ref: {check: ghost}\n      prompt: Classify'),'unbound');
  const gate=(stage,words)=>s=>s.replace(stage,`gates: {go: {prompt: Go on?, outputs: ${words}}}\n      ${stage}`);
  await mutate('prose-gate',gate('prompt: Classify','go or explain'),'unsupported');
  await mutate('tight-words',gate('prompt: Classify','go|stop'),'unsupported');
  await mutate('repeated-word',gate('prompt: Classify','go | go'),'unsupported');
  await mutate('idle-answer',gate('prompt: Return urgent','go | stop'),'unsupported');
  console.log('ok: invalid and unsupported inputs refused before dispatch');
}finally{
  clearTimeout(timeout);
  await api?.close();
  await rm(root,{recursive:true,force:true});
}
