const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{webcrypto}=require('crypto');
class FakeDb {
 constructor(){this.data=new Map();this.failStage=false;this.failHead=false;this.tail=Promise.resolve();this.afterStage=null;}
 ref(path){const db=this;return {path,doc:k=>{if(path.split('/').length%2===0)throw Error('DocumentReference has no doc method');return db.ref(path+'/'+k)},collection:k=>db.ref(path+'/'+k),async get(){if(db.offline)throw Error('network');const value=db.data.get(path);return {id:path.split('/').at(-1),exists:value!==undefined,data:()=>structuredClone(value)};}};}
 collection(path){const db=this;const ref=db.ref(path);ref.doc=id=>db.ref(path+'/'+id);return ref;}
 batch(){const ops=[];return{set:(r,d)=>ops.push([r.path,d]),commit:async()=>{if(this.failStage)throw Error('stage failed');for(const[p,d]of ops)this.data.set(p,structuredClone(d));if(this.afterStage){const f=this.afterStage;this.afterStage=null;f();}}};}
 async runTransaction(fn){const previous=this.tail;let unlock;this.tail=new Promise(r=>unlock=r);await previous;try{if(this.failHead)throw Error('transaction failed');const ops=[];const result=await fn({get:r=>r.get(),set:(r,d)=>ops.push([r.path,d])});for(const[p,d]of ops)this.data.set(p,structuredClone(d));return result;}finally{unlock();}}
}
// 名冊與 marker 會直接對文件 set / delete（不經 batch 或 transaction）。
const baseRef=FakeDb.prototype.ref;
FakeDb.prototype.ref=function(path){const r=baseRef.call(this,path),db=this;r.set=async(d,o)=>{db.data.set(path,o&&o.merge?{...(db.data.get(path)||{}),...structuredClone(d)}:structuredClone(d));};r.delete=async()=>{db.data.delete(path);};return r;};
// Collection snapshots for the production legacy adapter.
const originalRef=FakeDb.prototype.ref;
FakeDb.prototype.ref=function(path){const r=originalRef.call(this,path),db=this;if(path.split('/').length%2===1)r.get=async()=>{if(db.offline)throw Error('network');const docs=[...db.data].filter(([p])=>p.startsWith(path+'/')&&p.split('/').length===path.split('/').length+1).map(([p,d])=>({id:p.split('/').at(-1),data:()=>structuredClone(d)}));return{docs,empty:!docs.length,size:docs.length,forEach:f=>docs.forEach(f)};};return r;};
function setup(db=new FakeDb(),classId='A',uid='teacher'){
 class Storage {constructor(){this.data=new Map();this.failKey=null;}getItem(k){return this.data.get(k)??null;}setItem(k,v){if(this.failKey===k){this.failKey=null;throw Error('quota');}this.data.set(k,String(v));}removeItem(k){this.data.delete(k);}key(i){return [...this.data.keys()][i]??null;}get length(){return this.data.size;}}
 const storage=new Storage();storage.setItem('currentClassId',classId);const notices=[],petErrors=[],syncConflicts=[];
 const c={Storage,localStorage:storage,sessionStorage:new Storage(),crypto:webcrypto,navigator:{onLine:true},console:{log(){},warn(){},error(){}},document:{readyState:'loading',addEventListener(){},getElementById(){return null;}},addEventListener(){},alert(){},setTimeout(){},clearTimeout(){},NotificationSystem:{error:m=>notices.push(m),success:m=>notices.push(m),warning:m=>notices.push(m)},UsageNotify:{petError:(...args)=>petErrors.push(args),syncConflict:(...args)=>syncConflicts.push(args)},FirebaseConfig:{getCurrentUserId:()=>uid,getDb:()=>db,isConnected:()=>true,canWriteCloud:()=>true},SyncStatusIndicator:{updateStateBasedOnSync(){},setState(){}},firebase:{firestore:{FieldValue:{serverTimestamp:()=>1}}}};
 c.window=c;vm.createContext(c);c.merged=[];c.CustomEvent=class{constructor(type,init){this.type=type;this.detail=init?.detail;}};c.dispatchEvent=e=>c.merged.push(e.detail);for(const f of ['class-aware-storage','backup-integrity','cloud-merge','cloud-safety','firebase-sync','data-backup'])vm.runInContext(fs.readFileSync('js/'+f+'.js','utf8'),c);
 c.STUDENTS_KEY='students-'+classId;c.GROUPS_KEY='groups-'+classId;c.POINTS_HISTORY_KEY='pointsHistory-'+classId;
 c.students=[{id:1,name:'虛構學生 🦄',points:10,petNickname:'星星',petHatchedAt:'2026-09-22T00:00:00Z',petMaxLevel:1,classPet:'unicorn',classPetRevealed:true,classPetMood:'happy',petCarryXp:4,petCarryCoins:2}];c.groups=[];c.pointsHistory=[{id:'earn',studentId:1,points:10,petEvent:true,petXp:10,coinDelta:7},{id:'buy',studentId:1,points:0,petEvent:true,petXp:0,coinDelta:-3,petShopType:'purchase',productName:'獎勵'},{id:'refund',studentId:1,points:0,petEvent:true,petXp:0,coinDelta:3,petReverses:'buy'}];
 const save=()=>{for(const k of ['students','groups','pointsHistory'])storage.setItem(k+'-'+classId,JSON.stringify(c[k]));};save();storage.setItem('petSettings',JSON.stringify({enabled:true,coinsEnabled:true,quests:[{id:'q',name:'全班整理',target:1,startDate:'',endDate:'',createdAt:'2026-09-22T00:00:00Z',claimedAt:'2026-09-22T00:02:00Z',events:[{id:'qe',amount:1,note:'老師確認',at:'2026-09-22T00:01:00Z'}]}],collectionEggs:[{id:'q',questName:'全班整理',earnedAt:'2026-09-22T00:02:00Z',kind:'unicorn',openedAt:'2026-09-22T00:03:00Z'}],collection:{unicorn:{discoveredAt:'2026-09-22T00:00:00Z'}},rules:[{id:'r',name:'努力',xp:3,coins:2,points:1}],products:[{id:'p',name:'獎勵',cost:3}]}));
 c.ClassPets={prepare(){},render(){},coinsFor:(id,history,carry)=>history.reduce((sum,r)=>String(r.studentId)===String(id)?sum+(r.coinDelta||0):sum,carry)};
 const recovery=new Map();c.LocalRecovery={put:async(k,v)=>recovery.set(k,structuredClone(v)),get:async k=>recovery.get(k)};
 return {c,db,storage,save,recovery,notices,petErrors,syncConflicts,s:c.CloudSafety};
}
let passed=0;async function test(name,fn){await fn();console.log('PASS',name);passed++;}
(async()=>{
 await test('獨立客戶端往返保留 Lv.5、圖鑑與兌換退幣帳本',async()=>{
  const a=setup();a.c.students[0].petMaxLevel=5;a.c.students[0].points=90;
  a.c.pointsHistory.push({id:'growth',studentId:1,points:80,petEvent:true,petXp:80,coinDelta:80});a.save();
  const config=JSON.parse(a.storage.getItem('petSettings'));config.collection.unicorn.maxLevel=5;a.storage.setItem('petSettings',JSON.stringify(config));
  await a.s.publish();const b=setup(a.db);assert.equal(await b.s.restore(await b.s.read()),true);
  assert.equal(b.c.students[0].petMaxLevel,5);assert.equal(JSON.parse(b.storage.getItem('petSettings')).collection.unicorn.maxLevel,5);
  assert.deepEqual(JSON.parse(JSON.stringify(b.c.pointsHistory)),JSON.parse(JSON.stringify(a.c.pointsHistory)));
  b.c.pointsHistory.push({id:'buy-device-b',petDeliveredAt:'2026-09-27T00:00:00.000Z',studentId:1,points:0,petEvent:true,petXp:0,coinDelta:-3,petShopType:'purchase',productName:'獎勵'});b.save();await b.s.publish();
  assert.equal(await a.s.restore(await a.s.read()),true);assert.ok(a.c.pointsHistory.some(r=>r.id==='buy-device-b'));
  a.c.pointsHistory.push({id:'refund-device-a',studentId:1,points:0,petEvent:true,petXp:0,coinDelta:3,petReverses:'buy-device-b'});a.save();await a.s.publish();
  assert.equal(await b.s.restore(await b.s.read()),true);
  assert.deepEqual(JSON.parse(JSON.stringify(b.s.dataFor(b.s.capture()))),JSON.parse(JSON.stringify(a.s.dataFor(a.s.capture()))));
  assert.equal(b.c.pointsHistory.filter(r=>r.id==='refund-device-a').length,1);
 });
 await test('完整快照保留寵物、期初值、金幣、商品與退幣',async()=>{const a=setup();await a.s.publish();const remote=await a.s.read();assert.deepEqual(JSON.parse(JSON.stringify(a.s.dataFor(remote.values))),JSON.parse(JSON.stringify(a.s.dataFor(a.s.capture()))));assert.equal(a.s.status(),'synced');});
 await test('未知舊裝置不能覆蓋有差異的雲端資料',async()=>{const a=setup();await a.s.publish();const b=setup(a.db);b.c.students[0].points=42;b.save();await assert.rejects(b.s.publish(),e=>e.code==='sync-conflict');assert.equal((await a.s.read()).token,(await b.s.read()).token);});
 await test('內容相同但 revision 已更新時安全採用新版，不誤判衝突',async()=>{const a=setup();await a.s.publish();const first=await a.s.read(),nextToken='same-content-revision',prefix=`users/teacher/classes/A/syncSnapshots/${first.token}/parts/`;for(const[path,value]of [...a.db.data].filter(([path])=>path.startsWith(prefix)))a.db.data.set(path.replace(first.token,nextToken),structuredClone(value));const headPath='users/teacher/classes/A/appSettings/syncRevision',head=a.db.data.get(headPath);a.db.data.set(headPath,{...head,previous:first.token,token:nextToken});assert.equal(await a.s.publish(),true);assert.equal((await a.s.read()).token,nextToken);assert.equal(a.s.status(),'synced');});
 await test('上傳期間雲端改用相同內容新 token 時重新比對並安靜完成',async()=>{const a=setup();await a.s.publish();const first=await a.s.read(),nextToken='same-content-racing-revision',prefix='users/teacher/classes/A/syncSnapshots/',headPath='users/teacher/classes/A/appSettings/syncRevision';a.c.students[0].points=11;a.save();a.db.afterStage=()=>{const staged=[...a.db.data].filter(([path])=>path.startsWith(prefix)&&!path.startsWith(prefix+first.token+'/'));const uploadToken=staged[0][0].split('/')[5],ordered=staged.map(([,value])=>value).sort((x,y)=>x.index-y.index),checksum=a.c.BackupIntegrity.checksum(ordered.map(part=>part.text).join(''));for(const[path,value]of staged)a.db.data.set(path.replace(uploadToken,nextToken),structuredClone(value));const head=a.db.data.get(headPath);a.db.data.set(headPath,{...head,previous:first.token,token:nextToken,checksum});};assert.equal(await a.s.publish(),true);assert.equal((await a.s.read()).token,nextToken);assert.equal(a.s.status(),'synced');assert.equal(a.syncConflicts.length,0);});
 await test('沒有同步基準的舊雲端差異只留底不即時推播',async()=>{const a=setup();a.db.data.set('users/teacher/classes/A/students/99',{id:99,name:'雲端學生',points:4});a.c.students[0].points=42;a.save();await assert.rejects(a.s.publish(),e=>e.code==='sync-conflict'&&e.notify===false&&e.source==='legacy-divergence');await a.s.report(Object.assign(Error('雲端版本與本機資料不同'),{code:'sync-conflict',notify:false,source:'legacy-divergence'}),'A',true);assert.equal(a.syncConflicts.length,1);assert.equal(a.syncConflicts[0][1].notify,false);assert.equal(a.syncConflicts[0][1].source,'legacy-divergence');});
 await test('同步衝突只送同步提醒，不誤報寵物系統失敗',async()=>{const a=setup();await a.s.publish();const b=setup(a.db);b.c.students[0].points=42;b.save();await assert.rejects(b.s.publish(),e=>e.code==='sync-conflict');await b.s.report(Object.assign(Error('雲端資料與本機資料確實不同'),{code:'sync-conflict'}),'A',true);assert.equal(b.petErrors.length,0);assert.equal(b.syncConflicts.length,1);});
 await test('明確確認的一鍵同步可用最新雲端版本建立快照',async()=>{const a=setup();await a.s.publish();const b=setup(a.db);const remote=await b.s.read();b.c.students[0].points=42;b.save();await b.s.publish(undefined,{remote,expectedToken:remote.token});assert.equal(a.s.dataFor((await a.s.read()).values).students[0].points,42);});
 // ── 自動快轉：換裝置後，沒有未同步變更的裝置自動換成雲端新版 ──
 // 兩台裝置先同步到同一版，之後 a 再上傳新內容，回傳 b 供各測試驗證。
 const twoDevices=async()=>{const a=setup();await a.s.publish();const b=setup(a.db);assert.equal(await b.s.restore(await b.s.read()),true);b.recovery.clear();a.c.students[0].points=77;a.c.pointsHistory.push({id:'later',studentId:1,points:67,petEvent:true,petXp:67,coinDelta:0});a.save();await a.s.publish();return {a,b};};
 await test('另一台裝置上傳後，沒有變更的裝置自動快轉且之後編輯不再衝突',async()=>{
  const {a,b}=await twoDevices();
  assert.equal(await b.s.fastForward(undefined,{dryRun:true}),'newer');assert.equal(JSON.parse(b.storage.getItem('students-A'))[0].points,10);
  assert.equal(await b.s.fastForward(),'updated');
  assert.equal(JSON.parse(b.storage.getItem('students-A'))[0].points,77);assert.equal(b.c.students[0].points,77);assert.equal(b.c.pointsHistory.length,4);
  assert.equal(b.s.status(),'synced');assert.equal(b.recovery.size,0);
  assert.equal(await b.s.fastForward(),'current');
  b.c.students[0].points=80;b.save();assert.equal(await b.s.publish(),true);assert.equal(a.s.dataFor((await a.s.read()).values).students[0].points,80);
 });
 await test('本機有未同步變更時不快轉，資料原封不動',async()=>{
  // 未登入時的編輯不會留下異動標記，所以必須靠內容比對擋下
  const {b}=await twoDevices();b.c.students[0].points=42;b.save();const before=[...b.storage.data];
  assert.equal(await b.s.fastForward(),'local-changes');assert.deepEqual([...b.storage.data],before);
  // 內容沒變但留有異動標記（例如改了又改回來、尚未同步）也不快轉
  const second=(await twoDevices()).b;second.s.markLocalChange('A');const untouched=[...second.storage.data];
  assert.equal(await second.s.fastForward(),'local-changes');assert.deepEqual([...second.storage.data],untouched);
  await assert.rejects(b.s.publish(),e=>e.code==='sync-conflict');
 });
 await test('只改過白板或主題的裝置仍可快轉，並保留這台的白板與主題',async()=>{
  const {b}=await twoDevices();b.storage.setItem('boardNote','這台教室的白板');b.storage.setItem('theme','dark');
  assert.equal(await b.s.fastForward(),'updated');
  assert.equal(JSON.parse(b.storage.getItem('students-A'))[0].points,77);
  assert.equal(b.storage.getItem('boardNote'),'這台教室的白板');assert.equal(b.storage.getItem('theme'),'dark');
  assert.equal(await b.s.fastForward(),'current');
 });
 await test('沒有同步基準、離線或舊版基準內容不符時不快轉',async()=>{
  const a=setup();await a.s.publish();const fresh=setup(a.db);assert.equal(await fresh.s.fastForward(),'no-baseline');
  const {b}=await twoDevices();b.c.navigator.onLine=false;assert.equal(await b.s.fastForward(),'skipped');b.c.navigator.onLine=true;
  // 舊版基準沒有 tracked 指紋：只要整份內容有任何不同就不動
  const key='cloudSafetyBase:teacher:A',old=JSON.parse(b.storage.getItem(key));delete old.tracked;b.storage.setItem(key,JSON.stringify(old));b.storage.setItem('theme','dark');
  assert.equal(await b.s.fastForward(),'local-changes');assert.equal(JSON.parse(b.storage.getItem('students-A'))[0].points,10);
  b.storage.removeItem('theme');assert.equal(await b.s.fastForward(),'updated');
 });
 await test('快轉下載期間老師開始編輯就放棄，不覆蓋剛做的變更',async()=>{
  const {b}=await twoDevices();const read=b.s.read;let edited=false;
  // 模擬：完整快照還在下載時，老師已經加了分
  const headPath='users/teacher/classes/A/syncSnapshots/';const original=b.db.ref.bind(b.db);
  b.db.ref=path=>{const ref=original(path);if(path.startsWith(headPath)&&!edited){const get=ref.get.bind(ref);ref.get=async()=>{if(!edited){edited=true;b.c.students[0].points=55;b.save();}return get();};}return ref;};
  assert.equal(await b.s.fastForward(),'local-changes');assert.equal(JSON.parse(b.storage.getItem('students-A'))[0].points,55);assert.equal(typeof read,'function');
  b.db.ref=original;
 });
 await test('從沒開過的班級（名冊剛帶進來）自動接手雲端資料，並保留這台的主題',async()=>{
  const a=setup();await a.s.publish();const b=setup(a.db);
  for(const k of ['students-A','groups-A','pointsHistory-A','petSettings-A'])b.storage.removeItem(k);b.c.students=[];b.c.groups=[];b.c.pointsHistory=[];b.storage.setItem('theme','dark');
  assert.equal(await b.s.fastForward(undefined,{dryRun:true}),'newer');assert.equal(await b.s.fastForward(),'updated');
  assert.equal(JSON.parse(b.storage.getItem('students-A'))[0].name,'虛構學生 🦄');assert.equal(b.c.students.length,1);assert.equal(b.storage.getItem('theme'),'dark');
  assert.equal(await b.s.fastForward(),'current');b.c.students[0].points=11;b.save();assert.equal(await b.s.publish(),true);
  // 雲端也沒有這個班（剛在這台新建）時不動
  const fresh=setup(new FakeDb());for(const k of ['students-A','groups-A','pointsHistory-A','petSettings-A'])fresh.storage.removeItem(k);assert.equal(await fresh.s.fastForward(),'no-baseline');
 });
 // ── 班級名冊跨裝置對齊 ──
 const registryPath='users/teacher/_meta/classProfiles';
 const names=list=>Array.from(list,p=>p.name);   // vm 內的陣列原型與外層不同，轉成外層陣列再比對
 await test('名冊合併：別處刪除的班級不復活、這台刪除的會送出、救回的班級優先',async()=>{
  const merge=setup().c.mergeClassRegistry,now=Date.parse('2026-10-02T04:00:00Z'),at='2026-10-02T03:00:00Z';
  const X={id:'X',name:'502自然'},Y={id:'Y',name:'604'},D={id:'default',name:'預設班級'};
  // 這台還留著 Y，但 Y 已在別處刪除 → 不加回雲端
  let r=merge({cloudProfiles:[D,X],cloudDeleted:{Y:at},localProfiles:[D,X,Y],now});assert.deepEqual(names(r.profiles),['預設班級','502自然']);assert.equal(r.deleted.Y,at);
  // 這台剛刪了 Y（尚未送出）→ 從雲端移除並留下紀錄
  r=merge({cloudProfiles:[D,X,Y],localProfiles:[D,X],localDeleted:{Y:at},now});assert.deepEqual(names(r.profiles),['預設班級','502自然']);assert.equal(r.deleted.Y,at);
  // 後台把 Y 救回雲端名冊 → 舊的刪除紀錄失效
  r=merge({cloudProfiles:[D,X,Y],cloudDeleted:{Y:at},localProfiles:[D,X],now});assert.deepEqual(names(r.profiles),['預設班級','502自然','604']);assert.equal(r.deleted.Y,undefined);
  // 這台新建、雲端沒有也沒有刪除紀錄 → 視為新增；空白裝置不會洗掉雲端
  r=merge({cloudProfiles:[D,X],localProfiles:[D,{id:'N',name:'新班'}],now});assert.deepEqual(names(r.profiles),['預設班級','502自然','新班']);
  r=merge({cloudProfiles:[D,X,Y],localProfiles:[D],now});assert.deepEqual(names(r.profiles),['預設班級','502自然','604']);
  // 改名：修改時間較新的一邊贏；都沒有時間時依 prefer
  r=merge({cloudProfiles:[{id:'X',name:'舊名',updatedAt:'2026-10-01T00:00:00Z'}],localProfiles:[{id:'X',name:'新名',updatedAt:'2026-10-02T00:00:00Z'}],now});assert.equal(r.profiles[0].name,'新名');
  r=merge({cloudProfiles:[{id:'X',name:'雲端'}],localProfiles:[{id:'X',name:'本機'}],now});assert.equal(r.profiles[0].name,'雲端');
  r=merge({cloudProfiles:[{id:'X',name:'雲端'}],localProfiles:[{id:'X',name:'本機'}],prefer:'local',now});assert.equal(r.profiles[0].name,'本機');
  // 預設班級不能被刪；過期的刪除紀錄會清掉
  r=merge({cloudProfiles:[D],localProfiles:[D],localDeleted:{default:at},cloudDeleted:{old:'2025-01-01T00:00:00Z'},now});assert.deepEqual(names(r.profiles),['預設班級']);assert.deepEqual(Object.keys(r.deleted),[]);
 });
 const registryDevices=async()=>{
  const profiles=[{id:'default',name:'預設班級',isDefault:true},{id:'A',name:'502自然'},{id:'Y',name:'604'}];
  const a=setup();a.storage.setItem('classProfiles',JSON.stringify(profiles));await a.c.uploadClassProfilesMerged();
  const b=setup(a.db);b.storage.setItem('classProfiles',JSON.stringify(profiles));return {a,b};
 };
 const localNames=x=>names(JSON.parse(x.storage.getItem('classProfiles')));
 await test('一台刪除班級後，另一台同步不會把它加回雲端，名冊也跟著移除',async()=>{
  const {a,b}=await registryDevices();
  a.storage.setItem('classProfiles',JSON.stringify(JSON.parse(a.storage.getItem('classProfiles')).filter(p=>p.id!=='Y')));assert.equal(await a.c.deleteClassFromCloud('Y'),true);
  assert.deepEqual(names(a.db.data.get(registryPath).profiles),['預設班級','502自然']);assert.ok(a.db.data.get(registryPath).deleted.Y);
  // b 還留著 Y：修正前這次上傳會把 Y 加回雲端（跨裝置殭屍班）
  await b.c.uploadClassProfilesMerged();
  assert.deepEqual(names(b.db.data.get(registryPath).profiles),['預設班級','502自然']);assert.equal(b.db.data.has('users/teacher/classes/Y'),false);
  assert.deepEqual(localNames(b),['預設班級','502自然']);
 });
 await test('其他裝置新增與改名的班級會帶進這台；空白裝置不會洗掉雲端名冊',async()=>{
  const {a,b}=await registryDevices();
  const list=JSON.parse(a.storage.getItem('classProfiles'));list.push({id:'N',name:'501自然',updatedAt:new Date().toISOString()});list[1].name='502自然（新）';list[1].updatedAt=new Date().toISOString();
  a.storage.setItem('classProfiles',JSON.stringify(list));await a.c.uploadClassProfilesMerged();
  const result=await b.c.FirebaseSync.reconcileClassRegistry();
  assert.deepEqual(localNames(b),['預設班級','502自然（新）','604','501自然']);assert.deepEqual([...result.added],['501自然']);assert.equal(result.changed,true);
  assert.equal((await b.c.FirebaseSync.reconcileClassRegistry()).changed,false);
  const blank=setup(a.db);blank.storage.removeItem('classProfiles');const before=JSON.stringify(a.db.data.get(registryPath).profiles);
  await blank.c.FirebaseSync.reconcileClassRegistry();await blank.c.uploadClassProfilesMerged();
  assert.equal(JSON.stringify(a.db.data.get(registryPath).profiles),before);assert.deepEqual(localNames(blank),['預設班級','502自然（新）','604','501自然']);
 });
 await test('離線時刪除的班級，連線後才送出刪除，不會被雲端帶回來',async()=>{
  const {a,b}=await registryDevices();
  b.storage.setItem('classProfiles',JSON.stringify(JSON.parse(b.storage.getItem('classProfiles')).filter(p=>p.id!=='Y')));b.c.FirebaseSync.rememberClassDeletion('Y');
  await b.c.FirebaseSync.reconcileClassRegistry();
  assert.deepEqual(localNames(b),['預設班級','502自然']);assert.deepEqual(names(a.db.data.get(registryPath).profiles),['預設班級','502自然']);
  assert.ok(a.db.data.get(registryPath).deleted.Y);assert.equal(b.storage.getItem('classProfilesDeleted'),null);
  await a.c.FirebaseSync.reconcileClassRegistry();assert.deepEqual(localNames(a),['預設班級','502自然']);
 });
 await test('正在使用或有未同步變更的班級，即使已在別處刪除也先留在這台，但不加回雲端',async()=>{
  const {a,b}=await registryDevices();
  await a.c.deleteClassFromCloud('A');await a.c.deleteClassFromCloud('Y');b.s.markLocalChange('Y');   // b 目前班級是 A，Y 有未同步變更
  const result=await b.c.FirebaseSync.reconcileClassRegistry();
  assert.deepEqual(localNames(b),['預設班級','502自然','604']);assert.deepEqual([...result.removed],[]);
  await b.c.uploadClassProfilesMerged();assert.deepEqual(names(b.db.data.get(registryPath).profiles),['預設班級']);
 });
 await test('舊版雲端資料本機都有時自動升級並保留雲端舊資料；雲端有本機沒有的才要比較',async()=>{
  const seed=db=>{db.data.set('users/teacher/classes/A/students/1',{id:1,name:'舊雲端學生',points:4});db.data.set('users/teacher/classes/A/pointsHistory/earn',{id:'earn',studentId:1,points:4});};
  const a=setup();seed(a.db);a.c.students[0].points=42;a.save();
  assert.equal(await a.s.publish(),true);
  const head=a.db.data.get('users/teacher/classes/A/appSettings/syncRevision');assert.ok(head&&!String(head.token).startsWith('legacy:'));
  assert.equal(a.s.status(),'synced');assert.equal(a.syncConflicts.length,0);
  const kept=a.recovery.get('teacher:A:legacy')||a.recovery.get('legacy-cloud:teacher:A');assert.ok(kept);assert.equal(JSON.parse(kept.values.students)[0].name,'舊雲端學生');
  assert.equal(a.db.data.get('users/teacher/classes/A/students/1').name,'舊雲端學生');
  assert.equal(a.s.dataFor((await a.s.read()).values).students[0].points,42);
  // 雲端有本機沒有的學生：仍然擋下
  const b=setup();seed(b.db);b.db.data.set('users/teacher/classes/A/students/77',{id:77,name:'別處新增'});
  await assert.rejects(b.s.publish(),e=>e.code==='sync-conflict');assert.equal(b.db.data.has('users/teacher/classes/A/appSettings/syncRevision'),false);
  // 還原區存不進去時不自動升級
  const c2=setup();seed(c2.db);c2.c.LocalRecovery.put=async()=>{throw Error('idb')};await assert.rejects(c2.s.publish(),e=>e.code==='sync-conflict');
 });
 await test('兩台同版本同時上傳僅一台成功',async()=>{const a=setup();await a.s.publish();const b=setup(a.db);await b.s.restore(await b.s.read());a.c.students[0].points=11;a.save();b.c.students[0].points=12;b.save();const r=await Promise.allSettled([a.s.publish(),b.s.publish()]);assert.equal(r.filter(x=>x.status==='fulfilled').length,1);assert.equal(r.filter(x=>x.status==='rejected'&&x.reason.code==='sync-conflict').length,1);});
 for(const flag of ['failStage','failHead'])await test('中途失敗保留完整舊版 '+flag,async()=>{const a=setup();await a.s.publish();const before=await a.s.read();a.c.students[0].points=20;a.save();a.db[flag]=true;await assert.rejects(a.s.publish());a.db[flag]=false;assert.equal((await a.s.read()).token,before.token);assert.equal(a.s.status(),'pending');await a.s.publish();assert.equal(a.s.status(),'synced');});
 await test('離線操作重載後恢復仍待同步且只發布一次',async()=>{const a=setup();await a.s.publish();a.c.navigator.onLine=false;a.c.students[0].points=15;a.save();await assert.rejects(a.s.publish(),/恢復連線/);vm.runInContext(fs.readFileSync('js/cloud-safety.js','utf8'),a.c);assert.equal(a.c.CloudSafety.status(),'pending');a.c.navigator.onLine=true;await a.c.CloudSafety.publish();const token=(await a.s.read()).token;await a.c.CloudSafety.publish();assert.equal((await a.s.read()).token,token);});
 await test('上傳期間新增操作不被誤標成已同步',async()=>{const a=setup();a.db.afterStage=()=>{a.c.students[0].points=99;a.save();};await a.s.publish();assert.equal(a.s.status(),'pending');assert.equal(a.s.dataFor((await a.s.read()).values).students[0].points,10);await a.s.publish();assert.equal(a.s.status(),'synced');});
 await test('切班與不同老師同步版本各自隔離',async()=>{const a=setup();await a.s.publish();const b=setup(a.db,'B');assert.equal((await b.s.read()).empty,true);await b.s.publish();const other=setup(a.db,'A','other');assert.equal((await other.s.read()).empty,true);assert.equal(a.s.status(),'synced');});
 await test('讀取過程換帳號不能還原',async()=>{const a=setup();await a.s.publish();const remote=await a.s.read();a.c.FirebaseConfig.getCurrentUserId=()=> 'other';await assert.rejects(a.s.restore(remote),/帳號/);});
 await test('還原失敗整批回復，不更新記憶體與同步基準',async()=>{const a=setup();await a.s.publish();const remote=await a.s.read();a.c.students[0].points=77;a.save();const before=a.s.fingerprint(a.s.capture());a.storage.failKey='groups-A';assert.equal(await a.s.restore(remote),false);assert.equal(a.s.fingerprint(a.s.capture()),before);assert.equal(a.c.students[0].points,77);assert.equal(a.recovery.get('teacher:A').students[0].points,77);});
 await test('無法保存還原前副本時不覆蓋',async()=>{const a=setup();await a.s.publish();const remote=await a.s.read();a.c.LocalRecovery.put=async()=>{throw Error('quota')};a.c.students[0].points=60;a.save();await assert.rejects(a.s.restore(remote));assert.equal(a.c.students[0].points,60);});
 await test('損壞雲端分段不得回退讀取過期集合',async()=>{const a=setup();await a.s.publish();const token=a.db.data.get('users/teacher/classes/A/appSettings/syncRevision').token;/* v3.74.2 起讀過的版本會記住，這裡不先讀，直接看版本頭 */a.db.data.delete('users/teacher/classes/A/syncSnapshots/'+token+'/parts/0');await assert.rejects(a.s.read(),/分段不完整/);});
 await test('超過 500 筆紀錄以分段完整往返',async()=>{const a=setup();a.c.pointsHistory=Array.from({length:1200},(_,i)=>({id:'r'+i,studentId:1,points:1,petEvent:true,petXp:1,coinDelta:1,reason:'努力🥚'.repeat(15)}));a.save();await a.s.publish();assert.equal(a.s.dataFor((await a.s.read()).values).pointsHistory.length,1200);});
 await test('舊雲端首次匯入後才能建立新版本，原集合不刪除',async()=>{const a=setup();a.db.data.set('users/teacher/classes/A/students/99',{id:99,name:'原學生',points:4});await assert.rejects(a.s.publish(),e=>e.code==='sync-conflict');const old=await a.s.read();await a.s.restore(old);await a.s.publish();assert.equal(a.db.data.get('users/teacher/classes/A/students/99').name,'原學生');});
 await test('完整備份 codec 含多段、emoji 與寵物成果',async()=>{const a=setup();const data=a.c.DataBackup.collectData();data.boardNote='🦄'.repeat(30000);const rows=a.c.BackupIntegrity.encode(data);assert.ok(rows.length>3);assert.deepEqual(JSON.parse(JSON.stringify(a.c.BackupIntegrity.decode(rows))),JSON.parse(JSON.stringify(data)));for(const r of rows.slice(2)){assert.ok(!/[\uD800-\uDBFF]$/.test(r[1]));assert.ok(!/^[\uDC00-\uDFFF]/.test(r[1]));}});
 for(const damage of ['missing','reorder','edit','count'])await test('拒絕損壞 Excel 分段 '+damage,async()=>{const a=setup();const d=a.c.DataBackup.collectData();d.boardNote='內容'.repeat(20000);const rows=JSON.parse(JSON.stringify(a.c.BackupIntegrity.encode(d)));if(damage==='missing')rows.pop();if(damage==='reorder')[rows[2],rows[3]]=[rows[3],rows[2]];if(damage==='edit')rows[2][1]=rows[2][1].replace('虛構','修改');if(damage==='count')rows[1][1]++;assert.throws(()=>a.c.BackupIntegrity.decode(rows));});
 await test('舊 Excel CHUNKS 保持相容但缺段仍阻擋',async()=>{const a=setup(),d=a.c.DataBackup.collectData();const rows=[['note'],['CHUNKS',1],['DATA',JSON.stringify(d)]];assert.equal(a.c.BackupIntegrity.decode(rows).students[0].classPet,'unicorn');rows[1][1]=2;assert.throws(()=>a.c.BackupIntegrity.decode(rows));});
 await test('格式驗證攔截空殼、重複 ID 與錯誤金幣型別',async()=>{const a=setup();for(const bad of [null,{version:'1.1'}, {version:'1.1',students:[],groups:[],pointsHistory:[{id:1,coinDelta:'10'}]}])assert.equal(a.c.BackupIntegrity.validate(bad),false);const d=a.c.DataBackup.collectData();d.students.push({...d.students[0]});assert.equal(a.c.BackupIntegrity.validate(d),false);});
 await test('自動同步只處理有異動的班級，其他班級基準不清除',async()=>{const a=setup();a.storage.setItem('classProfiles',JSON.stringify([{id:'A',name:'甲班'},{id:'B',name:'乙班'}]));await a.s.publish();assert.equal(await a.c.FirebaseSync.syncPendingClasses(),true);assert.equal(a.s.status(),'synced');});
 await test('每班本機異動標記只在同步完成後清除',async()=>{const a=setup();assert.equal(a.s.hasBaseline(),false);a.s.markLocalChange();assert.equal(a.s.hasLocalChangeMarker(),true);await a.s.publish();assert.equal(a.s.hasBaseline(),true);assert.equal(a.s.hasLocalChangeMarker(),false);});
 await test('內容相同的舊雲端資料會安全升級成新快照',async()=>{const a=setup();
  // 模擬 v3.37.6 前的集合式雲端資料：沒有 syncRevision，只有舊集合與 pets 設定。
  a.c.students[0].id='1';
  a.save();
  for(const key of ['notebookEntries','homeworkList','lotteryHistory','classAnnouncements'])a.c.ClassAwareStorage.rawSet(key+'-A','[]');
  const data=a.s.dataFor(a.s.capture());
  a.db.data.clear();
  const prefix='users/teacher/classes/A';
  for(const row of data.students){const {id,...item}=row;a.db.data.set(`${prefix}/students/${id}`,item);}
  for(const row of data.pointsHistory){const {id,...item}=row;a.db.data.set(`${prefix}/pointsHistory/${id}`,item);}
  a.db.data.set(`${prefix}/appSettings/pets`,{data:data.petSettings});
  await a.s.publish();
  const remote=await a.s.read();
  assert.equal(remote.empty,false);
  assert.ok(remote.token.length>=8 && !remote.token.startsWith('legacy:'));
  assert.equal(a.db.data.has(`${prefix}/appSettings/syncRevision`),true);
 });
 await test('從其他班還原預設班不污染目前班級設定',async()=>{const a=setup();const original=a.storage.getItem('petSettings');a.c.ClassAwareStorage.rawSet('students',JSON.stringify([{id:9,name:'預設學生',points:1}]));a.c.ClassAwareStorage.rawSet('groups','[]');a.c.ClassAwareStorage.rawSet('pointsHistory','[]');a.c.ClassAwareStorage.rawSet('petSettings',JSON.stringify({enabled:false,rules:[]}));await a.s.publish('default');const r=await a.s.read('default');a.c.ClassAwareStorage.rawSet('petSettings',JSON.stringify({enabled:true,rules:[]}));assert.equal(await a.s.restore(r),true);assert.equal(a.storage.getItem('petSettings'),original);assert.equal(JSON.parse(a.c.ClassAwareStorage.rawGet('petSettings')).enabled,false);assert.equal(a.c.students[0].id,1);});
 await test('離線與未登入不發寵物錯誤且保留資料',async()=>{
  for(const offline of [true,false]) {
   const a=setup(); const before=JSON.stringify(a.s.capture()); let state='';
   a.c.SyncStatusIndicator={setState:v=>state=v};
   if(offline)a.c.navigator.onLine=false;else a.c.FirebaseConfig.getCurrentUserId=()=>null;
   let caught;try{await a.s.publish();}catch(e){caught=e;}
   assert.equal(caught.code,offline?'sync-offline':'sync-auth-required');
   await a.s.report(caught,'A',true);
   assert.equal(a.petErrors.length,0);assert.equal(JSON.stringify(a.s.capture()),before);
   assert.equal(state,offline?'disconnected':'offline');
  }
 });
 await test('同步途中（等同步鎖時）斷線不發寵物錯誤',async()=>{
  const a=setup(); let state=''; a.c.SyncStatusIndicator={setState:v=>state=v};
  let release; a.c.navigator.locks={request:(name,opts,cb)=>new Promise((res,rej)=>{release=()=>Promise.resolve().then(()=>cb({name})).then(res,rej);})};
  const p=a.s.publish(); a.c.navigator.onLine=false; release();
  let caught; try{await p;}catch(e){caught=e;}
  assert.equal(caught.code,'sync-offline');
  await a.s.report(caught,'A',true);
  assert.equal(a.petErrors.length,0); assert.equal(state,'disconnected');
 });
 await test('read() 離線錯誤帶 sync-offline，Firestore 離線與換帳號都不發寵物錯誤',async()=>{
  const a=setup(); a.c.navigator.onLine=false;
  await assert.rejects(a.s.read(),e=>e.code==='sync-offline');
  a.c.navigator.onLine=true;
  const firestoreOffline=Object.assign(Error('Failed to get document from server. (However, this document does exist in the local cache. Run again without setting source to "server" to retrieve the cached document.)'),{code:'unavailable'});
  await a.s.report(firestoreOffline,'A',true);
  await a.s.report(Object.assign(Error('登入帳號已改變，已停止同步'),{code:'sync-auth-required'}),'A',true);
  assert.equal(a.petErrors.length,0);
  await a.s.report(Object.assign(Error('Firestore service unavailable.'),{code:'unavailable'}),'A',true);
  assert.equal(a.petErrors.length,1);
 });
 await test('同步途中變成匿名訪客被資料庫擋下不發寵物錯誤，Google 帳號被擋照常通報',async()=>{
  const a=setup(); let state=''; a.c.SyncStatusIndicator={setState:v=>state=v};
  const denied=()=>Object.assign(Error('Missing or insufficient permissions.'),{code:'permission-denied'});
  a.c.FirebaseConfig.canWriteCloud=()=>false;
  await a.s.report(denied(),'A',true);
  assert.equal(a.petErrors.length,0); assert.equal(state,'offline');
  a.c.FirebaseConfig.canWriteCloud=()=>true;
  await a.s.report(denied(),'A',true);
  assert.equal(a.petErrors.length,1);
 });
 const mergePair=async()=>{const a=setup();await a.s.publish();const b=setup(a.db);await b.s.restore(await b.s.read());return{a,b};};
 const addPoints=(env,id,points,coinDelta=0)=>{env.c.pointsHistory.unshift({id,createdAtMs:Date.now(),studentId:1,points,petEvent:true,petXp:points,coinDelta});env.c.students[0].points+=points;env.save();};
 const away=env=>env.storage.setItem('currentClassId','other');
 // 目前開著的班合併到別台的內容後，會先重新載入、再上傳（合併後的內容不能被這一頁的舊資料寫回去）。
 // syncNow 模擬老師按同步：第一次合併並要求重新載入，接著是重新載入後的那一次同步。
 const syncNow=async(env,id='A')=>{try{return await env.s.publish(id,{autoMerge:'now'});}catch(e){if(e.code==='sync-merge-deferred'&&e.reloading)return env.s.publish(id,{autoMerge:'now'});throw e;}};
 await test('自動合併：兩台都加分，雲端與本機都留下兩邊的紀錄，分數加總',async()=>{const{a,b}=await mergePair();addPoints(a,'from-a',2);await a.s.publish();addPoints(b,'from-b',3);
  assert.equal(await syncNow(b),true);
  const cloud=b.s.dataFor((await b.s.read()).values);assert.deepEqual(Array.from(cloud.pointsHistory.filter(r=>r.id.startsWith('from-')).map(r=>r.id).sort()),['from-a','from-b']);assert.equal(cloud.students[0].points,15);
  const local=JSON.parse(b.storage.getItem('pointsHistory-A'));assert.equal(local.length,cloud.pointsHistory.length);assert.equal(b.syncConflicts.length,0);
  assert.equal(b.c.merged.length,1);assert.equal(b.recovery.has('auto-merge:teacher:A'),true);assert.equal(b.s.status('A'),'synced');
  assert.equal(await syncNow(a),true);assert.equal(a.c.merged.length,1);assert.equal(a.s.status('A'),'synced');});
 await test('目前開著的班不在上課中合併：先等待，不動資料也不算衝突',async()=>{const{a,b}=await mergePair();addPoints(a,'from-a',2);await a.s.publish();addPoints(b,'from-b',3);const before=b.storage.getItem('pointsHistory-A');
  await assert.rejects(b.s.publish('A',{autoMerge:'quiet'}),e=>e.code==='sync-merge-deferred');assert.equal(b.storage.getItem('pointsHistory-A'),before);assert.equal(b.s.isMergeWaiting('A'),true);assert.equal(b.s.status('A'),'pending');
  await b.s.report(Object.assign(Error('x'),{code:'sync-merge-deferred'}),'A',true);assert.equal(b.syncConflicts.length,0);
  await syncNow(b);assert.equal(b.s.isMergeWaiting('A'),false);});
 await test('背景同步到其他班：直接合併，告訴老師，不重新載入',async()=>{const{a,b}=await mergePair();addPoints(a,'from-a',2);await a.s.publish();addPoints(b,'from-b',3);away(b);
  assert.equal(await b.s.publish('A',{autoMerge:'quiet'}),true);assert.equal(b.c.merged.length,0);assert.match(b.notices.at(-1),/自動合併/);});
 await test('學期封存等其他流程：不自動合併，維持原本的停車',async()=>{const{a,b}=await mergePair();addPoints(a,'from-a',2);await a.s.publish();addPoints(b,'from-b',3);await assert.rejects(b.s.publish('A'),e=>e.code==='sync-conflict');});
 await test('同一欄位兩邊改得不同：停車、通知，原因帶進事件，資料不動',async()=>{const{a,b}=await mergePair();a.c.students[0].classPet='cat';a.save();await a.s.publish();b.c.students[0].classPet='fox';b.save();const before=b.storage.getItem('students-A');
  const error=await syncNow(b).catch(e=>e);assert.equal(error.code,'sync-conflict');assert.equal(error.mergeBlock,'students.classPet');assert.equal(b.storage.getItem('students-A'),before);
  await b.s.report(error,'A',true);assert.equal(b.syncConflicts[0][1].notify,true);assert.match(b.syncConflicts[0][1].context,/students\.classPet/);assert.deepEqual([...b.s.conflictIds()],['A']);});
 await test('兩邊都兌換、合併後金幣變負：不自動合併',async()=>{const{a,b}=await mergePair();addPoints(a,'spend-a',1,-6);await a.s.publish();addPoints(b,'spend-b',1,-6);
  const error=await syncNow(b).catch(e=>e);assert.equal(error.code,'sync-conflict');assert.equal(error.mergeBlock,'coins');});
 await test('共同舊版本已被清理、兩邊各自加分：以雲端為主補上這台的紀錄，分數加總並留下本機副本',async()=>{const{a,b}=await mergePair();const token=(await b.s.read()).token;addPoints(a,'from-a',2);await a.s.publish();addPoints(b,'from-b',3);a.db.data.delete(`users/teacher/classes/A/syncSnapshots/${token}/parts/0`);
  let saved;const put=b.c.LocalRecovery.put;b.c.LocalRecovery.put=async(key,value)=>{if(key.startsWith('no-base:'))saved=value;return put(key,value);};
  assert.equal(await syncNow(b),true);const cloud=b.s.dataFor((await b.s.read()).values);
  assert.equal(cloud.pointsHistory.filter(r=>/^from-/.test(r.id)).map(r=>r.id).sort().join(),'from-a,from-b');assert.equal(cloud.students[0].points,15);
  assert.equal(saved.replaced,'local-merged');assert.equal(saved.pointsHistory.some(r=>r.id==='from-b'),true);assert.equal(b.s.status('A'),'synced');});
 await test('共同舊版本已被清理、這台多了雲端沒有的學生：不猜，交給老師',async()=>{const{a,b}=await mergePair();const token=(await b.s.read()).token;addPoints(a,'from-a',2);await a.s.publish();addPoints(b,'from-b',3);b.c.students.push({id:2,name:'虛構新生',points:0});b.save();a.db.data.delete(`users/teacher/classes/A/syncSnapshots/${token}/parts/0`);
  const error=await syncNow(b).catch(e=>e);assert.equal(error.code,'sync-conflict');assert.equal(error.mergeBlock,'no-base');});
 await test('共同舊版本已被清理、雲端之後重新計分過：不合併，交給老師',async()=>{const{a,b}=await mergePair();const token=(await b.s.read()).token;addPoints(b,'from-b',3);
  a.c.pointsHistory.unshift({id:Date.now()+5000,type:'reset',studentId:null,points:0});a.c.students[0].points=0;a.save();await a.s.publish();a.db.data.delete(`users/teacher/classes/A/syncSnapshots/${token}/parts/0`);
  const error=await syncNow(b).catch(e=>e);assert.equal(error.mergeBlock,'no-base');});
 await test('共同舊版本已被清理、本機紀錄完整包含雲端：採用本機並留下雲端副本',async()=>{const{a,b}=await mergePair();const token=(await b.s.read()).token;a.c.students[0].name='雲端改名';a.save();await a.s.publish();addPoints(b,'from-b',3);a.db.data.delete(`users/teacher/classes/A/syncSnapshots/${token}/parts/0`);
  let saved;const put=b.c.LocalRecovery.put;b.c.LocalRecovery.put=async(key,value)=>{if(key.startsWith('no-base:'))saved=value;return put(key,value);};
  assert.equal(await syncNow(b),true);const cloud=b.s.dataFor((await b.s.read()).values);assert.equal(cloud.pointsHistory.some(r=>r.id==='from-b'),true);assert.equal(saved.replaced,'cloud');assert.equal(saved.students[0].name,'雲端改名');assert.equal(b.s.status('A'),'synced');});
 await test('共同舊版本已被清理、雲端紀錄完整包含本機：本機跟上雲端並留下本機副本',async()=>{const{a,b}=await mergePair();const token=(await b.s.read()).token;addPoints(a,'from-a',2);await a.s.publish();b.c.students[0].name='本機改名';b.save();a.db.data.delete(`users/teacher/classes/A/syncSnapshots/${token}/parts/0`);
  let saved;const put=b.c.LocalRecovery.put;b.c.LocalRecovery.put=async(key,value)=>{if(key.startsWith('no-base:'))saved=value;return put(key,value);};const cloudToken=(await b.s.read()).token;
  assert.equal(await syncNow(b),true);assert.equal((await b.s.read()).token,cloudToken);assert.equal(JSON.parse(b.storage.getItem('pointsHistory-A')).some(r=>r.id==='from-a'),true);assert.equal(saved.replaced,'local');assert.equal(saved.students[0].name,'本機改名');});
 await test('共同舊版本已被清理、兩邊紀錄相同只差內容：不猜，交給老師',async()=>{const{a,b}=await mergePair();const token=(await b.s.read()).token;a.c.students[0].name='甲';a.save();await a.s.publish();b.c.students[0].name='乙';b.save();a.db.data.delete(`users/teacher/classes/A/syncSnapshots/${token}/parts/0`);
  const error=await syncNow(b).catch(e=>e);assert.equal(error.mergeBlock,'no-base');});
 await test('存不了合併前副本：不合併',async()=>{const{a,b}=await mergePair();addPoints(a,'from-a',2);await a.s.publish();addPoints(b,'from-b',3);b.c.LocalRecovery.put=async()=>{throw Error('quota')};
  const error=await syncNow(b).catch(e=>e);assert.equal(error.mergeBlock,'no-recovery');});
 await test('沒動過的班：只有裝置偏好不同時不上傳，也不會撞假衝突',async()=>{const{a,b}=await mergePair();addPoints(a,'from-a',2);await a.s.publish();b.storage.setItem('theme','dark');
  // v3.74.2：只差裝置偏好不再亮黃燈（全站檢測同步第 9 項）
  assert.equal(b.s.status('A'),'synced');assert.equal(b.s.needsUpload('A'),false);
  b.s.markLocalChange('A');assert.equal(b.s.status('A'),'pending');assert.equal(b.s.needsUpload('A'),true);});
 await test('這台沒有新內容、雲端較新：直接跟上，不多上傳一份，裝置偏好保留',async()=>{const{a,b}=await mergePair();addPoints(a,'from-a',2);await a.s.publish();const token=(await a.s.read()).token;b.storage.setItem('theme','dark');
  await syncNow(b);assert.equal((await b.s.read()).token,token);assert.equal(b.storage.getItem('theme'),'dark');assert.equal(JSON.parse(b.storage.getItem('pointsHistory-A')).some(r=>r.id==='from-a'),true);assert.equal(b.c.merged.length,1);
  assert.equal(b.s.needsUpload('A'),false);});
 await test('比較視窗可以處理不是目前開著的班',async()=>{const{a,b}=await mergePair();a.c.students[0].classPet='cat';a.save();await a.s.publish();b.c.students[0].classPet='fox';b.save();const error=await syncNow(b).catch(e=>e);await b.s.report(error,'A',true);away(b);
  assert.deepEqual([...b.s.conflictIds()],['A']);assert.equal(b.s.status('other'),'pending');});
 // 2026-11-09：上傳途中另一台裝置剛好先寫入（交易時版本頭已變），要走自動合併流程，不可直接推播衝突
 const raceOnce=(env,other)=>{const orig=env.db.runTransaction.bind(env.db);env.db.runTransaction=async fn=>{env.db.runTransaction=orig;await other.s.publish();return orig(fn);};};
 await test('上傳途中被搶先寫入：目前開著的班改成等待安靜時合併，不算衝突',async()=>{const{a,b}=await mergePair();addPoints(b,'from-b',3);addPoints(a,'from-a',2);raceOnce(b,a);
  await assert.rejects(b.s.publish('A',{autoMerge:'quiet'}),e=>e.code==='sync-merge-deferred');assert.equal(b.syncConflicts.length,0);assert.equal(b.s.isMergeWaiting('A'),true);
  assert.equal(await syncNow(b),true);const cloud=b.s.dataFor((await b.s.read()).values);
  assert.deepEqual(Array.from(cloud.pointsHistory.filter(r=>r.id.startsWith('from-')).map(r=>r.id).sort()),['from-a','from-b']);assert.equal(cloud.students[0].points,15);});
 await test('上傳途中被搶先寫入：老師按同步時直接合併，兩邊紀錄都在',async()=>{const{a,b}=await mergePair();addPoints(b,'from-b',3);addPoints(a,'from-a',2);raceOnce(b,a);
  assert.equal(await syncNow(b),true);assert.equal(b.syncConflicts.length,0);const cloud=b.s.dataFor((await b.s.read()).values);
  assert.deepEqual(Array.from(cloud.pointsHistory.filter(r=>r.id.startsWith('from-')).map(r=>r.id).sort()),['from-a','from-b']);assert.equal(cloud.students[0].points,15);});
 await test('上傳途中被搶先寫入：沒有要求合併的流程（學期封存等）仍停下來回報衝突',async()=>{const{a,b}=await mergePair();addPoints(b,'from-b',3);addPoints(a,'from-a',2);raceOnce(b,a);const before=b.storage.getItem('pointsHistory-A');
  const error=await b.s.publish('A').catch(e=>e);assert.equal(error.code,'sync-conflict');assert.equal(b.storage.getItem('pointsHistory-A'),before);});
 // 2026-11-09：加扣分項目（pointsQuickActions）依班級跟著雲端同步
 const ITEMS=JSON.stringify([{reason:'跑步',points:2},{reason:'未靠椅子',points:-1}]);
 await test('加扣分項目：沒設定過時不進指紋，舊同步基準照樣對得上',async()=>{const a=setup();await a.s.publish();
  assert.equal(Object.hasOwn(a.s.capture('A'),'pointsQuickActions'),false);assert.equal(a.s.needsUpload('A'),false);});
 await test('加扣分項目：一台改了會上傳，另一台自動跟上同一份',async()=>{const{a,b}=await mergePair();a.storage.setItem('pointsQuickActions',ITEMS);
  assert.equal(a.s.needsUpload('A'),true);await a.s.publish();assert.equal(a.s.dataFor((await a.s.read()).values)&&JSON.parse((await a.s.read()).values.pointsQuickActions).length,2);
  assert.equal(await b.s.fastForward('A'),'updated');assert.equal(b.storage.getItem('pointsQuickActions'),ITEMS);});
 await test('加扣分項目：改版前就設定過（雲端還沒有）會被當成待上傳，不會被雲端清掉',async()=>{const a=setup();await a.s.publish();
  a.c.ClassAwareStorage.rawSet('pointsQuickActions-A',ITEMS);assert.equal(a.s.needsUpload('A'),true);
  assert.equal(await a.s.fastForward('A'),'local-changes');assert.equal(a.storage.getItem('pointsQuickActions'),ITEMS);
  const old=await a.s.read();assert.equal(old.values.pointsQuickActions??null,null);await a.s.restore(old);assert.equal(a.storage.getItem('pointsQuickActions'),ITEMS);});
 await test('加扣分項目：兩台各改一項，自動合併兩邊都留下',async()=>{const{a,b}=await mergePair();a.storage.setItem('pointsQuickActions',JSON.stringify([{reason:'跑步',points:2}]));await a.s.publish();
  b.storage.setItem('pointsQuickActions',JSON.stringify([{reason:'飯菜吃光',points:2}]));assert.equal(await syncNow(b),true);
  const items=JSON.parse((await b.s.read()).values.pointsQuickActions).map(x=>x.reason).sort();assert.deepEqual(Array.from(items),['跑步','飯菜吃光'].sort());});
 // 2026-11-09 v3.64.3：白板、潔牙等班級設定單獨修改也會同步
 const oldBase=env=>{const k='cloudSafetyBase:teacher:A';const b=JSON.parse(env.c.ClassAwareStorage.rawGet(k));delete b.tracked2;env.c.ClassAwareStorage.rawSet(k,JSON.stringify(b));};
 await test('白板等設定：舊同步基準（沒有白板指紋）什麼都沒改時不會重傳',async()=>{const a=setup();a.storage.setItem('boardNote','明天帶直笛');await a.s.publish();oldBase(a);assert.equal(a.s.needsUpload('A'),false);});
 await test('白板等設定：只改白板也會上傳，另一台自動跟上',async()=>{const{a,b}=await mergePair();a.storage.setItem('boardNote','明天帶直笛');assert.equal(a.s.needsUpload('A'),true);await a.s.publish();
  assert.equal(await b.s.fastForward('A'),'updated');assert.equal(b.storage.getItem('boardNote'),'明天帶直笛');});
 await test('潔牙勾選：只改潔牙也會上傳，另一台自動跟上',async()=>{const{a,b}=await mergePair();a.storage.setItem('brushChecked',JSON.stringify({date:'2026-11-09',nums:[1,3,5]}));assert.equal(a.s.needsUpload('A'),true);await a.s.publish();
  assert.equal(await b.s.fastForward('A'),'updated');assert.equal(JSON.parse(b.storage.getItem('brushChecked')).nums.length,3);});
 await test('白板等設定：舊基準的裝置保留自己的白板時，之後不會把舊白板蓋回雲端',async()=>{const{a,b}=await mergePair();oldBase(b);b.c.ClassAwareStorage.rawSet('boardNote-A','B 台的舊公告');
  a.storage.setItem('boardNote','A 台的新公告');addPoints(a,'from-a',2);await a.s.publish();
  assert.equal(await b.s.fastForward('A'),'updated');assert.equal(b.storage.getItem('boardNote'),'B 台的舊公告');assert.equal(b.s.needsUpload('A'),false);
  assert.equal(JSON.parse(b.storage.getItem('pointsHistory-A')).some(r=>r.id==='from-a'),true);});
 // 2026-11-11：改版前的同步紀錄＋本機有加扣分項目＋雲端被另一台更新 → 要自動跟上，不可變成衝突
 const legacyBase=env=>{const k='cloudSafetyBase:teacher:A';const b=JSON.parse(env.c.ClassAwareStorage.rawGet(k));delete b.tv;delete b.tracked2;env.c.ClassAwareStorage.rawSet(k,JSON.stringify(b));};
 await test('舊同步紀錄的電腦只多了加扣分項目：不算修改，雲端較新時自動跟上',async()=>{const{a,b}=await mergePair();legacyBase(b);
  b.c.ClassAwareStorage.rawSet('pointsQuickActions-A',JSON.stringify([{reason:'教室這台的項目',points:1}]));assert.equal(b.s.needsUpload('A'),false);
  a.storage.setItem('pointsQuickActions',ITEMS);addPoints(a,'from-a',2);await a.s.publish();
  assert.equal(await b.s.fastForward('A'),'updated');assert.equal(b.syncConflicts.length,0);
  assert.equal(JSON.parse(b.storage.getItem('pointsHistory-A')).some(r=>r.id==='from-a'),true);assert.equal(b.storage.getItem('pointsQuickActions'),ITEMS);});
 await test('舊同步紀錄的電腦真的改過分數：照樣算修改，不會被雲端蓋掉',async()=>{const{a,b}=await mergePair();legacyBase(b);addPoints(b,'from-b',3);
  addPoints(a,'from-a',2);await a.s.publish();assert.equal(b.s.needsUpload('A'),true);assert.equal(await b.s.fastForward('A'),'local-changes');
  assert.equal(JSON.parse(b.storage.getItem('pointsHistory-A')).some(r=>r.id==='from-b'),true);});
 await test('新的同步紀錄帶版本標記（tv），之後只用精確比對',async()=>{const a=setup();await a.s.publish();const b=JSON.parse(a.c.ClassAwareStorage.rawGet('cloudSafetyBase:teacher:A'));assert.equal(b.tv,2);});
 // ── v3.71.1：「存全部班級到雲端」和一般同步走同一套保護，不再直接覆蓋雲端 ──
 const oneClass=env=>env.storage.setItem('classProfiles',JSON.stringify([{id:'A',name:'甲班'}]));
 const cloudOf=async env=>env.s.dataFor((await env.s.read()).values);
 // 清單一定含預設班級，所以用班名找「甲班」那一列
 const classA=results=>results.find(r=>r.name==='甲班');
 await test('存全部班級：這台沒改過、雲端被另一台更新 → 不覆蓋，另一台的紀錄還在，這台也跟上',async()=>{const{a,b}=await mergePair();oneClass(b);
  addPoints(a,'from-a',5);await a.s.publish();
  const results=await b.c.syncAllClassesToCloud(()=>{});assert.equal(classA(results).status,'ok');
  const cloud=await cloudOf(b);assert.equal(cloud.pointsHistory.some(r=>r.id==='from-a'),true);assert.equal(cloud.students[0].points,15);
  assert.equal(JSON.parse(b.storage.getItem('pointsHistory-A')).some(r=>r.id==='from-a'),true);assert.equal(b.syncConflicts.length,0);});
 await test('存全部班級：兩台都有新紀錄 → 自動合併，兩邊都保留',async()=>{const{a,b}=await mergePair();oneClass(b);
  addPoints(a,'from-a',5);await a.s.publish();addPoints(b,'from-b',2);
  const results=await b.c.syncAllClassesToCloud(()=>{});assert.equal(classA(results).status,'ok');
  // 目前開著的班：合併結果先寫進本機並要求重新載入（不在舊畫面上繼續上傳），這時雲端還是另一台的版本，沒有被蓋掉
  assert.equal(classA(results).mergedPending,true);assert.equal(b.c.merged.length,1);
  const local=JSON.parse(b.storage.getItem('pointsHistory-A')).map(r=>r.id);assert.ok(local.includes('from-a'));assert.ok(local.includes('from-b'));
  assert.ok((await cloudOf(b)).pointsHistory.some(r=>r.id==='from-a'));assert.equal(b.s.needsUpload('A'),true);
  // 重新載入後的同步把合併結果傳上去
  assert.equal(await b.s.publish('A',{autoMerge:'quiet'}),true);
  const ids=(await cloudOf(b)).pointsHistory.map(r=>r.id);assert.ok(ids.includes('from-a'));assert.ok(ids.includes('from-b'));});
 await test('存全部班級：這台沒有同步基準、兩邊各自加分 → 補上這台的紀錄，雲端原有的不被蓋掉（v3.74.7）',async()=>{const a=setup();addPoints(a,'from-a',5);await a.s.publish();
  const b=setup(a.db);oneClass(b);addPoints(b,'from-b',2);away(b);const results=await b.c.syncAllClassesToCloud(()=>{});assert.equal(classA(results).status,'ok');
  const ids=(await cloudOf(a)).pointsHistory.map(r=>r.id);assert.ok(ids.includes('from-a'));assert.ok(ids.includes('from-b'));});
 await test('存全部班級：這台沒有同步基準、內容又和雲端不同 → 不覆蓋，回報該班沒有上傳',async()=>{const a=setup();addPoints(a,'from-a',5);await a.s.publish();
  const b=setup(a.db);oneClass(b);addPoints(b,'from-b',2);b.c.students.push({id:2,name:'虛構新生',points:0});b.save();
  const rows=[];const results=await b.c.syncAllClassesToCloud((...args)=>rows.push(args));
  assert.equal(classA(results).status,'fail');assert.match(classA(results).error,/沒有覆蓋/);
  const cloud=await cloudOf(a);assert.equal(cloud.pointsHistory.some(r=>r.id==='from-a'),true);assert.equal(cloud.pointsHistory.some(r=>r.id==='from-b'),false);
  const last=rows[rows.length-1];assert.equal(last[0],results.length,'進度條照完成數走');assert.ok(Number.isInteger(last[6]),'進度回報要帶這班在清單上的列號');assert.equal(last[2],'甲班','目前開著的班最後處理');});
 await test('存全部班級：雲端沒變、這台有新紀錄 → 照常上傳',async()=>{const{a,b}=await mergePair();oneClass(b);addPoints(b,'from-b',2);
  const results=await b.c.syncAllClassesToCloud(()=>{});assert.equal(classA(results).status,'ok');
  assert.equal((await cloudOf(a)).pointsHistory.some(r=>r.id==='from-b'),true);});
 await test('存全部班級：新電腦上這班是空白的、雲端有資料 → 不覆蓋雲端，直接換成雲端版本',async()=>{const a=setup();addPoints(a,'from-a',5);await a.s.publish();
  const b=setup(a.db);oneClass(b);b.c.students=[];b.c.pointsHistory=[];b.c.groups=[];b.save();for(const k of [...b.storage.data.keys()])if(!/^(currentClassId|classProfiles|students-A|groups-A|pointsHistory-A)$/.test(k))b.storage.data.delete(k);
  const cloudToken=(await a.s.read()).token;const results=await b.c.syncAllClassesToCloud(()=>{});assert.equal(classA(results).status,'ok');
  // v3.74.7 起由無基準規則先接住（雲端完整包含這台）：結果相同，雲端沒有被動到
  assert.equal((await a.s.read()).token,cloudToken);assert.equal((await cloudOf(a)).pointsHistory.some(r=>r.id==='from-a'),true);assert.equal(JSON.parse(b.storage.getItem('students-A')).length,1);assert.equal(b.syncConflicts.length,0);});
 await test('存全部班級的程式不再使用直接覆蓋選項，確認文字也和實際行為一致',async()=>{
  const src=fs.readFileSync('js/firebase-sync.js','utf8');const fn=src.slice(src.indexOf('async function syncAllClassesToCloud'),src.indexOf('async function syncPendingClasses'));
  assert.doesNotMatch(fn,/allowRemoteOverwrite:\s*true/);assert.match(fn,/autoMerge:\s*'now'/);
  const ui=fs.readFileSync('js/google-auth-ui.js','utf8');assert.match(ui,/合併不了的班不會被覆蓋/);});
 // ── v3.71.1：本機資料讀不出來的班暫停上傳，避免空白蓋掉雲端 ──
 await test('資料讀不出來的班：不上傳；從雲端取回後恢復同步',async()=>{const{a,b}=await mergePair();
  b.c.LocalDataHold.set('A',['students-A']);b.c.students=[];b.save();
  await assert.rejects(b.s.publish('A'),e=>e.code==='sync-local-corrupt');
  assert.equal((await cloudOf(a)).students.length,1,'雲端的學生還在');
  await b.s.report(Object.assign(Error('x'),{code:'sync-local-corrupt'}),'A',true);assert.equal(b.petErrors.length,0);assert.equal(b.syncConflicts.length,0);
  assert.equal(await b.s.restore(await b.s.read()),true);assert.equal(b.c.LocalDataHold.has('A'),false);
  assert.equal(JSON.parse(b.storage.getItem('students-A')).length,1);assert.equal(await b.s.publish('A'),true);});
 // ───────── v3.72.2：學期封存後，久沒同步的電腦不能把舊紀錄補回雲端 ─────────
 // 情境共通：兩台原本同步；A 做了學期封存（明細清空、分數歸零、成長與金幣轉成期初值）；
 // B 超過 14 天沒同步（共同舊版本已被清理），手上還有整學期舊紀錄和一筆沒上傳的加分。
 const timed=async()=>{const a=setup();a.c.pointsHistory.forEach((r,i)=>r.createdAtMs=Date.parse('2026-09-01T00:00:00Z')+i*1000);a.save();await a.s.publish();const b=setup(a.db);await b.s.restore(await b.s.read());return{a,b,token:(await b.s.read()).token};};
 const prune=(env,token)=>{for(const k of [...env.db.data.keys()])if(k.includes('/syncSnapshots/'+token+'/'))env.db.data.delete(k);};
 const archiveOn=(env,{marker=false,carryXp=14,carryCoins=9}={})=>{const s=env.c.students[0];s.points=0;s.petCarryXp=carryXp;s.petCarryCoins=carryCoins;
  env.c.pointsHistory=marker?[{id:Date.now(),createdAtMs:Date.now(),type:'reset',archived:true,studentId:null,points:0}]:[];env.save();};
 const blockedNoBase=async env=>{const before=['students-A','pointsHistory-A'].map(k=>env.storage.getItem(k));
  const error=await env.s.publish('A',{autoMerge:'quiet'}).catch(e=>e);
  assert.equal(error.code,'sync-conflict','應該停下來請老師比較，實際：'+(error===true?'自動合併並上傳':error.code));assert.equal(error.mergeBlock,'no-base');
  assert.deepEqual(['students-A','pointsHistory-A'].map(k=>env.storage.getItem(k)),before,'這台的資料不動');};
 await test('學期封存後：雲端明細清空，舊電腦不能把整學期紀錄整份蓋回去（舊版會悄悄復原封存）',async()=>{const{a,b,token}=await timed();
  archiveOn(a);await a.s.publish();addPoints(b,'from-b',3);prune(a,token);away(b);
  await blockedNoBase(b);
  const cloud=await cloudOf(a);assert.equal(cloud.pointsHistory.length,0,'封存清掉的明細沒有回到雲端');assert.equal(cloud.students[0].points,0);assert.equal(cloud.students[0].petCarryXp,14,'雲端的期初值沒有被蓋回去');});
 await test('學期封存後：就算期初值沒有變（沒用寵物的班），雲端沒有任何加扣分時也不整份採用這台',async()=>{const{a,b,token}=await timed();
  archiveOn(a,{carryXp:4,carryCoins:2});await a.s.publish();addPoints(b,'from-b',3);prune(a,token);away(b);
  await blockedNoBase(b);assert.equal((await cloudOf(a)).pointsHistory.length,0);});
 await test('學期封存後雲端又加了分：舊電腦的整學期紀錄不會被當成「這台新增的」補上去（舊版分數與金幣重複計算）',async()=>{const{a,b,token}=await timed();
  archiveOn(a);await a.s.publish();addPoints(a,'after-archive',1,1);await a.s.publish();addPoints(b,'from-b',3,3);prune(a,token);away(b);
  await blockedNoBase(b);
  const cloud=await cloudOf(a);assert.deepEqual(Array.from(cloud.pointsHistory.map(r=>r.id)),['after-archive']);assert.equal(cloud.students[0].points,1);});
 await test('新版封存留下的標記：舊電腦看得出雲端封存過，一樣停下來',async()=>{const{a,b,token}=await timed();
  archiveOn(a,{marker:true,carryXp:4,carryCoins:2});await a.s.publish();addPoints(b,'from-b',3);prune(a,token);away(b);
  await blockedNoBase(b);const cloud=await cloudOf(a);assert.equal(cloud.pointsHistory.length,1);assert.equal(cloud.pointsHistory[0].archived,true);});
 await test('雲端少掉的是「舊紀錄」（不是還沒收到新紀錄）：不當成舊版本',async()=>{const{a,b,token}=await timed();
  a.c.pointsHistory=a.c.pointsHistory.filter(r=>r.id!=='earn');a.save();await a.s.publish();addPoints(b,'from-b',3);prune(a,token);away(b);
  await blockedNoBase(b);assert.ok(!(await cloudOf(a)).pointsHistory.some(r=>r.id==='earn'));});
 await test('沒有封存的正常情況不受影響：雲端只是比較舊，這台多的紀錄都比共有的新 → 照舊採用這台',async()=>{const{a,b,token}=await timed();
  a.c.students[0].name='雲端改名';a.save();await a.s.publish();addPoints(b,'from-b',3);prune(a,token);away(b);
  assert.equal(await b.s.publish('A',{autoMerge:'quiet'}),true);const cloud=await cloudOf(a);assert.ok(cloud.pointsHistory.some(r=>r.id==='from-b'));assert.equal(cloud.students[0].points,13);});
 await test('remoteLooksCleared：各種情況的判斷',()=>{const M=setup().c.CloudMerge;const pack=(students,history)=>({students:JSON.stringify(students),pointsHistory:JSON.stringify(history)});
  const stu=(xp=0,coins=0)=>[{id:1,petCarryXp:xp,petCarryCoins:coins}],rec=(id,t)=>({id,createdAtMs:t,studentId:1,points:1});
  assert.equal(M.remoteLooksCleared(pack(stu(),[rec('a',1),rec('b',2),rec('c',3)]),pack(stu(),[rec('a',1),rec('b',2)])),false,'雲端只是少了最新一筆');
  assert.equal(M.remoteLooksCleared(pack(stu(),[rec('a',1)]),pack(stu(),[rec('a',1)])),false,'兩邊一樣');
  assert.equal(M.remoteLooksCleared(pack(stu(),[]),pack(stu(),[])),false,'兩邊都沒有紀錄');
  assert.equal(M.remoteLooksCleared(pack(stu(),[rec('a',1)]),pack(stu(),[])),true,'雲端一筆都沒有');
  assert.equal(M.remoteLooksCleared(pack(stu(),[rec('a',1),rec('b',2),rec('c',3)]),pack(stu(),[rec('c',3)])),true,'雲端少的是舊紀錄');
  assert.equal(M.remoteLooksCleared(pack(stu(5,0),[rec('a',1)]),pack(stu(9,0),[rec('a',1)])),true,'期初值不同');
  assert.equal(M.remoteLooksCleared({students:'[]',pointsHistory:'{"x":1}'},pack(stu(),[])),true,'格式看不懂時當成有疑慮');});

 // ───────── v3.72.2：合併到別台的內容後先重新載入、再上傳 ─────────
 await test('目前開著的班合併後：不在舊畫面上繼續上傳，先要求重新載入；這段期間舊資料沒有機會寫回去',async()=>{const{a,b}=await mergePair();
  addPoints(a,'from-a',2);await a.s.publish();addPoints(b,'from-b',3);
  // 舊版：合併結果寫進本機後還要花幾秒上傳，這時畫面上的舊資料寫回去，另一台的 2 分就從學生分數消失
  let staged=false;b.db.afterStage=()=>{staged=true;};
  const error=await b.s.publish('A',{autoMerge:'now'}).catch(e=>e);
  assert.equal(error.code,'sync-merge-deferred');assert.equal(error.reloading,true);
  assert.equal(staged,false,'還沒重新載入之前不上傳');assert.equal(b.c.merged.length,1,'已要求重新載入');
  assert.equal(JSON.parse(b.storage.getItem('students-A'))[0].points,15,'本機已經是合併後的內容');
  assert.equal((await cloudOf(a)).students[0].points,12,'雲端還是另一台的版本，沒有被動到');
  assert.equal(b.s.needsUpload('A'),true,'合併後的內容仍待上傳');assert.equal(b.syncConflicts.length,0);
  await b.s.report(error,'A',false);assert.equal(b.syncConflicts.length,0,'不算衝突，不通知');
  // 重新載入：畫面從本機重新讀資料，接著的同步把合併結果傳上去
  b.c.students=JSON.parse(b.storage.getItem('students-A'));b.c.pointsHistory=JSON.parse(b.storage.getItem('pointsHistory-A'));
  assert.equal(await b.s.publish('A',{autoMerge:'quiet'}),true);
  const cloud=await cloudOf(a);assert.equal(cloud.students[0].points,15);assert.ok(cloud.pointsHistory.some(r=>r.id==='from-a')&&cloud.pointsHistory.some(r=>r.id==='from-b'));
  assert.equal(b.s.status('A'),'synced');assert.equal(b.c.merged.length,1,'不會再重新載入一次');});
 await test('背景合併其他班（不是畫面上這一班）照舊直接上傳，不重新載入',async()=>{const{a,b}=await mergePair();
  addPoints(a,'from-a',2);await a.s.publish();addPoints(b,'from-b',3);away(b);
  assert.equal(await b.s.publish('A',{autoMerge:'quiet'}),true);assert.equal(b.c.merged.length,0);assert.equal((await cloudOf(a)).students[0].points,15);});
 await test('從雲端取回單一班級後會重新載入（公告、考試、座位表等也要從取回的資料啟動）',()=>{
  const src=fs.readFileSync('js/firebase-sync.js','utf8');const fn=src.slice(src.indexOf('async function loadFromCloudData('),src.indexOf('async function loadFromCloud()'));
  assert.match(fn,/location\.reload\(\)/);assert.ok(fn.indexOf('CloudSafety.restore')<fn.indexOf('location.reload()'));});
 // v3.74.7：這台從來沒有同步基準（同步版本機制上線前就分岔的教室電腦），以前每天停車、老師不選就永遠上傳不了
 const dropBase=env=>{const k='cloudSafetyBase:teacher:A';assert.ok(env.storage.getItem(k),'測試前應該有同步基準');env.storage.removeItem(k);};
 await test('從來沒有同步基準、本機紀錄完整包含雲端：採用本機並留下雲端副本，之後有基準',async()=>{const{b}=await mergePair();addPoints(b,'from-b',3);dropBase(b);
  let saved;const put=b.c.LocalRecovery.put;b.c.LocalRecovery.put=async(key,value)=>{if(key.startsWith('no-base:'))saved=value;return put(key,value);};
  assert.equal(await syncNow(b),true);const cloud=await cloudOf(b);assert.equal(cloud.pointsHistory.some(r=>r.id==='from-b'),true);assert.equal(saved.replaced,'cloud');
  assert.ok(b.storage.getItem('cloudSafetyBase:teacher:A'),'合併後記住新的同步基準');assert.equal(b.s.status('A'),'synced');});
 await test('從來沒有同步基準、兩邊各自加分：以雲端為主補上這台的紀錄',async()=>{const{a,b}=await mergePair();addPoints(a,'from-a',2);await a.s.publish();addPoints(b,'from-b',3);dropBase(b);
  assert.equal(await syncNow(b),true);const cloud=await cloudOf(a);
  assert.equal(cloud.pointsHistory.filter(r=>/^from-/.test(r.id)).map(r=>r.id).sort().join(),'from-a,from-b');assert.equal(cloud.students[0].points,15);});
 await test('從來沒有同步基準、這台多了雲端沒有的學生：照舊停車，不即時通知，事件寫明卡點',async()=>{const{a,b}=await mergePair();addPoints(a,'from-a',2);await a.s.publish();addPoints(b,'from-b',3);b.c.students.push({id:2,name:'虛構新生',points:0});b.save();dropBase(b);
  const before=b.storage.getItem('pointsHistory-A');const error=await syncNow(b).catch(e=>e);assert.equal(error.code,'sync-conflict');assert.equal(error.mergeBlock,'no-base');assert.equal(error.source,'unverified-divergence');assert.equal(error.notify,false);
  assert.equal(b.storage.getItem('pointsHistory-A'),before);await b.s.report(error,'A',true);assert.match(b.syncConflicts.at(-1)[1].context,/無法自動合併：no-base/);});
 await test('從來沒有同步基準、學期封存等其他流程：照舊停車，不自動合併',async()=>{const{b}=await mergePair();addPoints(b,'from-b',3);dropBase(b);
  await assert.rejects(b.s.publish('A'),e=>e.code==='sync-conflict');});
 console.log(passed+' safety checks passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
