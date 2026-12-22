// Local-only adapter for the subset of Firebase used by TRACK.
// No access control or network service. Use fictional data only.
const key = 'track.demo.v1';
const accountKey = key + '.account';
const roles = ['admin','student'];
export const initializeApp = () => ({});
export const getFirestore = () => ({path:''});
export class GoogleAuthProvider { setCustomParameters() {} }
const userFor = role => roles.includes(role) ? {
  uid:'demo-'+role, email:role+'@example.test', displayName:'Demo '+role,
  emailVerified:true, photoURL:'', providerData:[{providerId:'password'}],
  getIdToken:async ()=>'demo-'+role,
  getIdTokenResult:async ()=>({claims:{email:role+'@example.test',email_verified:true}}),
  reload:async ()=>{}
} : null;
const auth = {currentUser:userFor(sessionStorage.getItem(accountKey))};
export const getAuth = () => auth;
const observers = new Set();
export function onAuthStateChanged(_,fn) {
  observers.add(fn);
  queueMicrotask(()=>fn(auth.currentUser));
  return ()=>observers.delete(fn);
}
function select(role) {
  auth.currentUser=userFor(role);
  if(role) sessionStorage.setItem(accountKey,role);
  else sessionStorage.removeItem(accountKey);
  for(const fn of observers) fn(auth.currentUser);
  return {user:auth.currentUser};
}
export const signOut = async ()=>select(null);
export async function signInWithEmailAndPassword(_,email,password) {
  const role=roles.find(r=>email.toLowerCase()===r+'@example.test');
  if(!role || password!=='TrackDemo1!') throw Error('Use a sample account and demo password.');
  return select(role);
}
export const browserLocalPersistence={},browserSessionPersistence={};
export const setPersistence=async ()=>{};
async function offline(){throw Error('Only the two sample accounts are available in demo mode.');}
export {offline as signInWithPopup,offline as sendPasswordResetEmail,
 offline as sendEmailVerification,offline as createUserWithEmailAndPassword};
export async function updateProfile(user,data){Object.assign(user,data);}

function seed(){
  const records={'admins/demo-admin':{uid:'demo-admin'}};
  for(const role of roles){
    const {uid,displayName,email}=userFor(role);
    records['users/'+uid]={uid,displayName,email,role,college:'Demo College',course:'MCA',
      age:21,duration:'1st year',profileCompleted:true,adminProfileCompleted:true,sportsPlayed:['Chess']};
  }
  const date=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
  for(const [i,sportName] of ['Chess','Football'].entries()){
    const id='festival_sport'+i;
    records['posts/'+id]={id,title:'College Sports Day',sportName,authorUid:'demo-admin',
      authorName:'Demo admin',visibility:'public',eventDate:date,eventTime:'10:00',endTime:'16:00',
      venue:'Campus',description:'Choose a sport to join.',criteria:'All students',
      participationType:i?'team':'individual',eventStatus:'Upcoming',createdAt:Date.now()};
    if(i) for(const name of ['Blue','Red']) records['posts/'+id+'/teams/'+name]={
      id:name,name,postId:id,maxCapacity:11,enrolledCount:0,visibility:'public'};
  }
  return records;
}
if(!localStorage.getItem(key)) localStorage.setItem(key,JSON.stringify(seed()));
const read=()=>JSON.parse(localStorage.getItem(key)||'{}');
export const serverTimestamp=()=>Date.now();
export function doc(base,...parts){
  const path=[base.path,...parts].filter(Boolean).join('/');
  return {path,id:path.split('/').at(-1)};
}
export const collection=(...args)=>({...doc(...args),many:true});
export const where=(field,op,value)=>{
  if(op!=='==') throw Error('Demo only supports equality');
  return row=>row[field]===value;
};
export const query=(ref,...filters)=>({...ref,filters});
function snapshot(ref,records){
  if(!ref.many) return {ref,id:ref.id,exists:()=>Object.hasOwn(records,ref.path),
    data:()=>records[ref.path],metadata:{fromCache:false,hasPendingWrites:false}};
  const docs=[];
  for(const path of Object.keys(records)){
    if(path.slice(0,path.lastIndexOf('/'))!==ref.path) continue;
    if(ref.filters?.some(f=>!f(records[path]))) continue;
    docs.push(snapshot(doc({path}),records));
  }
  return {docs,size:docs.length,empty:!docs.length,forEach:fn=>docs.forEach(fn)};
}
export const getDoc=async ref=>snapshot(ref,read());
export const getDocs=getDoc,getDocFromServer=getDoc;
const listeners=new Set();
function notify(){
  const records=read();
  for(const fn of [...listeners]) fn(records);
}
window.addEventListener('storage',e=>{if(e.key===key)notify()});
export function onSnapshot(ref,fn){
  let last;
  const refresh=records=>{
    const result=snapshot(ref,records);
    const value=JSON.stringify(ref.many?result.docs.map(d=>[d.id,d.data()]):[result.data()]);
    if(value!==last){last=value;fn(result);}
  };
  listeners.add(refresh);
  queueMicrotask(()=>{if(listeners.has(refresh))refresh(read())});
  return ()=>listeners.delete(refresh);
}
function writer(records){
  return {
    get:async ref=>snapshot(ref,records),
    set(ref,value,options){records[ref.path]=options?.merge?{...records[ref.path],...value}:value;},
    update(ref,value){
      if(!Object.hasOwn(records,ref.path))throw Error('Missing demo record');
      records[ref.path]={...records[ref.path],...value};
    },
    delete(ref){delete records[ref.path];}
  };
}
export function runTransaction(_,fn){
  return navigator.locks.request(key,async ()=>{
    const records=read();
    const result=await fn(writer(records));
    localStorage.setItem(key,JSON.stringify(records));
    queueMicrotask(notify);
    return result;
  });
}
export function writeBatch(){
  const actions=[];
  const batch={commit:()=>runTransaction(null,tx=>{for(const action of actions)action(tx)})};
  for(const op of ['set','update','delete']) batch[op]=(...args)=>actions.push(tx=>tx[op](...args));
  return batch;
}
export const setDoc=(...args)=>runTransaction(null,tx=>tx.set(...args));
export const updateDoc=(...args)=>runTransaction(null,tx=>tx.update(...args));
export const deleteDoc=ref=>runTransaction(null,tx=>tx.delete(ref));
