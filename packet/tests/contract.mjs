// Node 24. Run with implementation root as argument. Uses temporary homes only.
import {strict as a} from 'node:assert';
import {mkdtemp,rm,cp,readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
const mod=await import(pathToFileURL(resolve(process.argv[2]||'.','src/host/index.mjs')));
a.deepEqual(Object.keys(mod),['open']);
const {open}=mod;
// The key of the one extension, as the fixtures write it.
const EXT='x-ofs';
const root=await mkdtemp(join(tmpdir(),'ofs-contract-'));
const fixtures=join(root,'fixtures');
let api,human;
const calls=[],checked=[],spaces=[];
let halted=null,settle;
let release;
const held=new Promise(r=>{release=r});
const parses=async ({text,dir,results})=>{a.ok(dir && results);checked.push(text);if(!text.startsWith('def '))throw new Error('expected a function');return {text:'parsed'}};
const workspace=async x=>{
  a.ok(x.effect && x.task && x.request);
  const dir=await mkdtemp(join(root,'space-'));
  spaces.push({...x,dir});
  return {dir};
};
const briefed=[];
const notes=async x=>{briefed.push(x);if(x.request==='no notes')throw new Error('no notes');return {text:'notes '+x.visit}};
const turn=async (x,signal,report)=>{
  calls.push(x);
  a.ok(x.effect && x.session && x.model==='local' && x.system && 'dir' in x && x.results && x.answers);
  if(x.request==='slow'){await held;report({note:'half'})}
  if(x.request==='halt' && !halted){
    halted=x;
    await new Promise((_,no)=>signal.addEventListener('abort',()=>{settle=()=>{report({note:'late'});no(new Error('stopped'))}}));
  }
  if(x.kind==='judge'){
    a.equal(x.worker==='lead',x.session===calls.find(y=>y.task===x.task && y.kind==='judge' && y.worker==='lead')?.session);
    if(x.prompt.startsWith('The tests failed'))return {yes:x.added.startsWith('failed')};
    if(x.prompt.startsWith('The tally is disputed'))return {yes:x.request==='disputed'};
    if(x.prompt.startsWith('The keeper answered'))return {yes:x.prompt===`The keeper answered ${x.answers.keeper.text}.`};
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
turn.version=parses.version=notes.version=workspace.version='1';
turn.folders=true;
async function boot(){
  human={};
  api=await open({home:join(root,'home'),human,turn,before:{notes},after:{parses},workspace});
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
async function mutate(name,change,code,source='maintenance'){
  const dir=join(fixtures,name);
  await cp(join(fixtures,source),dir,{recursive:true});
  const path=join(dir,'factory.yaml'),before=await readFile(path,'utf8'),n=calls.length;
  const after=change(before);a.notEqual(before,after);await writeFile(path,after);
  await bad(api.send(start(name)),code);a.equal(calls.length,n);
}
const timeout=setTimeout(()=>{console.error('Contract timed out');process.exit(1)},600000);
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
  a.equal((await until(b.id,'failed')).error.code,'worker');
  a.equal(calls.filter(x=>x.task===b.id).length,1);
  a.equal(new Set(calls.map(x=>x.effect)).size,calls.length);
  a.equal(spaces.length,2);a.notEqual(spaces[0].dir,spaces[1].dir);
  console.log('ok: independent review, rework in one session, workspace, a step that breaks and human decision');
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
  const n=await api.send(start('slow','noted')),w=await until(n.id,'waiting'),quiet=calls.length;
  const note={kind:'annotate',key:'note-1',id:n.id,type:'message',data:{text:'Shorter'},by:'user:ana'};
  await bad(api.send(note),'forbidden');
  await bad(api.send(note,{}),'forbidden');
  for(const type of [undefined,'',7])await bad(api.send({...note,type},human),'invalid');
  for(const data of ['text',7,[1],null,{text:'x'.repeat(65537)}])await bad(api.send({...note,data},human),'invalid');
  await bad(api.send({...note,id:'absent'},human),'missing');
  a.deepEqual(await api.read(n.id),w);
  const noted=await api.send(note,human);
  a.deepEqual(noted,{...w,seq:w.seq+1});
  a.deepEqual(await api.send(note,human),noted);
  await bad(api.send({...note,type:'other'},human),'conflict');
  a.equal(calls.length,quiet);
  await api.send({kind:'answer',key:'noted-editor',id:n.id,gate:w.gate.id,text:'approve'},human);
  await until(n.id,'waiting',noted.seq);
  await api.send({kind:'cancel',key:'noted-stop',id:n.id},human);
  const gone=await until(n.id,'cancelled');
  a.deepEqual(await api.send({kind:'annotate',key:'note-2',id:n.id,type:'diagnosis'},human),{...gone,seq:gone.seq+1});
  const marks=[];
  for await(const e of api.watch(n.id))marks.push(e);
  a.deepEqual(marks.slice(-2).map(e=>e.type),['cancelled','annotated']);
  const [said,why]=marks.filter(e=>e.type==='annotated').map(e=>e.data);
  a.equal(typeof said.at,'string');a.deepEqual({...said,at:undefined},{type:'message',data:{text:'Shorter'},by:'user:ana',stage:'draft',visit:1,at:undefined});
  a.equal(why.type,'diagnosis');a.deepEqual(why.data,{});a.equal(why.by,null);
  a.ok(calls.filter(x=>x.task===n.id).every(x=>!JSON.stringify(x).includes('Shorter')));
  console.log('ok: a remark is recorded, changes no state and reaches no function');
  const halt=await api.send(start('maintenance','halted','halt'));
  while(!halted)await new Promise(setImmediate);
  const pause={kind:'pause',key:'halt-1',id:halt.id,by:'user:ana'},resume={kind:'resume',key:'halt-2',id:halt.id};
  await bad(api.send(pause),'forbidden');await bad(api.send(resume,human),'conflict');
  const busy=await api.read(halt.id),stopped=await api.send(pause,human),before=calls.length;
  a.deepEqual(stopped,{...busy,seq:busy.seq+1,paused:true});
  a.deepEqual(await api.send(pause,human),stopped);
  await bad(api.send({...pause,key:'halt-3'},human),'conflict');
  await bad(api.send({...start('maintenance','halt-from'),from:halt.id}),'conflict');
  const beside=await api.send(start('maintenance','beside'));
  await until(beside.id,'completed');
  a.equal(calls.filter(x=>x.task===halt.id).length,1);a.ok(calls.length>before);
  const on=await api.send(resume,human);
  a.equal('paused' in on,false);a.equal(on.seq,stopped.seq+1);
  for(let i=0;i<20;i++)await new Promise(setImmediate);
  a.equal(calls.filter(x=>x.task===halt.id).length,1);
  settle();
  await until(halt.id,'completed');
  const twice=calls.filter(x=>x.task===halt.id);
  a.deepEqual(twice[1],twice[0]);a.equal(new Set(twice.map(x=>x.effect)).size,twice.length-1);
  await bad(api.send({...pause,key:'halt-4'},human),'conflict');
  const tale=[];
  for await(const e of api.watch(halt.id))tale.push(e);
  a.deepEqual(tale.filter(e=>['paused','resumed'].includes(e.type)).map(e=>[e.type,e.data.by]),[['paused','user:ana'],['resumed',null]]);
  const rest2=await api.send(start('repair','halt-gate','Make f return 2')),open2=await until(rest2.id,'waiting');
  const quiet2=await api.send({kind:'pause',key:'gate-1',id:rest2.id},human);
  a.deepEqual(quiet2,{...open2,seq:open2.seq+1,paused:true});
  const said2=await api.send({kind:'answer',key:'gate-2',id:rest2.id,gate:open2.gate.id,text:'keep'},human);
  a.equal(said2.status,'running');a.equal(said2.paused,true);a.equal('gate' in said2,false);
  await api.close();api=null;await boot();
  a.deepEqual(await api.read(rest2.id),said2);
  await api.send({kind:'resume',key:'gate-3',id:rest2.id},human);
  await until(rest2.id,'completed');
  console.log('ok: a paused task stands still, also over a restart, and goes on with the same call');
  const prompted=join(fixtures,'prompted');
  await cp(join(fixtures,'maintenance'),prompted,{recursive:true});
  const yaml=await readFile(join(prompted,'factory.yaml'),'utf8');
  await writeFile(join(prompted,'factory.yaml'),yaml.replace('prompt: Return urgent.','prompt: {file: stages/priority.md}'));
  await mkdir(join(prompted,'stages'));
  await writeFile(join(prompted,'stages/priority.md'),'Return urgent.\nSay why in one line.\n');
  const p=await api.send(start('prompted'));
  a.equal((await until(p.id,'completed')).output,'priority');
  a.equal(calls.find(x=>x.task===p.id && x.stage==='priority').prompt,'Return urgent.\nSay why in one line.\n');
  await mutate('absent-prompt',s=>s.replace('prompt: Return urgent.','prompt: {file: stages/none.md}'),'invalid');
  await mutate('outside-prompt',s=>s.replace('prompt: Return urgent.','prompt: {file: ../maintenance/factory.yaml}'),'invalid');
  await mkdir(join(prompted,'automations/nightly'),{recursive:true});
  await writeFile(join(prompted,'automations/nightly/automation.md'),'---\ntriggers: [{provider: schedule, event: cron_fired, schedule: {cron: "0 3 * * *"}}]\n---\nRun the nightly check.\n');
  await mkdir(join(prompted,'scorers/tone'),{recursive:true});
  await writeFile(join(prompted,'scorers/tone/scorer.md'),'not even frontmatter');
  const side=await api.send({...start('prompted','side-entry'),stage:'unused'});
  a.equal((await until(side.id,'completed')).output,'unused');
  a.deepEqual(calls.filter(x=>x.task===side.id).map(x=>[x.visit,x.stage]),[[1,'unused']]);
  console.log('ok: a prompt kept in a file is pinned, other resources are left alone, and a task enters at a named stage');
  a.ok(briefed.length===0 && calls.every(x=>!('prepared' in x)));
  const stepped=join(fixtures,'stepped');
  await cp(join(fixtures,'listing'),stepped,{recursive:true});
  const bare=await readFile(join(stepped,'factory.yaml'),'utf8');
  await writeFile(join(stepped,'factory.yaml'),bare.replace('      outputs: Entry text.',`      ${EXT}: {before: notes}\n      outputs: Entry text.`));
  const st=await api.send(start('stepped')),ask0=await until(st.id,'waiting');
  await api.send({kind:'answer',key:'stepped-back',id:st.id,gate:ask0.gate.id,text:'revise',note:'Shorter'},human);
  await until(st.id,'waiting',ask0.seq);
  a.deepEqual(briefed.map(x=>[x.task,x.stage,x.visit,x.previous]),[[st.id,'compose',1,null],[st.id,'compose',3,'approve']]);
  a.deepEqual(Object.keys(briefed[1]).sort(),['answers','dir','effect','previous','request','results','stage','task','visit']);
  a.deepEqual(briefed[1].answers,{decision:{text:'revise',note:'Shorter'}});
  a.deepEqual(calls.filter(x=>x.task===st.id).map(x=>x.prepared),['notes 1',undefined,undefined,'notes 3',undefined]);
  const steps=[];
  for await(const e of api.watch(st.id)){steps.push(e);if(e.type==='gate.opened')break}
  a.deepEqual(steps.slice(2,6).map(e=>[e.type,e.data.kind]),[['entered',undefined],['requested','before'],['returned','before'],['requested','work']]);
  a.equal(steps[3].data.before,'notes');a.equal(steps[4].data.text,'notes 1');a.equal(steps[4].data.effect,briefed[0].effect);
  await api.send({kind:'cancel',key:'stepped-stop',id:st.id},human);
  await until(st.id,'cancelled');
  const none=await api.send(start('stepped','stepped-none','no notes'));
  a.equal((await until(none.id,'failed')).error.code,'worker');
  a.equal(calls.filter(x=>x.task===none.id).length,0);
  await mutate('stepped-unbound',s=>s.replace('prompt: Classify',`${EXT}: {before: ghost}\n      prompt: Classify`),'unbound');
  await mutate('stepped-empty',s=>s.replace('prompt: Classify',`${EXT}: {}\n      prompt: Classify`),'unsupported');
  console.log('ok: a step before the worker runs on each visit, is recorded and hands its text to that turn');
  const lost=await api.read(b.id),made=spaces.length;
  a.ok(spaces.every(x=>x.from===null));
  const t=await api.send({...start('repair','retry','Make f return 2'),stage:'change',from:b.id});
  a.notEqual(t.id,b.id);
  const kept=await until(t.id,'waiting');
  a.deepEqual(await api.read(b.id),lost);
  const born=api.watch(t.id),birth=(await born.next()).value;await born.return();
  a.equal(birth.type,'started');a.match(birth.data.plan,/^[0-9a-f]{64}$/);a.equal(birth.data.from,b.id);a.equal(birth.data.stage,'change');a.equal(log[0].data.from,null);a.equal(log[0].data.stage,null);
  a.equal(spaces.length,made+1);a.equal(spaces.at(-1).task,t.id);
  a.deepEqual(spaces.at(-1).from,{task:b.id,dir:lost.dir});
  const redo=calls.filter(x=>x.task===t.id && x.kind==='work');
  a.deepEqual(redo.map(x=>[x.visit,x.stage]),[[1,'change'],[2,'inspect'],[3,'change'],[4,'inspect'],[5,'hold']]);
  a.equal(redo[0].previous,null);a.deepEqual(redo[0].answers,{});a.deepEqual(redo[0].results,{});
  a.equal(redo[0].session,calls.find(x=>x.task===b.id && x.kind==='work').session);
  for(const [more,code] of [[{from:t.id},'conflict'],[{from:'absent'},'missing'],[{from:r.id,stage:'nowhere'},'invalid'],[{from:{id:r.id}},'invalid'],[{from:''},'invalid'],[{stage:'nowhere'},'invalid'],[{stage:7},'invalid']]){
    const n=calls.length;
    await bad(api.send({...start('repair','refused '+JSON.stringify(more)),...more}),code);
    a.equal(calls.length,n);
  }
  await api.send({kind:'answer',key:'retry-keep',id:t.id,gate:kept.gate.id,text:'keep'},human);
  await until(t.id,'completed');
  const h=await api.send({...start('repair','hold-again','Make f return 2'),stage:'hold',from:r.id});
  await until(h.id,'waiting');
  const once=calls.filter(x=>x.task===h.id && x.kind==='work'),ended=calls.find(x=>x.task===r.id && x.stage==='hold' && x.kind==='work');
  a.deepEqual(once.map(x=>[x.visit,x.stage,x.worker]),[[1,'hold','lead']]);
  const consent={consent:{text:'keep',note:null}};
  a.equal(once[0].previous,'hold');a.deepEqual(once[0].answers,consent);
  a.deepEqual(once[0].results,{change:{visit:0,text:'def f(): return 2',added:'parsed',answers:{}},inspect:{visit:0,text:'accept',answers:{}},hold:{visit:0,text:'hold',answers:consent}});
  a.equal(once[0].session,ended.session);
  await api.send({kind:'cancel',key:'hold-again-stop',id:h.id},human);
  await until(h.id,'cancelled');
  console.log('ok: a new task continues an ended one from a stage and leaves it as it was');
  const al=await api.send(start('almanac')),ask1=await until(al.id,'waiting');
  a.equal(ask1.gate.name,'keeper');
  await api.send({kind:'answer',key:'al-redo',id:al.id,gate:ask1.gate.id,text:'redo'},human);
  const ask2=await until(al.id,'waiting',ask1.seq);a.notEqual(ask1.gate.id,ask2.gate.id);
  await api.send({kind:'answer',key:'al-keep',id:al.id,gate:ask2.gate.id,text:'keep'},human);
  a.equal((await until(al.id,'completed')).output,'proof');
  const parts=calls.filter(x=>x.task===al.id),made2=parts.filter(x=>x.kind==='work'),asked=parts.filter(x=>x.kind==='judge');
  a.deepEqual(made2.map(x=>[x.visit,x.stage,x.worker]),[[1,'measure','collector'],[2,'tally','clerk'],[4,'stamp','clerk'],[7,'measure','collector'],[8,'tally','clerk'],[10,'stamp','clerk'],[13,'compose','printer'],[14,'proof','clerk']]);
  a.deepEqual(asked.map(x=>[x.worker,x.stage,x.prompt.split(' ').at(-1)]),[['arbiter','start','disputed.'],['arbiter','start','plain.'],['lead','settle','redo.'],['arbiter','start','disputed.'],['arbiter','start','plain.'],['lead','settle','redo.'],['lead','settle','keep.']]);
  a.equal(new Set(parts.map(x=>x.session)).size,5);
  a.ok(parts.every(x=>x.session===parts.find(y=>y.worker===x.worker).session));
  a.equal(asked[0].previous,'tally');a.deepEqual(asked[0].answers,{});
  a.equal(made2[2].previous,'tally');
  a.deepEqual(made2[2].results,{measure:{visit:1,text:'measure',answers:{}},tally:{visit:2,text:'tally',answers:{}},gather:{visit:3,text:'tally',answers:{}}});
  const redone={keeper:{text:'redo',note:null}},kept2={keeper:{text:'keep',note:null}};
  a.equal(asked[2].previous,'stamp');a.deepEqual(asked[2].answers,redone);
  a.equal(made2[3].previous,'stamp');a.deepEqual(made2[3].answers,redone);
  a.equal(made2[6].previous,'stamp');a.deepEqual(made2[6].answers,kept2);
  a.deepEqual(made2[6].results,{measure:{visit:7,text:'measure',answers:{}},tally:{visit:8,text:'tally',answers:{}},gather:{visit:9,text:'tally',answers:{}},stamp:{visit:10,text:'stamp',answers:{}},seal:{visit:11,text:'stamp',answers:{}},settle:{visit:12,text:'stamp',answers:kept2}});
  const story=[];
  for await(const e of api.watch(al.id))story.push(e);
  a.deepEqual(story.filter(e=>e.type==='exited').map(e=>[e.data.stage,e.data.visit,e.data.scope]),[['gather',3,undefined],['seal',5,'settle'],['settle',6,undefined],['gather',9,undefined],['seal',11,'settle'],['settle',12,undefined],['issue',15,undefined]]);
  a.deepEqual(story.filter(e=>e.type==='entered').map(e=>[e.data.stage,e.data.scope]),[['measure','gather'],['tally','gather'],['stamp','seal'],['measure','gather'],['tally','gather'],['stamp','seal'],['compose','issue'],['proof','issue']]);
  a.ok(story.some(e=>e.type==='routed' && e.data.from==='start' && e.data.to==='seal' && e.data.scope==='settle'));
  a.ok(story.some(e=>e.type==='routed' && e.data.from==='seal' && e.data.to==='end' && e.data.scope==='settle'));
  a.ok(story.some(e=>e.type==='routed' && e.data.from==='settle' && e.data.to==='gather' && !('scope' in e.data)));
  a.deepEqual(story.filter(e=>e.type==='gate.opened').map(e=>[e.data.stage,e.data.visit,'scope' in e.data]),[['settle',6,false],['settle',12,false]]);
  a.ok(log.every(e=>!('scope' in e.data)));a.equal(story[0].data.until,null);
  a.equal(story[0].data.contextWindow,'worker');
  console.log('ok: four nested parts, each worker in one session for its stages and what it judges, with flat results');
  const apart=join(fixtures,'apart');
  await cp(join(fixtures,'almanac'),apart,{recursive:true});
  const joint=await readFile(join(apart,'factory.yaml'),'utf8'),own=s=>s.replace(/( +)(prompt: (?:Add up|Set the tally))/g,`$1${EXT}: {contextWindow: own}\n$1$2`);
  await writeFile(join(apart,'factory.yaml'),own(joint));
  const ap=await api.send(start('apart','apart','disputed')),ask5=await until(ap.id,'waiting');
  await api.send({kind:'answer',key:'apart-redo',id:ap.id,gate:ask5.gate.id,text:'redo'},human);
  await until(ap.id,'waiting',ask5.seq);
  const alike=calls.filter(x=>x.task===ap.id),windowOf=x=>x.kind==='work' && ['tally','compare'].includes(x.stage)?x.stage:x.worker;
  a.equal(alike.filter(x=>x.stage==='compare').length,2);
  a.ok(alike.every(x=>alike.every(y=>(x.session===y.session)===(windowOf(x)===windowOf(y)))));
  await api.send({kind:'cancel',key:'apart-stop',id:ap.id},human);
  await until(ap.id,'cancelled');
  await mutate('window-shared',s=>s.replace('prompt: Classify',`${EXT}: {contextWindow: shared}\n      prompt: Classify`),'unsupported');
  console.log('ok: a leaf keeps a context window of its own over its visits, also a leaf of the worker that leads its scope');
  const part={...start('almanac','part','disputed'),stage:'settle',until:'settle'};
  const pt=await api.send(part),ask3=await until(pt.id,'waiting');
  a.equal((await api.send(part)).id,pt.id);
  await bad(api.send({...part,until:'seal'}),'conflict');
  await api.close();api=null;
  await boot();
  a.deepEqual(await api.read(pt.id),ask3);
  await api.send({kind:'answer',key:'part-keep',id:pt.id,gate:ask3.gate.id,text:'keep'},human);
  a.equal((await until(pt.id,'completed')).output,'stamp');
  const alone=calls.filter(x=>x.task===pt.id);
  a.deepEqual(alone.map(x=>[x.kind,x.visit,x.stage,x.worker]),[['judge',0,'start','arbiter'],['work',1,'compare','arbiter'],['work',2,'stamp','clerk']]);
  a.equal(alone[0].session,alone[1].session);a.equal(alone[0].previous,null);a.equal(alone[1].previous,null);
  const short=[];
  for await(const e of api.watch(pt.id))short.push(e);
  a.equal(short[0].data.until,'settle');a.equal(short[0].data.stage,'settle');
  a.deepEqual(short.filter(e=>e.type==='exited').map(e=>[e.data.stage,e.data.visit]),[['seal',3],['settle',4]]);
  a.deepEqual(short.slice(-2).map(e=>e.type),['gate.answered','completed']);
  const lf=await api.send({...start('almanac','leaf'),until:'tally'});
  a.equal((await until(lf.id,'completed')).output,'tally');
  a.deepEqual(calls.filter(x=>x.task===lf.id).map(x=>[x.kind,x.visit,x.stage]),[['work',1,'measure'],['work',2,'tally']]);
  const ins=await api.send({...start('almanac','inside'),stage:'stamp'}),ask4=await until(ins.id,'waiting');
  a.equal(ask4.gate.name,'keeper');
  a.deepEqual(calls.filter(x=>x.task===ins.id).map(x=>[x.kind,x.visit,x.stage]),[['work',1,'stamp']]);
  await api.send({kind:'cancel',key:'inside-stop',id:ins.id},human);
  await until(ins.id,'cancelled');
  for(const more of [{until:'nowhere'},{until:7},{until:''},{until:null}]){
    const n=calls.length;
    await bad(api.send({...start('almanac','refused '+JSON.stringify(more)),...more}),'invalid');
    a.equal(calls.length,n);
  }
  console.log('ok: one part runs alone with until, across a restart, and a task enters inside a part');
  const scoped=(name,change,code)=>mutate(name,change,code,'almanac');
  await scoped('scope-foreman',s=>s.replace('worker: clerk\n          prompt: Read','worker: lead\n          prompt: Read'),'invalid');
  await scoped('scope-self',s=>s.replace('worker: clerk\n          start','worker: arbiter\n          start'),'invalid');
  await scoped('scope-start-end',s=>s.replace('start: {to: stamp}','start: {to: end}'),'invalid');
  await scoped('scope-cousin',s=>s.replace('to: tally','to: stamp'),'invalid');
  await scoped('scope-twin',s=>s.replaceAll('stamp','measure'),'invalid');
  await scoped('scope-no-end',s=>s.replace('to: proof','to: compose'),'invalid');
  await scoped('scope-inputs',s=>s.replace('      start: {to: compose}','      inputs: The figure.\n      start: {to: compose}'),'unsupported');
  await scoped('scope-outputs',s=>s.replace('      start: {to: compose}','      outputs: The page.\n      start: {to: compose}'),'unsupported');
  await scoped('scope-after',s=>s.replace('      start: {to: compose}',`      ${EXT}: {after: parses}\n      start: {to: compose}`),'unsupported');
  console.log('ok: scopes that break the rules of the specification or of the profile refused before dispatch');
  await mutate('wrong-version',s=>s.replace('0.2.0','0.1'),'unsupported');
  await mutate('missing-target',s=>s.replace('stage: priority','stage: absent'),'invalid');
  await mutate('bad-root',s=>s.replace('worker: lead','worker: nobody'),'invalid');
  await mutate('unknown',s=>s+'\nstrange: true\n','invalid');
  await mutate('foreign',s=>s+'\nx-other: true\n','unsupported');
  await mutate('hooks',s=>s+'\nhooks: [{format: cursor, path: /hooks, strict: false}]\n','unsupported');
  await mutate('deferred',s=>s.replace('repositories: []','repositories: [{owner: example, name: tools, deferred: true}]'),'unsupported');
  await mutate('former-key',s=>s.replace('prompt: Classify','x-ref: {after: parses}\n      prompt: Classify'),'unsupported');
  await mutate('unbound',s=>s.replace('prompt: Classify',`${EXT}: {after: ghost}\n      prompt: Classify`),'unbound');
  const gate=(stage,words)=>s=>s.replace(stage,`gates: {go: {prompt: Go on?, outputs: ${words}}}\n      ${stage}`);
  await mutate('prose-gate',gate('prompt: Classify','go or explain'),'unsupported');
  await mutate('tight-words',gate('prompt: Classify','go|stop'),'unsupported');
  await mutate('repeated-word',gate('prompt: Classify','go | go'),'unsupported');
  await mutate('idle-answer',gate('prompt: Return urgent','go | stop'),'unsupported');
  console.log('ok: invalid and unsupported inputs refused before dispatch');
  // Without repositories, a function that does not say .bare is never called: every task above ran like this.
  a.ok(spaces.length>0 && spaces.every(x=>x.repositories.length>0));
  const plain=await api.send(start('listing','plain')),ask7=await until(plain.id,'waiting');
  const of7=()=>calls.filter(x=>x.task===plain.id);
  a.deepEqual(of7().map(x=>[x.kind,x.stage]),[['work','compose'],['work','approve']]);
  a.ok(of7().every(x=>x.dir===null && !('folder' in x)));
  await api.close();api=null;
  workspace.bare=true;
  await boot();
  const before8=spaces.length;
  await api.send({kind:'answer',key:'plain-1',id:plain.id,gate:ask7.gate.id,text:'publish'},human);
  a.ok(!('dir' in await until(plain.id,'completed')));
  a.deepEqual(of7().slice(2).map(x=>x.kind),['judge','judge','work']);
  a.ok(of7().every(x=>x.dir===null));
  a.equal(spaces.length,before8,'a task that started without a directory stays without');
  const next8=await api.send({...start('listing','plain-next'),from:plain.id});
  a.ok((await until(next8.id,'waiting')).dir);
  a.deepEqual(spaces.at(-1).from,{task:plain.id,dir:null});
  a.deepEqual(spaces.at(-1).repositories,[]);
  a.equal(spaces.length,before8+1);
  await bad(api.send({...start('listing','plain-wish'),workspace:{}}),'invalid');
  await api.send({kind:'cancel',key:'plain-next-stop',id:next8.id},human);
  await until(next8.id,'cancelled');
  console.log('ok: a task without repositories has a directory when the workspace function says it makes one, and only then');

  const placed=join(fixtures,'placed');
  await cp(join(fixtures,'listing'),placed,{recursive:true});
  const shared9=await readFile(join(placed,'factory.yaml'),'utf8');
  // The leaf is of the worker that leads the scope, so its judge calls are beside its own.
  await writeFile(join(placed,'factory.yaml'),shared9
    .replace('      prompt: Summarize',`      ${EXT}: {folder: own, before: notes, after: tidy}\n      prompt: Summarize`));
  const tidied=[],tidy=async x=>{tidied.push(x);return {text:'tidy'}};
  tidy.version='1';
  await api.close();
  human={};
  api=await open({home:join(root,'home'),human,turn,before:{notes},after:{parses,tidy},workspace});
  const own9=await api.send(start('placed')),ask9=await until(own9.id,'waiting');
  await api.send({kind:'answer',key:'placed-back',id:own9.id,gate:ask9.gate.id,text:'revise'},human);
  const again9=await until(own9.id,'waiting',ask9.seq+1);
  await api.send({kind:'answer',key:'placed-on',id:own9.id,gate:again9.gate.id,text:'publish'},human);
  const {dir:dir9}=await until(own9.id,'completed');
  const of9=calls.filter(x=>x.task===own9.id),there=x=>x.kind==='work' && x.stage==='approve';
  a.deepEqual([of9.filter(there).length,of9.filter(x=>x.kind==='judge').length,of9.length],[2,3,8]);
  a.ok(of9.every(x=>there(x)?x.folder==='own':!('folder' in x)),'the turns of that leaf alone, no judge call');
  a.ok(of9.filter(there).every(x=>x.session===`${own9.id}/approve`));
  a.ok(of9.filter(x=>x.kind==='judge').every(x=>x.session===`${own9.id}/worker/lead`));
  a.ok(of9.every(x=>x.dir===dir9),'dir is the task\'s in every call');
  const steps9=briefed.filter(x=>x.task===own9.id);
  a.deepEqual([steps9.length,tidied.length],[2,2]);
  a.ok([...steps9,...tidied].every(x=>x.folder==='own' && x.dir===dir9));
  a.ok(!('folder' in spaces.at(-1)));
  const say=(name,words,code='unsupported')=>mutate(name,s=>s.replace('prompt: Classify',`${EXT}: {${words}}\n      prompt: Classify`),code);
  await say('folder-shared','folder: shared');
  await say('folder-true','folder: true');
  await say('folder-null','folder: null');
  await scoped('scope-folder',s=>s.replace('      start: {to: compose}',`      ${EXT}: {folder: own}\n      start: {to: compose}`),'unsupported');
  console.log('ok: a leaf with a folder of its own: its turn and both steps are told, and it has a session of its own');

  await api.close();api=null;
  delete turn.folders;
  await boot();
  await say('folder-unheeded','folder: own');
  await a.rejects(api.send(start('folder-unheeded')),e=>e.path==='turn.folders');
  await say('folder-unheeded-both','folder: own, contextWindow: own');
  console.log('ok: a folder of its own is refused when the turn function does not say that it heeds it');

  // A home of format 5 is raised when it is opened, and its tasks go on.
  const old10=await api.send(start('listing','before-the-step')),ask10=await until(old10.id,'waiting');
  await api.close();api=null;
  const file10=join(root,'home','journal.db');
  const stamp=n=>{const db=new DatabaseSync(file10);try{if(n)db.exec(`PRAGMA user_version = ${n}`);return db.prepare('PRAGMA user_version').get().user_version}finally{db.close()}};
  a.equal(stamp(),7);
  for(const other of [4,8]){
    stamp(other);
    const was=await readFile(file10);
    await bad(boot(),'unsupported');
    a.ok(was.equals(await readFile(file10)),'a home of another format is refused and left as it was');
  }
  stamp(5);
  // Nor is one of format 5 in which a plan has a check, which this host does not run.
  const sound10=await readFile(file10),db10=new DatabaseSync(file10);
  const plan10=db10.prepare("SELECT hash, json_set(text,'$.plan.stages.compose.check','parses') AS text FROM compilations WHERE hash = (SELECT plan FROM tasks WHERE id = ?)").get(old10.id);
  const hash10=createHash('sha256').update(plan10.text).digest('hex');
  db10.prepare('UPDATE compilations SET text = ?, hash = ? WHERE hash = ?').run(plan10.text,hash10,plan10.hash);
  db10.prepare('UPDATE tasks SET plan = ? WHERE plan = ?').run(hash10,plan10.hash);
  db10.prepare("UPDATE events SET data = json_set(data,'$.plan',?) WHERE type = 'started' AND json_extract(data,'$.plan') = ?").run(hash10,plan10.hash);
  db10.close();
  const checked10=await readFile(file10);
  await a.rejects(boot(),e=>e.code==='unsupported' && e.message.includes('check'));
  a.ok(checked10.equals(await readFile(file10)),'a home with a check is refused and left as it was');
  await writeFile(file10,sound10);
  await boot();
  a.deepEqual(await api.read(old10.id),ask10);
  await api.send({kind:'answer',key:'before-the-step-on',id:old10.id,gate:ask10.gate.id,text:'publish'},human);
  await until(old10.id,'completed');
  await api.close();api=null;
  a.equal(stamp(),7);
  stamp(6);
  await boot();
  a.equal((await api.read(old10.id)).status,'completed');
  await api.close();api=null;
  a.equal(stamp(),7);
  console.log('ok: a home of format 5 or 6 is raised to 7 when it is opened, and every other format is refused');
  // The step after the worker: its text stands beside the answer, and an edge of the stage leads back to it.
  await boot();
  const tried=join(fixtures,'tried');
  await cp(join(fixtures,'listing'),tried,{recursive:true});
  await writeFile(join(tried,'factory.yaml'),(await readFile(join(tried,'factory.yaml'),'utf8'))
    .replace('      to: approve',`      ${EXT}: {before: notes, after: tests}\n      to:\n        - {stage: compose, when: The tests failed.}\n        - {stage: approve, when: The tests passed.}`));
  await api.close();
  const ran=[],tests=async x=>{ran.push(x);return x.request==='yes or no'?{ok:true}:{text:`${x.visit===1?'failed':'passed'} ${x.visit}`}};
  tests.version='1';
  human={};
  api=await open({home:join(root,'home'),human,turn,before:{notes},after:{tests},workspace});
  const own11=await api.send(start('tried')),ask11=await until(own11.id,'waiting'),{dir:dir11}=ask11;
  a.equal(ran.length,2);
  const common11={task:own11.id,request:'test',dir:dir11,stage:'compose'},[{effect:effect1,...first11},{effect:effect2,...second11}]=ran;
  a.deepEqual(first11,{...common11,visit:1,results:{},previous:null,answers:{},text:'entry 1'});
  const entry1={visit:1,text:'entry 1',added:'failed 1',answers:{}};
  a.deepEqual(second11,{...common11,visit:2,results:{compose:entry1},previous:'entry 1',added:'failed 1',answers:{},text:'entry 2'});
  a.notEqual(effect1,effect2);
  const of11=calls.filter(x=>x.task===own11.id);
  a.deepEqual(of11.map(x=>[x.kind,x.stage,x.previous,x.added??null]),[
    ['work','compose',null,null],['judge','compose','entry 1','failed 1'],
    ['work','compose','entry 1','failed 1'],['judge','compose','entry 2','passed 2'],['judge','compose','entry 2','passed 2'],
    ['work','approve','entry 2','passed 2']]);
  a.equal(of11[0].session,of11[2].session);
  a.ok(!('added' in of11[0]));
  a.deepEqual([briefed.at(-1).added,briefed.at(-1).previous],['failed 1','entry 1'],'the step before the worker has it too');
  a.deepEqual(of11.at(-1).results.compose,{visit:2,text:'entry 2',added:'passed 2',answers:{}});
  const seen11=[];
  for await(const e of api.watch(own11.id)){if(e.data.kind==='after')seen11.push([e.type,e.data]);if(e.type==='gate.opened')break}
  const at11=(d,visit)=>({...d,kind:'after',stage:'compose',visit});
  a.deepEqual(seen11.map(([type,{at,binding,elapsed,...data}])=>[type,data]),[
    ['requested',{...at11({effect:effect1},1),after:'tests'}],['returned',at11({effect:effect1,text:'failed 1'},1)],
    ['requested',{...at11({effect:effect2},2),after:'tests'}],['returned',at11({effect:effect2,text:'passed 2'},2)]]);
  await api.send({kind:'cancel',key:'tried-stop',id:own11.id},human);
  const only11=await api.send({...start('tried','tried-until'),until:'compose'}),done11=await until(only11.id,'completed');
  a.deepEqual([done11.output,done11.added],['entry 1','failed 1'],'the output is the answer of the worker, and until asks no edge');
  let last11;
  for await(const e of api.watch(only11.id))last11=e;
  a.deepEqual([last11.data.output,last11.data.added],['entry 1','failed 1']);
  const wrong11=await api.send(start('tried','tried-answer','yes or no'));
  a.equal((await until(wrong11.id,'failed')).error.code,'worker');
  await mutate('former-check',s=>s.replace('prompt: Classify',`${EXT}: {check: parses}\n      prompt: Classify`),'unsupported');
  await a.rejects(api.send(start('former-check')),e=>e.message.includes('after'));
  a.ok(calls.filter(x=>[id,m.id,plain.id].includes(x.task)).every(x=>!('added' in x)),'no call of a factory without such a step has the field');
  console.log('ok: the step after the worker adds its text beside the answer, and an edge leads back to the same stage');

  // An edge that names a line: the engine compares it with the first line of what the stage left.
  await api.close();
  const told=[],report=async()=>({text:told.shift()});
  report.version='1';
  human={};
  api=await open({home:join(root,'home'),human,turn,after:{report},workspace});
  const line=(name,after,...edges)=>{
    const entries=edges.map(([stage,when,words])=>`        - {stage: ${stage}, when: ${when}${words===undefined?'':`, ${EXT}: {says: ${words}}`}}`);
    return readFile(join(fixtures,'listing','factory.yaml'),'utf8').then(async yaml=>{
      await cp(join(fixtures,'listing'),join(fixtures,name),{recursive:true});
      await writeFile(join(fixtures,name,'factory.yaml'),yaml.replace('      to: approve',`${after?`      ${EXT}: {after: report}\n`:''}      to:\n${entries.join('\n')}`));
    });
  };
  const judged=t=>calls.filter(x=>x.task===t.id && x.kind==='judge').length;
  await line('read',true,['compose','The tests failed.','failed'],['compose','The tally is disputed.'],['approve','The tests passed.','passed']);
  told.push('failed\r\n3 of 4','passed \t\nall of them');
  const read12=await api.send(start('read'));
  await until(read12.id,'waiting');
  a.equal(judged(read12),1,'only the entry without a line, and only where one before it did not hold');
  const ways12=[];
  for await(const e of api.watch(read12.id)){if(e.type==='routed'){const {from,to,edge,says}=e.data;ways12.push([from,to,edge,says??null])}if(e.type==='gate.opened')break}
  a.deepEqual(ways12,[['start','compose',0,null],['compose','compose',0,'failed'],['compose','approve',2,'passed']]);
  // Without a step after the worker it is the first line of the answer itself.
  await line('read-own',false,['compose','It is another.','other'],['approve','It is the first.','entry 1']);
  const own12=await api.send(start('read-own'));
  await until(own12.id,'waiting');
  a.equal(judged(own12),0);
  // With one its line alone counts, whole and as written. No judge is asked, and the message shows the line.
  await line('read-none',true,['approve','It is the first.','entry 1'],['approve','It is ready.','ready']);
  for(const words of ['Ready','ready now',' ready','','other\nready']){
    told.push(words);
    const none12=await api.send(start('read-none',`none ${words}`)),{error}=await until(none12.id,'failed');
    a.equal(error.code,'worker');a.ok(error.message.includes(JSON.stringify(words.split('\n')[0])),error.message);
    a.equal(judged(none12),0);
  }
  const wrong12=(name,words)=>mutate(`says-${name}`,s=>s.replace('when: The owner answered revise.}',`when: The owner answered revise., ${EXT}: ${words}}`),'unsupported','listing');
  for(const [name,words] of [['empty','{says: ""}'],['space','{says: "ready "}'],['lines','{says: "a\\nb"}'],['number','{says: 7}'],['true','{says: true}'],['null','{says: null}'],['bare','ready'],['nothing','{}'],['more','{says: ready, after: report}'],['answered','{answered: {decision: revise}}']])await wrong12(name,words);
  const begin12=s=>s.replace('start: {to: compose}',`start: {to: [{stage: compose, when: Go on., ${EXT}: {says: go}}]}`);
  await mutate('says-start',begin12,'unsupported','listing');
  await a.rejects(api.send(start('says-start')),e=>e.message.includes('start'));
  await scoped('says-scope-start',begin12,'unsupported');
  await mutate('says-gate',s=>s.replace('decision: {',`decision: {when: It is ready., ${EXT}: {says: ready}, `),'unsupported','listing');
  console.log('ok: an edge that names a line is compared with the first line of the result, and no worker is asked');

  // A stage that waits: its function says so, and its text or a person's word in its place decides the way.
  await api.close();
  const waited=[],open13=[],stopped13=[];
  const merged=(x,signal,report)=>new Promise((yes,no)=>{
    waited.push(x);
    if(x.request==='at once')return yes({text:'merged\nat once'});
    signal.addEventListener('abort',()=>{stopped13.push(x.effect);report({waiting:null});no(new Error('stopped'))});
    open13.push({yes,report});
    report({waiting:{for:'merged',says:'It is open.'}});
  });
  merged.version='1';
  human={};
  const bound13={home:join(root,'home'),turn,wait:{merged},workspace};
  api=await open({...bound13,human});
  const waiting=async(name,x,...edges)=>{
    const yaml=await readFile(join(fixtures,'listing','factory.yaml'),'utf8');
    await cp(join(fixtures,'listing'),join(fixtures,name),{recursive:true});
    const entries=edges.map(([stage,when,words])=>`        - {stage: ${stage}, when: ${when}${words===undefined?'':`, ${EXT}: {says: ${words}}`}}`);
    await writeFile(join(fixtures,name,'factory.yaml'),yaml.replace('  start: {to: compose}','  start: {to: merge}').replace('  stages:\n',`  stages:\n    merge:\n      worker: lead\n      prompt: Wait until it is merged.\n      ${EXT}: ${x}\n      to:${edges.length?`\n${entries.join('\n')}`:' compose'}\n`));
  };
  const said13=async(id,type)=>{const got=[];for await(const e of api.watch(id)){got.push(e);if(e.type===type)return {got,data:e.data}}};
  const lines13=[['compose','It was merged.','merged'],['approve','It was closed.','closed']];
  await waiting('awaits','{wait: merged, who: reviewer}',...lines13);
  const own13=await api.send(start('awaits')),{data:began13,got:first13}=await said13(own13.id,'wait.began');
  const {effect:effect13,since:since13,...input13}=waited[0];
  a.deepEqual(input13,{task:own13.id,stage:'merge',visit:1,request:'test',dir:input13.dir,results:{},previous:null,answers:{}});
  a.equal(since13,first13.find(e=>e.type==='requested' && e.data.kind==='wait').data.at);
  const {at:at13,...rest13}=began13;
  a.deepEqual(rest13,{effect:effect13,kind:'wait',stage:'merge',visit:1,for:'merged',who:'reviewer',says:'It is open.',gate:effect13});
  const ways13=[{answer:'merged',to:'compose',when:'It was merged.'},{answer:'closed',to:'approve',when:'It was closed.'}];
  const shown13=await api.read(own13.id);
  a.equal(shown13.status,'waiting');a.ok(!('gate' in shown13));
  a.deepEqual(shown13.waits,{for:'merged',who:'reviewer',says:'It is open.',since:at13,gate:effect13,ways:ways13});
  open13[0].report({waiting:{for:'merged',says:'Two checks run.'}});
  a.deepEqual((await api.read(own13.id)).waits,{...shown13.waits,says:'Two checks run.'});
  a.equal((await api.read(own13.id)).seq,shown13.seq,'the same wait says something else and nothing is written');
  for(const wrong of ['a place',true,7,[],{},{for:''},{for:'x',who:''},{for:'x',says:7}])a.throws(()=>open13[0].report({waiting:wrong}),e=>e.code==='invalid');
  const say13={kind:'answer',key:'awaits-closed',id:own13.id,gate:effect13,text:'closed',note:'By hand',by:'user:ana'};
  await bad(api.send({...say13,text:'compose'},human),'answer');
  await bad(api.send({...say13,gate:'other'},human),'conflict');
  await bad(api.send(say13),'forbidden');
  const judges13=calls.length;
  await api.send(say13,human);
  a.deepEqual(stopped13,[effect13]);
  const ask13=await until(own13.id,'waiting');
  const opened13=async()=>{for await(const e of api.watch(own13.id))if(e.type==='gate.opened')return e.data.at};
  a.equal(ask13.gate.name,'decision');
  a.deepEqual(ask13.waits,{for:'decision',who:'person',says:ask13.gate.prompt,since:await opened13()});
  const next13=calls.slice(judges13).filter(x=>x.task===own13.id);
  a.deepEqual(next13.map(x=>[x.kind,x.stage,x.previous]),[['work','approve','closed\nBy hand']],'a person chose the way, and nobody judges it');
  a.deepEqual(next13[0].answers,{'Wait until it is merged.':{text:'closed',note:'By hand'}});
  a.deepEqual(next13[0].results.merge,{visit:1,text:'closed\nBy hand',answers:next13[0].answers});
  const {data:{at:_13,...answered13}}=await said13(own13.id,'wait.answered');
  a.deepEqual(answered13,{gate:effect13,text:'closed',note:'By hand',by:'user:ana',stage:'merge',visit:1});
  const {got:all13}=await said13(own13.id,'gate.opened');
  a.deepEqual(all13.filter(e=>e.type.startsWith('wait.')).map(e=>e.type),['wait.began','wait.answered']);
  a.deepEqual(all13.filter(e=>e.type==='entered')[0].data.wait,'merged');
  a.deepEqual(all13.filter(e=>e.type==='routed').map(e=>[e.data.from,e.data.to,e.data.says??null]),[['start','merge',null],['merge','approve','closed']]);
  // What the function returns goes on as the answer of a worker does, and a wait of one way takes the name of its stage.
  const quick13=await api.send(start('awaits','awaits-quick','at once'));
  await until(quick13.id,'waiting');
  a.equal(calls.find(x=>x.task===quick13.id && x.kind==='work').previous,'merged\nat once');
  await waiting('awaits-one','{wait: merged}');
  const one13=await api.send(start('awaits-one'));
  await said13(one13.id,'wait.began');
  const only13=(await api.read(one13.id)).waits;
  a.deepEqual([only13.who,only13.ways],[null,[{answer:'compose',to:'compose',when:null}]]);
  // The call is made again after a restart, with the same time of its beginning.
  await api.close();api=null;
  human={};
  api=await open({...bound13,human});
  const {waits:kept13}=await api.read(one13.id);
  a.deepEqual([kept13.since,kept13.ways,kept13.gate],[only13.since,only13.ways,only13.gate]);
  await api.send({kind:'answer',key:'awaits-one-on',id:one13.id,gate:kept13.gate,text:'compose'},human);
  await until(one13.id,'waiting');
  const after13=calls.find(x=>x.task===one13.id && x.kind==='work');
  a.deepEqual([after13.previous,after13.answers],['',{'Wait until it is merged.':{text:'compose',note:null}}]);
  for(const [name,words] of [['before','{wait: merged, before: merged}'],['left','{wait: merged, unattended: true}'],['folder','{wait: merged, folder: own}'],['alone','{who: reviewer}'],['blank','{wait: merged, who: " "}'],['word','{unattended: yes please}'],['null','{unattended: null}']]){
    await waiting(`awaits-${name}`,words);
    await bad(api.send(start(`awaits-${name}`)),'unsupported');
  }
  await waiting('awaits-ghost','{wait: ghost}');
  await bad(api.send(start('awaits-ghost')),'unbound');
  await waiting('awaits-outputs','{wait: merged}\n      outputs: a word');
  await bad(api.send(start('awaits-outputs')),'unsupported');
  console.log('ok: a stage waits as a state of its own, and a person can say one of its ways in its place');

  // A turn that ends with a question waits for a person, and the answer goes to the same turn's session.
  await api.close();
  const asking=[],judging=[],usage14={input:3,output:2},question14={question:'May I?',comment:'It is off limits.',choices:['Yes, once','No'],more:{z:1,a:[2]}};
  const asks14=async x=>{
    if(x.kind==='judge'){judging.push(x);return {yes:!/revise|disputed/.test(x.prompt)}}
    asking.push(x);
    if(x.request==='empty')return {question:{question:''},text:'never read'};
    if(x.stage==='compose' && (x.asked??[]).length<2)return {question:x.asked?{question:'Really?'}:question14,usage:usage14,text:'no'};
    return {text:x.stage};
  };
  asks14.version='1';
  human={};
  const bound14={home:join(root,'home'),turn:asks14,before:{notes},workspace};
  api=await open({...bound14,human});
  const yaml14=await readFile(join(fixtures,'listing','factory.yaml'),'utf8');
  const alone14=`${EXT}: {unattended: true}`;
  for(const [name,x,root=''] of [['curious',`      ${EXT}: {before: notes}\n`],['quiet',`      ${alone14}\n`],['night','',`  ${alone14}\n`],['night-but',`      ${EXT}: {unattended: false}\n`,`  ${alone14}\n`]]){
    await cp(join(fixtures,'listing'),join(fixtures,name),{recursive:true});
    await writeFile(join(fixtures,name,'factory.yaml'),yaml14.replace('      to: approve',`${x}      to: approve`).replace('  start: {to: compose}',`${root}  start: {to: compose}`));
  }
  const own14=await api.send(start('curious')),{got:got14,data:{at:when14,...began14}}=await said13(own14.id,'wait.began');
  const [turn14]=asking,noted14=briefed.length;
  a.ok(!('asked' in turn14) && !('unattended' in turn14));
  a.deepEqual(began14,{effect:turn14.effect,kind:'work',stage:'compose',visit:1,for:'question',who:'person',says:'May I?',gate:turn14.effect});
  a.equal(JSON.stringify(got14.at(-2).data.question),JSON.stringify(question14),'whole, and in the order it came');
  a.deepEqual(got14.at(-2).data.usage,usage14);
  a.deepEqual((await api.read(own14.id)).waits,{for:'question',who:'person',says:'May I?',since:when14,gate:turn14.effect,question:question14});
  await api.close();api=null;
  human={};
  api=await open({...bound14,human});
  const say14={kind:'answer',id:own14.id};
  await bad(api.send({...say14,key:'c-0',gate:turn14.effect,text:' \n'},human),'answer');
  await bad(api.send({...say14,key:'c-0',gate:'other',text:'No'},human),'conflict');
  await api.send({...say14,key:'c-1',gate:turn14.effect,text:'Ask the owner first',note:'He is in',by:'delegate:bo'},human);
  for await(const e of api.watch(own14.id))if(e.type==='wait.began' && e.data.says==='Really?')break;
  a.equal(asking.length,2,'the open question was asked once, also over a restart');
  const one14={question:'May I?',text:'Ask the owner first',note:'He is in'},{effect:e1,...was14}=turn14,{effect:e2,asked:got2,...is14}=asking[1];
  a.notEqual(e1,e2);a.deepEqual(got2,[one14]);a.deepEqual(is14,was14);
  await api.send({...say14,key:'c-2',gate:e2,text:'Yes'},human);
  await until(own14.id,'waiting');
  const answers14={'May I?':{text:'Ask the owner first',note:'He is in'},'Really?':{text:'Yes',note:null}};
  a.deepEqual(asking[2].asked,[one14,{question:'Really?',text:'Yes',note:null}]);
  a.deepEqual([asking[3].stage,asking[3].previous,asking[3].answers],['approve','compose',answers14]);
  a.ok(!('asked' in asking[3]));
  a.equal(briefed.length,noted14,'the step before the worker ran once');
  a.equal((await said13(own14.id,'gate.opened')).data.visit,2,'a question counts no visit');
  const none14=await api.send(start('curious','curious-empty','empty'));
  a.equal((await until(none14.id,'failed')).error.code,'worker');
  // Where nobody is there a turn is told so and may not ask: on a stage, on the root, at the start, the start above all.
  for(const [name,given,first,rest] of [['quiet',{},true,false],['night',{},true,true],['night-but',{},false,true],['curious',{unattended:true},true,true],['night-but',{unattended:true},true,true]]){
    const n14=asking.length,m14=judging.length;
    const t14=await api.send({...start(name,`left-${name}-${given.unattended}`),...given});
    if(first)await until(t14.id,'waiting');
    else{
      a.equal((await said13(t14.id,'wait.began')).data.for,'question');
      await api.send({kind:'cancel',key:`stop-${t14.id}`,id:t14.id},human);
    }
    const of14=asking.slice(n14);
    a.equal(of14[0].unattended,first||undefined);a.equal('unattended' in of14[0],first);
    if(!first)continue;
    a.deepEqual([of14[1].stage,of14[1].previous,of14[1].unattended],['approve','no',rest||undefined],'its text counts alone, and the gate opened');
    const {gate:{id:gate14}}=await api.read(t14.id);
    await api.send({kind:'answer',key:`on-${t14.id}`,id:t14.id,gate:gate14,text:'publish'},human);
    await until(t14.id,'completed');
    a.ok(judging.length>m14 && judging.every(x=>!('unattended' in x)),'a judge never asks, and is told nothing of it');
    a.equal((await said13(t14.id,'started')).data.unattended,given.unattended??null);
  }
  // The start forces it for the whole task; in the file the nearest word counts: the leaf, the scopes around it, the root.
  const almanac14=await readFile(join(fixtures,'almanac','factory.yaml'),'utf8');
  const word14=(v,pad)=>v===null?'':`${pad}${EXT}: {unattended: ${v}}\n`;
  for(const [n,[root14,settle,seal,stamp,forced,leaf]] of [
    [null,null,null,null,false,false],[null,null,null,null,true,true],[false,null,null,null,true,true],
    [null,false,null,null,true,true],[null,null,false,null,true,true],[null,null,null,false,true,true],
    [true,null,null,null,false,true],[true,false,null,null,false,false],[true,null,false,null,false,false],
    [true,null,null,false,false,false],[null,true,false,null,false,false],[null,false,true,null,false,true],
    [null,true,null,false,false,false],[null,null,false,true,false,true],[false,true,null,null,false,true],
  ].entries()){
    const name=`order-${n}`,put=(s,at,v,pad)=>{a.equal(s.split(at).length,2);return s.replace(at,at+word14(v,pad))};
    await cp(join(fixtures,'almanac'),join(fixtures,name),{recursive:true});
    let s=put(almanac14,'\n  worker: lead\n',root14,'  ');
    s=put(s,'    settle:\n      worker: arbiter\n',settle,'      ');
    s=put(s,'        seal:\n          worker: clerk\n',seal,'          ');
    s=put(s,'              prompt: Write the figure out in words.\n',stamp,'              ');
    await writeFile(join(fixtures,name,'factory.yaml'),s);
    const n14=asking.length;
    const {id}=await api.send({...start(name,name,'order'),stage:'settle',until:'settle',...(forced?{unattended:true}:{})});
    await until(id,'waiting');
    a.deepEqual(asking.slice(n14).map(x=>[x.stage,x.unattended]),[['stamp',leaf||undefined]],name);
  }
  for(const wrong of ['"true"','null','1'])for(const at of ['\n  worker: lead\n','\n      worker: arbiter\n      start:\n']){
    const pad=at.match(/ +/)[0],file=join(fixtures,'order-0','factory.yaml');
    await writeFile(file,almanac14.replace(at,`\n${pad}${EXT}: {unattended: ${wrong}}${at}`));
    await bad(api.send(start('order-0',`wrong-${wrong}-${at.length}`)),'unsupported');
  }
  for(const wrong of [false,null,'true',1])await bad(api.send({...start('quiet',`left-${wrong}`),unattended:wrong}),'invalid');
  console.log('ok: a turn ends with a question, a person answers it, and the same turn goes on');
}finally{
  clearTimeout(timeout);
  await api?.close();
  await rm(root,{recursive:true,force:true});
}
