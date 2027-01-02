// ── Constants ──────────────────────────────────────────────
// ── Staff code: the parts only an administrator or moderator uses are in js/staff.js, loaded once after sign-in ──
let staffChunk=null;
function staffReady(){ return staffChunk||(staffChunk=new Promise((ok,fail)=>{ const s=document.createElement('script'); s.src='/js/staff.js'; s.onload=ok; s.onerror=()=>{ staffChunk=null; fail(new Error('The staff tools did not load. Check your connection and try again.')); }; document.head.appendChild(s); })); }
function syncAuto(...a){ return staffReady().then(() => syncAuto(...a)); }
function loadFair(...a){ return staffReady().then(() => loadFair(...a)); }
function openTidy(...a){ return staffReady().then(() => openTidy(...a)); }
function backupVerify(...a){ return staffReady().then(() => backupVerify(...a)); }
function backupRestoreTest(...a){ return staffReady().then(() => backupRestoreTest(...a)); }
function backupNow(...a){ return staffReady().then(() => backupNow(...a)); }
function backupDownload(...a){ return staffReady().then(() => backupDownload(...a)); }
function openAdmin(...a){ return staffReady().then(() => openAdmin(...a)); }
function closeAdmin(...a){ return staffReady().then(() => closeAdmin(...a)); }
function historyDownload(...a){ return staffReady().then(() => historyDownload(...a)); }
function selfCheck(...a){ return staffReady().then(() => selfCheck(...a)); }
function loadHealth(...a){ return staffReady().then(() => loadHealth(...a)); }

const CAT_COLOR = {"A+":"#FFD700",A:"#F87171",B:"#3B82F6",C:"#10B981",D:"#A78BFA"};
const ZRA_COLOR = {Diamond:"#00D4FF",Ruby:"#F87171",Emerald:"#10B981",Sapphire:"#3B82F6",Amethyst:"#A78BFA",Platinum:"#E2E8F0",Gold:"#FBBF24",Silver:"#9CA3AF",Bronze:"#B45309",Copper:"#92400E"};
const PH_EMOJI  = {climber:"🏔️",sprinter:"⚡",puncheur:"🥊","all-rounder":"⭐","time-trialist":"⏱️",pursuiter:"🎯"};
const ZRA_RANK  = {Diamond:1,Ruby:2,Emerald:3,Sapphire:4,Amethyst:5,Platinum:6,Gold:7,Silver:8,Bronze:9,Copper:10};
const CAT_RANK  = {"A+":1,A:2,B:3,C:4,D:5};
const SERIES = [
  {id:'ladder', name:'Ladder League',        emoji:'🏅', max:30, desc:'Weekly handicap racing · Tuesdays · all categories welcome'},
  {id:'zrl',    name:'Zwift Racing League',  emoji:'🏆', max:24, desc:'ZRL Team Series · divisional racing · season format'},
  {id:'dirt',   name:'Dirt Race Series',     emoji:'🚵', max:20, desc:'Gravel & off-road racing · mixed terrain events'},
  {id:'herd',   name:'Herd Spring Series',   emoji:'🌱', max:30, desc:'Community race series · spring season · all welcome'},
];
const toFlag = cc=>(cc||"").toUpperCase().replace(/./g,c=>String.fromCodePoint(127397+c.charCodeAt()));
const catB   = cat=>{const c=CAT_COLOR[cat]||"#888";return`<span class="cat" style="background:${c}22;color:${c};border:1px solid ${c}44">${cat}</span>`;};
const phClean= v=>(v||"all-rounder").toLowerCase().replace(/\s+/g,"-");
// The club roster gives each rider's five phenotype scores but not always the named type: take the strongest score. No scores: say nothing rather than call everyone an all-rounder.
const PH_KEYS={sprinter:'sprinter',puncheur:'puncheur',pursuiter:'pursuiter',climber:'climber',tt:'time-trialist'};
function phFrom(p){ if(!p) return ''; if(p.value) return phClean(p.value); const e=Object.entries(p.scores||{}).filter(([k,v])=>PH_KEYS[k]&&Number(v)>0).sort((a,b)=>b[1]-a[1]); return e.length?PH_KEYS[e[0][0]]:''; }
const ccClean= cc=>(cc||"gb").split("-")[0];
const fmt    = n=>n?.toLocaleString()||"—";

// ── Storage ────────────────────────────────────────────────
const save=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch{}};
const load=k=>{try{return JSON.parse(localStorage.getItem(k))}catch{return null}};

// ── State ──────────────────────────────────────────────────
let role=sessionStorage.getItem('role');
// Staff logins last 12 hours. When one has run out the server answers "Please log in again"; say so and go back to the login
// screen, instead of leaving admin buttons on screen that no longer work.
(function(){
  const realFetch=window.fetch.bind(window);
  window.fetch=async function(...args){
    const res=await realFetch(...args);
    if(res.status===401&&(role==='admin'||role==='mod')&&!window.__staffExpiring){
      let msg=''; try{ msg=(await res.clone().json()).error||''; }catch(e){ /* not JSON */ }
      if(/log in again/i.test(msg)){
        window.__staffExpiring=true;
        try{ sessionStorage.clear(); sessionStorage.setItem('expired','1'); }catch(e){ /* storage unavailable */ }
        location.reload();
      }
    }
    return res;
  };
})();
let memberRider=JSON.parse(sessionStorage.getItem('memberRider')||'null');
let riders=[];
let rosterLoading=false, rosterError='', rosterMeta=null;
let wpOnly=[];   // member records in WordPress with no one on the Zwift club roster (associates who have not joined the club, for one): shown in Members only
let allSignups={ttt:[],ladder:[],zrl:[],dirt:[],herd:[]};
let lockedSeries={};
localStorage.removeItem('cg_member_state');
let affiliationLog = JSON.parse(localStorage.getItem('cg_aff') || '{}');
localStorage.removeItem('cg_ri');
let zwiftEventRides = [];
let rides=[];
let rsvps={};
let sharedError='';
let mPage=1,mActive=false,rsvpId=null;
let activeSeries='ladder';
let mSort={col:'velo',dir:'desc'};
let rSort={col:'velo',dir:'desc'};
let liveResults = [];

function setZRA(color, msg) {
  const dot = document.getElementById('zra-dot');
  const text = document.getElementById('zra-msg');
  if (dot) dot.style.background = color;
  if (text) text.textContent = msg;
}

function setRosterLoginStatus(message, color='#8b95a5') {
  const el=document.getElementById('roster-login-status');
  if(el){el.textContent=message;el.style.color=color;}
}

// ── API Bridge to WordPress ──────────────────────────────
const WP_URL = 'https://cryogen.team/wp-json/cryogen/v1';

// Member edits go through our server, which holds the WordPress login.
async function saveMember(id, changes) {
  let res, d;
  try {
    res = await fetch('/api/members/' + encodeURIComponent(id), { method: 'POST', headers: tttHeaders(), body: JSON.stringify(changes) });
    d = await res.json();
  } catch (e) { alert('Could not reach the server. Please try again.'); return false; }
  if (!res.ok) { alert('Not saved: ' + (d.error || ('HTTP ' + res.status))); return false; }
  const r = riders.find(x => x.id === id);
  if (r) applyMemberRecord(r, d.member || {});
  renderMembers();
  return true;
}
function applyMemberRecord(r, m) {
  if (m.tier) r.tier = m.tier;
  if (m.status) { r.status = m.status; r.active = m.status === 'active'; }
  for (const k of ['discord', 'fb', 'zp']) if (m['offboard_' + k] !== undefined) r['ob_' + k] = String(m['offboard_' + k]) === '1';
}

// ── Escaping (shared data is shown to other people) ─────────
const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const safeUrl=u=>/^https?:\/\//i.test(u||'')?esc(u):'';

// ── Shared data (sign-ups, locks, rides, RSVPs) ─────────────
function applyShared(d){
  allSignups=d.signups||{ttt:[],ladder:[],zrl:[],dirt:[],herd:[]};
  lockedSeries=d.locks||{};
  rides=d.rides||[];
  rsvps=d.rsvps||{};
  sharedError='';
}
async function loadShared(){
  try{
    const res=await fetch('/api/state',{headers:tttHeaders()});
    const d=await res.json();
    if(!res.ok) throw new Error(d.error||('HTTP '+res.status));
    applyShared(d);
  }catch(e){ sharedError='Shared sign-ups and RSVPs could not be loaded: '+e.message; }
  renderAll();
}
async function sharedWrite(path,payload){
  const headers={'Content-Type':'application/json'};
  const token=sessionStorage.getItem('token');
  if(token) headers['Authorization']='Bearer '+token;
  let res,d;
  try{
    res=await fetch(path,{method:'POST',headers,body:JSON.stringify(payload||{})});
    d=await res.json();
  }catch(e){ alert('Could not reach the server. Please try again.'); return false; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return false; }
  applyShared(d);
  renderAll();
  return true;
}

// ── Login ──────────────────────────────────────────────────
function loginStep(type){
  if(type==='member'&&document.getElementById('guest-btn').style.display==='none') return;   // finding yourself by name is off when sign-in is required
  document.getElementById('login-step1').style.display='none';
  document.getElementById('login-step2').style.display='block';
  ['owner','admin','mod','user','member','auth'].forEach(t=>document.getElementById('login-form-'+t).style.display='none');
  document.getElementById('login-form-'+type).style.display='block';
  setTimeout(()=>{ const el=document.getElementById(type==='owner'?'owner-pw':type==='admin'?'admin-pw':type==='mod'?'mod-pw':type==='user'?'user-name':'member-search'); if(el)el.focus(); },50);
}
function backToStep1(){document.getElementById('login-step1').style.display='block';document.getElementById('login-step2').style.display='none';document.getElementById('login-err').style.display='none';}
function showLoginErr(msg){const el=document.getElementById('login-err');el.textContent=msg;el.style.display='block';}
// Login requests. A dropped connection (common on a phone moving between Wi-Fi and mobile data) is retried once before giving up, and the message says what to check.
async function loginFetch(body){
  const go=()=>fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,trust:window.Stay&&Stay.trust()})});
  try{ return await go(); }
  catch(e){ await new Promise(r=>setTimeout(r,1200)); return go(); }
}
const loginNetErr=()=>navigator.onLine===false?'You appear to be offline. Check your Wi-Fi or mobile data and try again.':'Could not reach the login server. Check your connection and try again; if it keeps happening, close and reopen the app.';
async function doRoleLogin(role, inputId){
  const password=document.getElementById(inputId).value;
  let res;
  try{
    res=await loginFetch({role,password});
  }catch(e){showLoginErr(loginNetErr());return;}
  if(res.ok){const d=await res.json();authGate(d,d2=>{sessionStorage.setItem('token',d2.token);sessionStorage.setItem('justSignedIn','1');launchApp(role);});}
  else if(res.status===401){showLoginErr('Incorrect password.');}
  else if(res.status===403){ let m='That password is switched off.'; try{ m=(await res.json()).error||m; }catch(e){} showLoginErr(m); }
  else{showLoginErr('Login is unavailable right now. Please try again later.');}
}
async function doUserLogin(){
  const username=document.getElementById('user-name').value.trim(), password=document.getElementById('user-pw').value;
  if(!username||!password){ showLoginErr('Enter your username and password.'); return; }
  let res; try{ res=await loginFetch({ username, password }); }catch(e){ showLoginErr(loginNetErr()); return; }
  if(res.ok){ const d=await res.json(); authGate(d,d2=>{ sessionStorage.setItem('token',d2.token); sessionStorage.setItem('justSignedIn','1'); sessionStorage.removeItem('owner'); try{ localStorage.setItem('cgStaffName',d2.name||d.name); }catch(e){} launchApp(d2.role||d.role); }); }
  else if(res.status===401) showLoginErr('Incorrect username or password.');
  else if(res.status===429) showLoginErr('Too many wrong attempts from this connection. Try again in 15 minutes.');
  else showLoginErr('Login is unavailable right now. Please try again later.');
}
async function doOwnerLogin(){
  const password=document.getElementById('owner-pw').value; let res;
  try{ res=await loginFetch({role:'owner',password}); }catch(e){ showLoginErr(loginNetErr()); return; }
  if(res.ok){ const d=await res.json(); authGate(d,d2=>{ sessionStorage.setItem('token',d2.token); sessionStorage.setItem('justSignedIn','1'); sessionStorage.setItem('owner','1'); launchApp('admin'); }); }
  else if(res.status===401) showLoginErr('Incorrect password.');
  else if(res.status===503) showLoginErr('Owner login is not set up yet: add OWNER_PASSWORD in Hostinger.');
  else showLoginErr('Login is unavailable right now. Please try again later.');
}
function isOwner(){ return role==='admin' && sessionStorage.getItem('owner')==='1'; }
function doAdminLogin(){sessionStorage.removeItem('owner');doRoleLogin('admin','admin-pw');}
function doModLogin(){ sessionStorage.removeItem('owner'); doRoleLogin('mod','mod-pw');}
function doMemberLogin(){
  const q=document.getElementById('member-search').value.trim();
  if(!q){showLoginErr('Please enter your name or Zwift ID.');return;}
  if(!riders.length){showLoginErr(rosterLoading?'The live club roster is still loading. Please wait and try again.':`The live club roster is unavailable${rosterError?': '+rosterError:''}. Please retry the load.`);return;}
  const matches=riders.filter(r=>r.name.toLowerCase().includes(q.toLowerCase())||r.id.toString()===q);
  if(matches.length===1){
    sessionStorage.setItem('memberRider',JSON.stringify(matches[0]));
    memberRider=matches[0];
    launchApp('member');
  } else if(matches.length>1){
    document.getElementById('member-results').innerHTML=`<div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Multiple matches — click to select:</div>`+
    matches.slice(0,6).map(r=>`<button onclick="selectMember(${r.id})" style="display:block;width:100%;text-align:left;padding:8px 12px;margin-bottom:6px;background:rgba(var(--accent-rgb),0.08);border:1px solid rgba(var(--accent-rgb),0.2);border-radius:8px;color:white;font-size:13px">${toFlag(r.cc)} ${esc(r.name)} · ${catB(r.cat)} · vELO ${r.velo}</button>`).join('');
  } else {
    showLoginErr('Rider not found. Try a different name or your Zwift ID number. Live data may still be loading.');
  }
}
function selectMember(id){
  const r=riders.find(x=>x.id===id);
  if(r){sessionStorage.setItem('memberRider',JSON.stringify(r));memberRider=r;launchApp('member');}
}

// ── Time zone preference: show times in the viewer's own zone (their device's, or one they pick), optionally with UTC beside it ──
let tzPref=(()=>{ try{ return localStorage.getItem('cgTz')||'device'; }catch(e){ return 'device'; } })();
let tzAlso=(()=>{ try{ return localStorage.getItem('cgTzUtc')==='1'; }catch(e){ return false; } })();
const tzDevice=()=>{ try{ return Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'; }catch(e){ return 'UTC'; } };
const tzValid=z=>{ try{ new Intl.DateTimeFormat('en-GB',{timeZone:z}); return true; }catch(e){ return false; } };
const tzZone=()=>{ const z=tzPref==='device'?tzDevice():tzPref; return tzValid(z)?z:'UTC'; };
const tzShort=(ms)=>{ try{ return new Intl.DateTimeFormat('en-GB',{timeZone:tzZone(),timeZoneName:'short'}).formatToParts(new Date(ms||Date.now())).find(p=>p.type==='timeZoneName').value; }catch(e){ return 'UTC'; } };
const tzLabel=()=>tzShort();
// " · 18:00 UTC" after a time shown in another zone, when the viewer asked for UTC as well. `bare` is for a column that holds just the time.
function tzUtcSuffix(ms,bare){ if(!tzAlso||tzZone()==='UTC'||!Number.isFinite(ms)) return ''; const t=new Date(ms).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'UTC'}); return bare?' ('+t+'Z)':' · '+t+' UTC'; }
// A league's fixed "Tue 18:00 UTC" shown in the viewer's zone, for the next time it comes round (so summer and winter time are right).
function slotLocal(slot){
  const m=/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+(\d\d):(\d\d)\s+UTC\b(.*)$/i.exec(String(slot||'')); if(!m||(tzZone()==='UTC'&&true)) return String(slot||'');
  const dow=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(m[1][0].toUpperCase()+m[1].slice(1).toLowerCase()), now=new Date();
  let t=Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate(),+m[2],+m[3]); t+=((dow-new Date(t).getUTCDay()+7)%7)*86400000; if(t<Date.now()-3600000) t+=7*86400000;
  const local=new Date(t).toLocaleString('en-GB',{timeZone:tzZone(),weekday:'short',hour:'2-digit',minute:'2-digit'});
  return local+' '+tzShort(t)+(tzAlso?' ('+m[1]+' '+m[2]+':'+m[3]+' UTC)':'')+(m[4]||'');
}
function tzZones(){ let list=[]; try{ list=Intl.supportedValuesOf('timeZone'); }catch(e){} if(!list.length) list=['Europe/London','Europe/Dublin','Europe/Paris','Europe/Berlin','Europe/Madrid','Europe/Athens','Europe/Moscow','America/New_York','America/Chicago','America/Denver','America/Los_Angeles','America/Sao_Paulo','Asia/Dubai','Asia/Kolkata','Asia/Singapore','Asia/Tokyo','Australia/Perth','Australia/Sydney','Pacific/Auckland']; return list.includes('UTC')?list:['UTC',...list]; }
function openTz(){
  let m=document.getElementById('tzModal');
  if(!m){ m=document.createElement('div'); m.id='tzModal'; m.className='modal-bg'; m.onclick=e=>{ if(e.target===m) closeTz(); }; document.body.appendChild(m); }
  const dev=tzDevice(), list=tzZones(), cur=tzPref==='device'?'':tzPref;
  m.innerHTML=`<div class="modal"><div class="modal-head"><span>🕒 Time zone</span><button onclick="closeTz()" aria-label="Close" style="background:none;border:none;color:#9ca3af;font-size:22px;padding:0 4px;cursor:pointer">×</button></div><div class="modal-body">
    <div style="font-size:13px;color:#9ca3af;margin-bottom:12px">Race and ride times are shown in this time zone. League race times are fixed in UTC, so they are converted for you.</div>
    <label style="display:flex;gap:8px;align-items:flex-start;font-size:14px;margin-bottom:10px;cursor:pointer"><input type="radio" name="tz-mode" value="device" ${tzPref==='device'?'checked':''} onchange="tzModeChange()"/><span>Use my device's time zone<br><span style="font-size:12px;color:#8b95a5">${esc(dev)} · ${esc(tzShortFor(dev))} now</span></span></label>
    <label style="display:flex;gap:8px;align-items:flex-start;font-size:14px;margin-bottom:6px;cursor:pointer"><input type="radio" name="tz-mode" value="pick" ${tzPref!=='device'?'checked':''} onchange="tzModeChange()"/><span>Choose a time zone</span></label>
    <input id="tz-pick" list="tz-list" class="inp" placeholder="Start typing a city or region, e.g. Europe/London, UTC" value="${esc(cur)}" ${tzPref==='device'?'disabled':''} style="margin:0 0 4px 24px;width:calc(100% - 24px)"/><datalist id="tz-list">${list.map(z=>`<option value="${esc(z)}"></option>`).join('')}</datalist>
    <label style="display:flex;gap:8px;align-items:center;font-size:14px;margin:14px 0;cursor:pointer"><input type="checkbox" id="tz-utc" ${tzAlso?'checked':''}/> Also show UTC next to my times</label>
    <div id="tz-msg" style="font-size:12px;color:#f87171;min-height:16px"></div>
    <div style="display:flex;gap:8px"><button class="btn-cyan" style="width:auto;padding:8px 20px" onclick="tzSave()">Save</button><button onclick="closeTz()" style="padding:8px 16px;font-size:13px;border-radius:8px;cursor:pointer;background:none;color:#9ca3af;border:1px solid rgba(255,255,255,0.15)">Cancel</button></div></div></div>`;
  m.style.display='flex';
}
const tzShortFor=z=>{ try{ return new Intl.DateTimeFormat('en-GB',{timeZone:z,timeZoneName:'short'}).formatToParts(new Date()).find(p=>p.type==='timeZoneName').value; }catch(e){ return ''; } };
function closeTz(){ const m=document.getElementById('tzModal'); if(m) m.style.display='none'; }
function tzModeChange(){ const pick=document.querySelector('input[name="tz-mode"]:checked').value==='pick'; const el=document.getElementById('tz-pick'); el.disabled=!pick; if(pick) el.focus(); }
async function tzSave(){
  const mode=document.querySelector('input[name="tz-mode"]:checked').value, z=document.getElementById('tz-pick').value.trim();
  if(mode==='pick'&&!tzValid(z)){ document.getElementById('tz-msg').textContent='That is not a time zone name. Pick one from the list, such as Europe/London or America/New_York.'; return; }
  tzPref=mode==='pick'?z:'device'; tzAlso=document.getElementById('tz-utc').checked;
  try{ localStorage.setItem('cgTz',tzPref); localStorage.setItem('cgTzUtc',tzAlso?'1':'0'); }catch(e){}
  if(role==='member'){ try{ await fetch('/api/me/tz',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ zone:tzPref, alsoUtc:tzAlso })}); }catch(e){} }   // follows the rider to their other devices
  closeTz(); tzRefresh();
}
function tzRefresh(){ const b=document.getElementById('tz-btn'); if(b) b.textContent='🕒 '+(tzPref==='device'?tzShort():tzShort())+(tzAlso&&tzZone()!=='UTC'?' + UTC':''); try{ renderAll(); }catch(e){} try{ if(typeof loadMyWeek==='function'&&role==='member') renderMyWeek(); }catch(e){} for(const f of ['renderWeek','renderZrl2','renderLadder','renderDrs','renderCover','renderRides','renderComms']){ try{ if(typeof window[f]==='function') window[f](); }catch(e){} } }
// A signed-in rider's saved choice (kept on the server) replaces this device's.
async function tzLoadMine(){
  try{ const r=await fetch('/api/me/tz',{headers:tttHeaders()}); if(!r.ok) return; const d=await r.json(); if(!d.zone) return;
    tzPref=d.zone; tzAlso=!!d.alsoUtc; try{ localStorage.setItem('cgTz',tzPref); localStorage.setItem('cgTzUtc',tzAlso?'1':'0'); }catch(e){} tzRefresh(); }catch(e){}
}
function launchApp(r){
  setTimeout(()=>{ installBtnRefresh(); if(window.QuickFind) QuickFind.refresh(); },0);
  if(window.Stay&&['admin','mod','member'].includes(r)&&sessionStorage.getItem('justSignedIn')==='1'&&!sessionStorage.removeItem('justSignedIn')) setTimeout(()=>Stay.offer(sessionStorage.getItem('token'),{role:r,owner:sessionStorage.getItem('owner')==='1'}),1200);
  role=r; sessionStorage.setItem('role',r);
  document.getElementById('login-screen').style.display='none';
  document.getElementById('app').style.display='flex';
  setupRole();
  renderAll();
  loadLive();
  if(role==='member'&&window.welcomeCheck) window.welcomeCheck();   // a new member's "Get set up" step
  loadShared();
  loadTttSummary();
  installBarMaybe();
  if(r==='admin'||r==='mod') showTab('week',document.getElementById('nav-week'));   // staff start on This week
  if(r==='member'){ loadMyWeek(); tzLoadMine(); if(window.MemberCards) MemberCards.load(); if(window.Records) Records.load(); }
  if(window.uiLogin) uiLogin();
  if(r!=='admin'&&r!=='mod'&&window.uiStartPage) uiStartPage();
  tzRefresh();
}
// Phone install: Android and desktop Chrome offer a real Install button; iPhones get the Share > Add to Home Screen steps. Shown once, after sign-in.
let installEvent=null;
window.addEventListener('beforeinstallprompt',e=>{ e.preventDefault(); installEvent=e; installBtnRefresh(); });
// updateViaCache 'none': never let the 7-day HTTP cache on /sw.js delay a new worker reaching this device.
if('serviceWorker' in navigator) window.addEventListener('load',()=>{ navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(()=>{}); });
// "📲 Install app" in the header menu: always there while the app is not installed, so a dismissed prompt can be found again. Android and desktop Chrome get the
// real install dialog; iPhone, iPad and other browsers get the exact steps; a browser built into another app (Discord, Facebook…) is told to open Safari or Chrome first.
function installAvailable(){
  if(window.matchMedia('(display-mode: standalone)').matches||navigator.standalone) return false;
  const ua=navigator.userAgent; return !!installEvent||/iphone|ipad|ipod|android/i.test(ua)||(/Macintosh/.test(ua)&&navigator.maxTouchPoints>1);
}
function installBtnRefresh(){ const b=document.getElementById('install-btn'); if(b) b.style.display=installAvailable()?'block':'none'; }
window.addEventListener('appinstalled',()=>{ installEvent=null; installBtnRefresh(); });
async function installOpen(){
  if(typeof toggleMoreMenu==='function') toggleMoreMenu(false);
  if(installEvent){ installEvent.prompt(); try{ await installEvent.userChoice; }catch(e){ /* closed */ } installEvent=null; installBtnRefresh(); return; }
  const ua=navigator.userAgent, ios=/iphone|ipad|ipod/i.test(ua)||(/Macintosh/.test(ua)&&navigator.maxTouchPoints>1), inApp=/FBAN|FBAV|Instagram|Line\/|Discord|Twitter|Snapchat|TikTok|; wv\)/i.test(ua), chromeIos=/CriOS/.test(ua);
  const steps=inApp?'This browser is built into another app, so it cannot add apps to your home screen. Open <b>club.cryogen.team</b> in <b>Safari</b> (iPhone or iPad) or <b>Chrome</b> (Android) first, then choose Install app again.'
    :ios?`<ol style="margin:0 0 0 18px;padding:0;line-height:1.7"><li>Tap the <b>Share</b> button (${chromeIos?'top right of Chrome':'in the bar at the bottom of Safari'}).</li><li>Scroll down and choose <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>.</li></ol>`
    :'Open your browser menu (the ⋮ or ☰ button) and choose <b>Install app</b> or <b>Add to Home screen</b>.';
  const old=document.getElementById('install-help'); if(old) old.remove();
  const d=document.createElement('div'); d.id='install-help'; d.setAttribute('role','dialog'); d.setAttribute('aria-modal','true'); d.setAttribute('aria-label','Install the CRYO-GEN app');
  d.style.cssText='position:fixed;inset:0;z-index:9999;background:rgba(5,10,20,.85);display:flex;align-items:center;justify-content:center;padding:16px';
  d.innerHTML=`<div style="background:#0f172a;border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:20px;max-width:360px;width:100%;color:#e5e7eb;font-size:14px"><div style="font-weight:800;font-size:16px;margin-bottom:8px">📲 Put CRYO-GEN on your home screen</div><div style="font-size:12px;color:#9ca3af;margin-bottom:10px">It then opens like an app, quicker, and still opens when your connection drops.</div><div>${steps}</div><button type="button" id="install-help-close" style="margin-top:14px;width:100%;padding:9px;border-radius:9px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#e5e7eb;font-size:14px;cursor:pointer">Got it</button></div>`;
  document.body.appendChild(d); d.onclick=e=>{ if(e.target===d) d.remove(); }; document.getElementById('install-help-close').onclick=()=>d.remove(); document.getElementById('install-help-close').focus();
}
function installBarMaybe(){
  const standalone=window.matchMedia('(display-mode: standalone)').matches||navigator.standalone;
  let seen=false; try{ seen=localStorage.getItem('installBarSeen')==='1'; }catch(e){}
  const ios=/iphone|ipad|ipod/i.test(navigator.userAgent), phone=window.matchMedia('(max-width: 800px)').matches;
  if(standalone||seen||!phone) return;
  setTimeout(()=>{
    if(document.getElementById('install-bar')) return;
    if(!installEvent&&!ios) return;
    if(document.getElementById('whatsnew')) return setTimeout(installBarMaybe,15000);   // one pop-up at a time
    const bar=document.createElement('div'); bar.id='install-bar';
    bar.style.cssText='position:fixed;left:12px;right:12px;bottom:calc(72px + env(safe-area-inset-bottom));z-index:60;background:#0f1623;border:1px solid rgba(var(--accent-rgb),0.4);border-radius:12px;padding:12px 14px;font-size:13px;display:flex;gap:10px;align-items:center;box-shadow:0 8px 30px rgba(0,0,0,0.5)';
    bar.innerHTML=`<img src="/icon-192.png" width="36" height="36" style="border-radius:8px" alt=""/><div style="flex:1"><b>Put CRYO-GEN on your home screen</b><div style="font-size:12px;color:#9ca3af">${installEvent?'One tap to your race-day page.':'Tap <b>Share</b>, then <b>Add to Home Screen</b>.'}</div></div>${installEvent?'<button id="install-go" style="padding:7px 12px;font-size:12px;font-weight:700;border-radius:8px;border:1px solid rgba(var(--accent-rgb),0.5);background:rgba(var(--accent-rgb),0.15);color:var(--accent)">Install</button>':''}<button id="install-x" aria-label="Close" style="background:none;border:none;color:#9ca3af;font-size:18px">✕</button>`;
    document.body.appendChild(bar);
    const done=()=>{ try{ localStorage.setItem('installBarSeen','1'); }catch(e){} bar.remove(); };
    document.getElementById('install-x').onclick=done;
    const go=document.getElementById('install-go'); if(go) go.onclick=async()=>{ installEvent.prompt(); try{ await installEvent.userChoice; }catch(e){} done(); };
  },2500);
}
// Signing out: end the remembered sign-in on this device (and on the server), forget the trusted-device mark, clear this tab, and show a plain "signed out" screen.
// cryogen.team has its own sign-in: a rider who is still signed in there will be offered one tap to come back, so the screen says so and links to its sign-out.
function doLogout(){
  try{ if(window.Stay){ Stay.forgetDevice(); } }catch(e){}
  try{ ['cg:stay','cg:stay:ask','cg:trust'].forEach(k=>localStorage.removeItem(k)); }catch(e){}
  sessionStorage.clear(); sessionStorage.setItem('signedout','1'); location.reload();
}

// A small red / amber / green dot on the Admin button, refreshed every few minutes, so problems show without opening the panel.
let healthDotTimer=null;
function healthDotSet(checks){
  const el=document.getElementById('health-dot'); if(!el) return;
  const fail=checks.filter(c=>c.status==='fail').length, warn=checks.filter(c=>c.status==='warn').length;
  el.style.display='inline-block'; el.style.background=fail?'#f87171':warn?'#FBBF24':'#10B981';
  el.title=fail?fail+' failing'+(warn?', '+warn+' to look at':''):warn?warn+' to look at':'All checks are fine';
}
async function healthDotRefresh(){
  try{ const res=await fetch('/api/health?cached=1',{headers:tttHeaders()}); if(!res.ok) return; healthDotSet((await res.json()).checks||[]); }catch(e){ /* the dot just stays as it was */ }
}
function healthDotStart(){
  healthDotRefresh();
  if(!healthDotTimer) healthDotTimer=setInterval(()=>{ if(document.visibilityState==='visible'&&role==='admin') healthDotRefresh(); },900000);
}

// ── Theme and accessibility helpers ────────────────────────
function themePref(){ try{ return localStorage.getItem('theme')||'auto'; }catch(e){ return 'auto'; } }
function themeApply(){
  const t=themePref(), light=t==='light'||(t==='auto'&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.dataset.theme=light?'light':'dark';
  const m=document.querySelector('meta[name="theme-color"]'); if(m) m.content=light?'#f5f7fb':'#060a14';
  const b=document.getElementById('theme-btn'); if(b) b.textContent=t==='auto'?'🌓 Auto':t==='light'?'☀️ Light':'🌙 Dark';
}
// Phones: the look, theme and time-zone buttons sit behind the "⋯" button in the header.
function toggleMoreMenu(force){
  const rd=document.getElementById('role-display'); if(!rd) return;
  const open=force!==undefined?force:!rd.classList.contains('open');
  rd.classList.toggle('open',open); const b=document.getElementById('more-btn'); if(b) b.setAttribute('aria-expanded',String(open));
}
document.addEventListener('click',e=>{ const rd=document.getElementById('role-display'); if(rd&&rd.classList.contains('open')&&!e.target.closest('#hdr-tools,#more-btn')) toggleMoreMenu(false); });
document.addEventListener('keydown',e=>{ if(e.key==='Escape') toggleMoreMenu(false); });
function themeCycle(){ const next={auto:'light',light:'dark',dark:'auto'}[themePref()]; try{ localStorage.setItem('theme',next); }catch(e){} themeApply(); }
// Gives every control a name a screen reader can say, and marks the pop-ups as dialogs. Runs again whenever the page changes.
function a11yPass(root){
  (root||document).querySelectorAll('button,a[href],[role=button]').forEach(el=>{
    if(el.getAttribute('aria-label')||el.textContent.trim()||el.querySelector('img[alt]:not([alt=""])')) return;
    const n=el.title||el.getAttribute('data-label'); if(n) el.setAttribute('aria-label',n);
  });
  (root||document).querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]),select,textarea').forEach(el=>{
    if(el.getAttribute('aria-label')||el.getAttribute('aria-labelledby')||(el.id&&document.querySelector('label[for="'+el.id+'"]'))||el.closest('label')) return;
    const prev=el.previousElementSibling, n=el.placeholder||el.title||(prev&&prev.textContent.trim().slice(0,60))||(el.readOnly?'Link to copy':''); if(n) el.setAttribute('aria-label',n);
  });
  (root||document).querySelectorAll('input[type=checkbox],input[type=radio]').forEach(el=>{
    if(el.getAttribute('aria-label')||el.closest('label')||(el.id&&document.querySelector('label[for="'+el.id+'"]'))) return;
    const t=(el.parentElement&&el.parentElement.textContent||'').trim(); if(t) el.setAttribute('aria-label',t.slice(0,80));
  });
  (root||document).querySelectorAll('.modal-bg > .modal').forEach(el=>{ if(!el.getAttribute('role')){ el.setAttribute('role','dialog'); el.setAttribute('aria-modal','true'); const h=el.querySelector('.modal-head'); if(h&&!el.getAttribute('aria-label')) el.setAttribute('aria-label',h.textContent.trim().slice(0,60)||'Dialog'); } });
}
(function(){
  themeApply();
  try{ window.matchMedia('(prefers-color-scheme: light)').addEventListener('change',themeApply); }catch(e){}
  let t=null; const run=()=>{ t=null; a11yPass(); };
  const start=()=>{ a11yPass(); new MutationObserver(()=>{ if(!t) t=setTimeout(run,150); }).observe(document.body,{ childList:true, subtree:true }); };
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',start); else start();
})();

// ── Sign in with cryogen.team ──────────────────────────────
function showSsoError(msg){const el=document.getElementById('sso-err');el.textContent=msg;el.style.display='block';}
async function loginScreenSetup(err){
  if(sessionStorage.getItem('signedout')){   // just signed out: say so, and say what cryogen.team will do
    sessionStorage.removeItem('signedout');
    const el=document.getElementById('sso-err');
    el.style.display='block'; el.style.color='#6ee7b7';
    el.innerHTML='✓ You are signed out of the club app. If you are still signed in on cryogen.team, its button below signs you straight back in. <a href="https://cryogen.team/wp-login.php?action=logout" style="color:#93c5fd">Sign out of cryogen.team too</a> if this is a shared device.';
  }
  if(err) showSsoError(err);
  try{
    const d=await (await fetch('/api/auth/status')).json();
    if(d.sso){const b=document.getElementById('sso-btn');b.href=d.url;b.style.display='flex';}
    if(!d.requireLogin) document.getElementById('guest-btn').style.display='flex';   // hidden until we know the club lets people in by name: a slow load must never offer it
  }catch(e){ /* the cryogen.team sign-in stays */ }
}
async function ssoLogin(token,resumed){
  sessionStorage.setItem('token',token); if(!resumed) sessionStorage.setItem('justSignedIn','1');
  try{ const nx=sessionStorage.getItem('cg:after-login'); if(nx){ sessionStorage.removeItem('cg:after-login'); if(/^\/e\.html\?e=[\w-]+(&s=\w+)?$/.test(nx)){ location.replace(nx); return; } } }catch(e){ /* storage blocked */ }   // a shared event link sent them here to sign in: send them back
  await loadLive();
  let me;
  try{
    const res=await fetch('/api/me',{headers:tttHeaders()});
    me=await res.json();
    if(!res.ok) throw new Error(me.error||('HTTP '+res.status));
  }catch(e){ sessionStorage.removeItem('token'); showSsoError('Sign-in failed: '+e.message); return; }
  let rider=riders.find(x=>String(x.id)===me.zwid);
  if(me.associate){   // signed in with a cryogen.team account but not a full member yet: a limited view and a route to full membership
    rider=rider||{id:me.zwid,name:me.name||'New rider',cat:'',zraCat:'',active:true,associate:true};
    sessionStorage.setItem('assoc','1');
  } else sessionStorage.removeItem('assoc');
  if(!rider){ sessionStorage.removeItem('token'); showSsoError('Your Zwift ID ('+me.zwid+') is not on the club roster yet. Ask a moderator.'); return; }
  sessionStorage.setItem('memberRider',JSON.stringify(rider));
  sessionStorage.setItem('memberName',me.name||'');   // RSVPs are stored under this name, which can differ from the roster's
  sessionStorage.setItem('sso','1');
  memberRider=rider;
  launchApp('member');
  if(me.associate) showTab('upgrade',document.getElementById('nav-upgrade'));
}

// ── Associate members: the upgrade page and the staff pipeline ──────────────────────────
let assocData=null, assocMsg='';
async function assocCall(method,path,body){
  const r=await fetch(path,{method,headers:tttHeaders(),body:method==='GET'?undefined:JSON.stringify(body||{})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
  return d;
}
async function loadUpgrade(){
  const el=document.getElementById('upgrade-content'); if(!el) return;
  try{ assocData=await assocCall('GET','/api/assoc/status'); }catch(e){ el.innerHTML=`<div class="card" style="padding:20px;color:#f87171">${esc(e.message)}</div>`; return; }
  renderUpgrade();
}
function renderUpgrade(){
  const el=document.getElementById('upgrade-content'); const d=assocData; if(!el||!d) return;
  if(!d.associate){ el.innerHTML='<div class="card" style="padding:24px"><h2 style="font-size:20px;font-weight:900">You are a full member 🎉</h2><p style="color:#9ca3af;margin-top:8px">Sign in again to see everything.</p><button class="btn-cyan" style="width:auto;padding:8px 16px;margin-top:12px" onclick="location.reload()">Reload</button></div>'; return; }
  const pct=Math.round(d.done/d.total*100), rq=d.request;
  const nextItem=(d.items||[]).find(x=>!x.done);   // one clear thing to do next: it is highlighted, finished items fade back
  const row=i=>{ const nx=i===nextItem; return `<div style="display:flex;gap:10px;align-items:flex-start;padding:10px ${nx?'10px':'0'};${nx?'margin:4px 0;border:1px solid rgba(var(--accent-rgb),0.45);background:rgba(var(--accent-rgb),0.07);border-radius:10px':'border-top:1px solid rgba(255,255,255,0.06)'}${i.done?';opacity:.6':''}"><div style="flex:none;font-size:18px">${i.done?'✅':'☐'}</div><div style="flex:1">${nx?'<div style="font-size:10px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--accent);margin-bottom:2px">Your next step</div>':''}<div style="font-weight:700;color:#e5e7eb">${esc(i.label)}</div><div style="font-size:12px;color:#9ca3af">${esc(i.detail)}</div></div>${i.self?`<button onclick="assocDiscord(${!i.done})" style="padding:5px 10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.12);border-radius:6px;color:#e5e7eb;font-size:12px">${i.done?'Undo':'I have joined'}</button>`:''}</div>`; };
  let action;
  if(rq&&rq.status==='waiting') action=`<div style="padding:12px;border-radius:8px;background:rgba(16,185,129,0.1);color:#34d399;font-size:13px">✅ You are approved! One last step: on <a href="https://zwiftpower.com" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline">ZwiftPower</a> set <b>CRYO-GEN as your primary team</b>. You become a full member here and on the website automatically, usually within a day.</div>`;
  else if(rq&&rq.status==='pending') action=`<div style="padding:12px;border-radius:8px;background:rgba(251,191,36,0.1);color:#FBBF24;font-size:13px">⏳ Your request is with the club. A moderator will review it and be in touch.</div>`;
  else if(d.complete) action=`${rq&&rq.status==='declined'?`<div style="padding:12px;border-radius:8px;background:rgba(239,68,68,0.1);color:#f87171;font-size:13px;margin-bottom:10px">Last time: ${esc(rq.note||'not this time')}</div>`:''}<button class="btn-cyan" style="width:auto;padding:10px 18px" onclick="assocRequest()">Request full membership</button>`;
  else action=`<div style="font-size:13px;color:#9ca3af">Finish the checklist and you can ask to become a full member.${rq&&rq.status==='declined'?` Last time: ${esc(rq.note||'not this time')}.`:''}</div>`;
  el.innerHTML=`<div style="margin-bottom:16px"><h2 style="font-size:20px;font-weight:900;margin-bottom:4px">Become a full member</h2><p style="font-size:13px;color:#8b95a5">Welcome, ${esc(d.name||'rider')}. You can already sign up for the weekly TTT and ZRL, races and social rides. Tick off the steps below to unlock the rest.</p></div>
  <div class="card" style="padding:14px 16px;margin-bottom:14px;border-color:rgba(var(--accent-rgb),0.45)"><div style="font-weight:800">🏁 Pick your races</div><div style="font-size:13px;color:#9ca3af;margin:2px 0 10px">You can sign up for ZRL, TTT, the Ladder and DIRT right now. One tap each.</div><button type="button" class="btn-cyan" style="width:auto;padding:9px 18px" onclick="pickRaces()">Choose my race series</button></div>
  <div class="card" style="padding:18px"><div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:6px"><b>${d.done} of ${d.total} done</b><span style="color:#9ca3af">${pct}%</span></div><div style="height:8px;border-radius:99px;background:rgba(255,255,255,0.08);overflow:hidden"><div style="height:100%;width:${pct}%;background:var(--accent)"></div></div>
  <div style="margin-top:10px">${d.items.map(row).join('')}</div>
  <div style="margin-top:14px">${action}</div>${assocMsg?`<div style="margin-top:10px;font-size:13px;color:#f87171">${esc(assocMsg)}</div>`:''}</div>
  <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap"><button class="btn-cyan" style="width:auto;padding:8px 16px" onclick="showTab('ttt',[...document.querySelectorAll('#main-nav .navbtn')].find(b=>b.textContent.includes('TTT Week')))">Sign up for the TTT →</button><button class="btn-cyan" style="width:auto;padding:8px 16px" onclick="showTab('rides',[...document.querySelectorAll('#main-nav .navbtn')].find(b=>/Social Rides/.test(b.textContent)))">Find a ride →</button></div>
  <div class="discord-slot" style="margin-top:14px"></div>
  <div class="push-slot" style="margin-top:14px"></div>
  <div class="cal-slot" style="margin-top:14px"></div>`;
  fillDiscordSlots(); fillCalSlots(); fillPushSlots();
}
async function assocDiscord(joined){ assocMsg=''; try{ assocData=await assocCall('POST','/api/assoc/discord',{joined}); }catch(e){ assocMsg=e.message; } renderUpgrade(); }
async function assocRequest(){ assocMsg=''; try{ assocData=await assocCall('POST','/api/assoc/request',{}); }catch(e){ assocMsg=e.message; } renderUpgrade(); }

// Staff: active members who have not yet signed in to the app (tracked from the day this was added).
async function loadNeverOpened(){
  const el=document.getElementById('never-opened-panel'); if(!el) return;
  if(role!=='admin'&&role!=='mod'){ el.innerHTML=''; return; }
  let d; try{ d=await assocCall('GET','/api/staff/never-opened'); }catch(e){ el.innerHTML=''; return; }
  if(!d.count){ el.innerHTML=''; return; }
  const since=d.since?new Date(d.since).toLocaleDateString():'today';
  const row=r=>`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:6px 0;border-top:1px solid rgba(255,255,255,0.08)"><b style="flex:1;min-width:140px;font-size:13px">${esc(r.name)}</b><span style="font-size:12px;color:#8b95a5">${esc(r.tier)}${r.joined?' · joined '+esc(String(r.joined).slice(0,10)):''}</span>${r.beforeTracking?'<span style="font-size:11px;color:#9ca3af">may have opened it before tracking</span>':''}</div>`;
  el.innerHTML=`<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800">👋 Not opened the app yet (${d.count})</div><div style="font-size:12px;color:#8b95a5;margin-bottom:8px">Active members with no app sign-in since ${esc(since)}. Nudge them in Discord or at the next ride.</div>${d.rows.slice(0,50).map(row).join('')}${d.count>50?`<div style="font-size:12px;color:#8b95a5;margin-top:6px">+ ${d.count-50} more</div>`:''}</div>`;
}
let assocList=null, assocErr='';
async function loadAssocPanel(){
  const el=document.getElementById('assoc-panel'); if(!el) return;
  if(role!=='admin'&&role!=='mod'){ el.innerHTML=''; return; }
  try{ assocList=await assocCall('GET','/api/assoc/list'); assocErr=''; }catch(e){ assocErr=e.message; }
  renderAssocPanel();
  if(window.loadInterestPanel) window.loadInterestPanel();
}
function renderAssocPanel(){
  const el=document.getElementById('assoc-panel'); if(!el) return;
  if(assocErr){ el.innerHTML=`<div class="card" style="padding:12px;margin-bottom:16px;color:#f87171;font-size:13px">Associates: ${esc(assocErr)}</div>`; return; }
  const rows=(assocList&&assocList.rows)||[];
  const pend=rows.filter(r=>r.request&&r.request.status==='pending').length;
  const line=r=>{
    const rq=r.request, pending=rq&&rq.status==='pending';
    const st=rq&&rq.status==='waiting'?'<span style="color:#34d399">✅ approved, waiting for ZwiftPower</span>':pending?`<span style="color:#FBBF24">⏳ asked ${esc(new Date(rq.at).toLocaleDateString('en-GB',{day:'numeric',month:'short'}))}</span>`:rq&&rq.status==='declined'?'<span style="color:#f87171">declined</span>':r.complete?'<span style="color:#10B981">ready to ask</span>':'';
    return `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:8px 0;border-top:1px solid rgba(255,255,255,0.06);font-size:13px"><div style="flex:1;min-width:160px"><b>${esc(r.name)}</b> <span style="color:#9ca3af">· ${r.done}/${r.total} · ${r.rsvps} rides · ${r.days} days</span> ${st}</div>${rq&&rq.status==='waiting'?'':`<button onclick="assocApprove('${esc(r.zwid)}')" style="padding:5px 10px;background:rgba(16,185,129,0.15);border:1px solid rgba(16,185,129,0.4);border-radius:6px;color:#10B981;font-size:12px">Approve</button>`}${pending?`<button onclick="assocDecline('${esc(r.zwid)}')" style="padding:5px 10px;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);border-radius:6px;color:#f87171;font-size:12px">Decline</button>`:''}</div>`;
  };
  const wait=(assocList&&assocList.waiting)||[], nNew=wait.filter(w=>w.isNew).length;
  const waitLine=w=>`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:7px 0;border-top:1px solid rgba(255,255,255,0.06);font-size:13px"><div style="flex:1;min-width:150px"><b>${esc(w.name)}</b> <span style="color:#9ca3af">· Zwift ID ${esc(w.zwid)}</span></div><div style="color:${w.isNew?'#34d399':'#9ca3af'};font-size:12px">${w.isNew?`new · joined ${w.days===0?'today':w.days===1?'yesterday':w.days+' days ago'}`:'signed up earlier'}</div></div>`;
  const waitBox=wait.length?`<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800;margin-bottom:4px">👋 Signed up, not in the app yet <span style="font-size:12px;font-weight:600;color:#9ca3af">${wait.length} rider${wait.length===1?'':'s'}${nNew?` · ${nNew} new this week`:''}</span></div><div style="font-size:12px;color:#9ca3af;margin-bottom:6px">They have an Associate account on the website but have never opened the club app. A nudge on Discord usually does it.</div>${wait.slice(0,12).map(waitLine).join('')}${wait.length>12?`<div style="font-size:12px;color:#9ca3af;padding-top:6px">and ${wait.length-12} more</div>`:''}</div>`:'';
  const osy=(assocList&&assocList.outOfSync)||[], syncBox=osy.length?`<div class="card" style="padding:14px 16px;margin-bottom:16px;border-color:rgba(251,191,36,0.4)"><div style="font-weight:800;margin-bottom:4px">⚠️ Full in the app, Associate on the website</div><div style="font-size:12px;color:#9ca3af;margin-bottom:6px">Approved before the website rule was followed. The website only makes riders Full when CRYO-GEN is their primary team on ZwiftPower: ${osy.map(x=>esc(x.name)).join(', ')}.</div><button onclick="assocResync()" style="padding:6px 12px;background:rgba(251,191,36,0.15);border:1px solid rgba(251,191,36,0.4);border-radius:6px;color:#FBBF24;font-size:12px">Fix out-of-sync riders (${osy.length})</button></div>`:'';
  el.innerHTML=syncBox+waitBox+`<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800;margin-bottom:4px">🆙 Associates <span style="font-size:12px;font-weight:600;color:#9ca3af">${rows.length} in the pipeline${pend?` · ${pend} request${pend===1?'':'s'} waiting`:''}${assocList&&assocList.upgraded?` · ${assocList.upgraded} upgraded so far`:''}</span></div>${rows.length?rows.map(line).join(''):'<div style="font-size:13px;color:#9ca3af">None have signed in with cryogen.team yet. Associates on the books in WordPress are in the table below (use the tier filter); they appear here once they sign in.</div>'}</div>`;
}
async function assocResync(){
  if(!confirm('Move these riders back to "approved, waiting for ZwiftPower"? They lose full-member pages until CRYO-GEN is their primary team on ZwiftPower, and each gets a private message saying what to set.')) return;
  try{ const d=await assocCall('POST','/api/assoc/resync',{}); alert('Moved '+d.moved.length+' rider'+(d.moved.length===1?'':'s')+' and told them what to do.'); }catch(e){ alert(e.message); }
  loadAssocPanel();
}
async function assocApprove(zwid){
  if(!confirm('Approve this rider for full membership?')) return;
  try{ const d=await assocCall('POST','/api/assoc/approve',{zwid}); if(d.waiting) alert('Approved. The website makes riders Full when CRYO-GEN is their primary team on ZwiftPower, so they become a full member in the app and on the website automatically as soon as that is set. They are told what to do.'); }catch(e){ alert(e.message); }
  loadAssocPanel();
}
async function assocDecline(zwid){
  const note=prompt('A short note for the rider (optional):'); if(note===null) return;
  try{ await assocCall('POST','/api/assoc/decline',{zwid,note}); }catch(e){ alert(e.message); }
  loadAssocPanel();
}

// ── My week (riders): your own next seven days ──────────────────────────────────────────
let myWeek=null; const myWeekPen=new Set();
async function myWeekPenTap(kind,id){
  try{ const r=await fetch('/api/live/checkin',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ kind, id })}); if(!r.ok){ const d=await r.json().catch(()=>({})); alert(d.error||'Could not save that.'); return; } }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  myWeekPen.add(kind+':'+id); renderMyWeek();
}
async function loadMyWeek(){
  const el=document.getElementById('myweek-card'); if(!el||role!=='member') return;
  try{
    const r=await fetch('/api/me/week',{headers:tttHeaders()}); if(!r.ok) return;
    myWeek=await r.json(); renderMyWeek();
  }catch(e){ /* the dashboard works without it */ }
}
// Ladder and DIRT answers from My week; a starter who says no is replaced by the reserve (or the next best rider) automatically.
async function myWeekAnswer(series,id,status){
  const path=series==='ladder'?'/api/ladder/availability':'/api/drs/availability', body=series==='ladder'?{ match:id, status }:{ stage:id, status };
  try{
    const r=await fetch(path,{method:'POST',headers:tttHeaders(),body:JSON.stringify(body)});
    if(!r.ok){ const d=await r.json().catch(()=>({})); alert(d.error||'Could not save your answer.'); return; }
  }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  loadMyWeek();
}
async function myWeekTtt(riding){
  try{
    let r;
    if(riding){ r=await fetch('/api/ttt/repeat',{method:'POST',headers:tttHeaders()}); if(r.status===404){ showTab('ttt',document.querySelector('#main-nav button[onclick*="ttt"]')); return; } }
    else r=await fetch('/api/ttt/signup',{method:'POST',headers:tttHeaders(),body:JSON.stringify({available:false})});
    if(!r.ok){ const d=await r.json().catch(()=>({})); alert(d.error||'Could not save your answer.'); return; }
  }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  loadMyWeek();
}
async function myWeekAvail(week,status,team){
  try{
    const r=await fetch('/api/zrl/availability',{method:'POST',headers:tttHeaders(),body:JSON.stringify({week,status,team})});
    if(!r.ok){ const d=await r.json().catch(()=>({})); alert(d.error||'Could not save your answer.'); return; }
  }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  zrlReady=null; loadMyWeek();
}
// "Since you last looked": compared with what this browser saw on its previous visit (a gap of 30 minutes or more starts a new visit).
// Nothing is sent anywhere; it lives in this browser only.
function myWeekChanges(items){
  const id=u=>[u.kind,u.title,u.date||''].join('|'), sig=u=>[u.state,u.note||''].join('|');
  const now={}; items.forEach(u=>{ now[id(u)]={ sig:sig(u), state:u.state, label:u.kind+' “'+u.title+'”', note:u.note||'' }; });
  let snap=null, base=null;
  try{ snap=JSON.parse(localStorage.getItem('mw:snap')||'null'); base=JSON.parse(localStorage.getItem('mw:base')||'null'); }catch(e){}
  if(snap&&Date.now()-snap.at>30*60000){ base=snap; try{ localStorage.setItem('mw:base',JSON.stringify(snap)); }catch(e){} }
  try{ localStorage.setItem('mw:snap',JSON.stringify({ at:Date.now(), items:now })); }catch(e){}
  if(!base) return [];
  const out=[];
  for(const [k,v] of Object.entries(now)){
    const was=base.items[k];
    if(!was) out.push('New: '+v.label+(v.note?' — '+v.note:''));
    else if(was.sig!==v.sig) out.push('Changed: '+v.label+(v.note?' — '+v.note:''));
  }
  return out.slice(0,6);
}
function renderMyWeek(){
  const el=document.getElementById('myweek-card'); const d=myWeek; if(!el||!d) return;
  const changes=myWeekChanges(d.items);
  if(!d.items.length){ el.innerHTML=`<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800">📅 My week</div>${window.uiEmpty?uiEmpty('📅','A clear week','Nothing planned for you in the next '+d.windowDays+' days. A social ride is an easy way to start.','Find a ride',"weekGo('rides')"):'<div style="font-size:13px;color:#9ca3af;margin-top:4px">Nothing planned for you in the next '+d.windowDays+' days. <a href="#" onclick="weekGo(\'rides\');return false" style="color:var(--accent)">Find a ride →</a></div>'}${window.uiMonthBox?uiMonthBox():''}</div>`; return; }
  const col={in:'#10B981',todo:'#FBBF24',info:'#9ca3af',out:'#8b95a5'}, ico={in:'✅',todo:'🟡',info:'⚪',out:'➖'};
  const todayKey=new Date().toLocaleDateString('en-CA',{timeZone:tzZone()});
  const dayLabel=k=>{ const diff=Math.round((Date.parse(k+'T12:00:00Z')-Date.parse(todayKey+'T12:00:00Z'))/86400000); return diff===0?'Today':diff===1?'Tomorrow':new Date(k+'T12:00:00Z').toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'short',timeZone:'UTC'}); };
  const days={}; d.items.forEach(u=>{ const k=u.timed?new Date(u.atMs).toLocaleDateString('en-CA',{timeZone:tzZone()}):u.date; (days[k]=days[k]||[]).push(u); });
  // "I'm in the pen": shown from an hour before to forty-five minutes after a start, for a race the rider is in.
  const penBtn=u=>{ if(!u.pen||!u.timed) return ''; const mins=(u.atMs-Date.now())/60000; if(mins>60||mins<-45) return ''; const done=myWeekPen.has(u.pen.kind+':'+u.pen.id);
    return `<div style="margin-top:6px"><button ${done?'disabled':''} onclick="myWeekPenTap('${esc(u.pen.kind)}','${esc(u.pen.id)}')" style="padding:6px 14px;font-size:13px;font-weight:700;border-radius:8px;cursor:pointer;border:1px solid rgba(16,185,129,0.5);background:${done?'rgba(16,185,129,0.2)':'transparent'};color:#34d399">${done?'✅ Your captain can see you are in the pen':'🏁 I\'m in the pen'}</button></div>`; };
  // A TTT invitation: say yes (copies your last sign-up) or "Not this week", which clears it from the list instead of nagging.
  const tttAns=u=>`<div style="display:flex;gap:4px;margin-top:6px;flex-wrap:wrap"><button onclick="myWeekTtt(true)" style="padding:4px 10px;font-size:12px;border-radius:6px;cursor:pointer;border:1px solid rgba(255,255,255,0.15);background:transparent;color:#9ca3af">✅ I'm riding</button><button onclick="myWeekTtt(false)" style="padding:4px 10px;font-size:12px;border-radius:6px;cursor:pointer;border:1px solid rgba(255,255,255,0.15);background:transparent;color:#9ca3af">❌ Not this week</button></div>`;
  const ans=u=>(!u.avail&&u.kind==='TTT'&&u.state==='todo')?tttAns(u):u.avail?`<div style="display:flex;gap:4px;margin-top:6px">${[['yes','✅ Yes'],['maybe','🤔 Maybe'],['no','❌ No']].map(([v,l])=>`<button onclick="${u.avail.series?`myWeekAnswer('${u.avail.series}','${esc(u.avail.id)}','${u.avail.mine===v?'':v}')`:`myWeekAvail(${u.avail.week},'${u.avail.mine===v?'':v}','${esc(u.avail.team||'')}')`}" style="padding:4px 10px;font-size:12px;border-radius:6px;cursor:pointer;border:1px solid ${u.avail.mine===v?'rgba(var(--accent-rgb),0.6)':'rgba(255,255,255,0.15)'};background:${u.avail.mine===v?'rgba(var(--accent-rgb),0.15)':'transparent'};color:${u.avail.mine===v?'var(--accent)':'#9ca3af'}">${l}</button>`).join('')}</div>`:'';
  const rows=Object.keys(days).sort().map(k=>`<div style="margin-top:10px"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:2px">${esc(dayLabel(k))}</div>${days[k].map(u=>`<div style="display:flex;gap:10px;align-items:flex-start;padding:7px 0;border-top:1px solid rgba(255,255,255,0.05)"><div style="flex:none">${ico[u.state]||'•'}</div><div style="flex:none;min-width:46px;font-size:12px;color:#9ca3af;padding-top:1px">${u.timed?esc(new Date(u.atMs).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:tzZone()})+tzUtcSuffix(u.atMs,true)):''}</div><div style="flex:1;min-width:0"><div><span style="font-size:10px;font-weight:700;text-transform:uppercase;padding:1px 7px;border-radius:99px;background:rgba(var(--accent-rgb),0.1);color:var(--accent);margin-right:6px">${esc(u.kind)}</span><b>${esc(u.title)}</b></div><div style="font-size:12px;color:${col[u.state]||'#9ca3af'}">${esc(u.note)}</div>${ans(u)}${penBtn(u)}</div><button onclick="weekGo('${esc(u.go)}')" style="flex:none;padding:5px 10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.12);border-radius:6px;color:#e5e7eb;font-size:12px">Open →</button></div>`).join('')}</div>`).join('');
  const changeLine=changes.length?`<div role="status" style="margin-top:8px;padding:8px 10px;border-radius:8px;background:rgba(var(--accent-rgb),0.08);font-size:12px;color:#d1d5db"><b>Since you last looked:</b> ${changes.map(esc).join(' · ')}</div>`:'';
  // One plain sentence at the top: the first thing that needs an answer, else the next thing you are in.
  const first=d.items.find(u=>u.state==='todo'), nextIn=d.items.find(u=>u.state==='in');
  const nowLine=first?`<div style="margin-top:8px;padding:8px 10px;border-radius:8px;background:rgba(251,191,36,0.1);font-size:13px">👉 <b>Do this now:</b> answer ${esc(first.kind)} “${esc(first.title)}” — ${esc(first.note||'')} <a href="#" onclick="weekGo('${esc(first.go)}');return false" style="color:var(--accent);white-space:nowrap">Open →</a></div>`
    :nextIn?`<div style="margin-top:8px;padding:8px 10px;border-radius:8px;background:rgba(16,185,129,0.1);font-size:13px">✅ <b>Nothing to do.</b> Next up: ${esc(nextIn.kind)} “${esc(nextIn.title)}”${nextIn.timed?' at '+esc(new Date(nextIn.atMs).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:tzZone()})):''}.</div>`:'';
  el.innerHTML=`<div class="card" style="padding:14px 16px;margin-bottom:16px;border-color:${d.todo?'rgba(251,191,36,0.4)':'rgba(255,255,255,0.08)'}"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><div style="font-weight:800">📅 My week <span style="font-size:12px;font-weight:600;color:${d.todo?'#FBBF24':'#10B981'}">${d.todo?d.todo+' for you to answer':'you are all set'}</span></div></div>${changeLine}${window.uiRaceDay?uiRaceDay(d.items,myWeekPen):''}${nowLine}${rows}${window.uiMonthBox?uiMonthBox():''}</div>`;
}

// One-click fix on a "needs attention" row: posts the action the server named, then reloads the page.
async function weekAction(a,btn){
  btn.disabled=true; btn.textContent='Working…';
  try{
    const res=await fetch(a.post,{method:'POST',headers:{...tttHeaders(),'Content-Type':'application/json'},body:JSON.stringify(a.body||{})});
    const d=await res.json(); if(!res.ok) throw new Error(d.error||('HTTP '+res.status));
  }catch(e){ alert(e.message); }
  if(typeof loadWeek==='function') loadWeek(); 
}
// ── This week (staff): what needs attention and what is coming up ───────────────────────
let weekData=null, weekErr='';
function weekGo(go){
  if(go==='admin'){ document.getElementById('nav-admin-btn').click(); return; }
  const b=[...document.querySelectorAll('#main-nav .navbtn')].find(x=>(x.getAttribute('onclick')||'').includes("showTab('"+go+"'"));
  if(b) b.click();
}
async function loadWeek(){
  const el=document.getElementById('week-content'); if(!el) return;
  if(!weekData) el.innerHTML='<div class="card" style="padding:20px" role="status" aria-label="Loading"><div class="skel" style="height:18px;width:40%;margin-bottom:12px"></div><div class="skel" style="height:12px;width:90%;margin-bottom:8px"></div><div class="skel" style="height:12px;width:75%;margin-bottom:8px"></div><div class="skel" style="height:12px;width:60%"></div></div>';
  try{
    const r=await fetch('/api/week',{headers:tttHeaders()}); const d=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
    weekData=d; weekErr='';
    try{ const q=await fetch('/api/lifecycle',{headers:tttHeaders()}); weekData.quiet=q.ok?await q.json():null; }catch(e){ weekData.quiet=null; }
    try{ const o=await fetch('/api/projection',{headers:tttHeaders()}); weekData.outlook=o.ok?await o.json():null; }catch(e){ weekData.outlook=null; }
    try{ const g=await fetch('/api/public/settings',{headers:tttHeaders()}); weekData.pub=g.ok?await g.json():null; }catch(e){ weekData.pub=null; }
    try{ const g=await fetch('/api/digest',{headers:tttHeaders()}); weekData.digest=g.ok?await g.json():null; }catch(e){ weekData.digest=null; }
    try{ const l=await fetch('/api/live',{headers:tttHeaders()}); weekData.live=l.ok?(await l.json()).events:[]; }catch(e){ weekData.live=[]; }
    try{ const a=await fetch('/api/auto',{headers:tttHeaders()}); weekData.auto=a.ok?(await a.json()).entries:[]; }catch(e){ weekData.auto=[]; }
  }catch(e){ weekErr=e.message; }
  renderWeek();
}
function weekBadge(){
  const b=document.getElementById('week-badge'); if(!b) return;
  const n=weekData?weekData.attention.filter(a=>a.level!=='todo').length:0;
  b.style.display=n?'inline':'none'; b.textContent=n||'';
}
function renderWeek(){
  const el=document.getElementById('week-content'); if(!el) return;
  weekBadge();
  setTimeout(()=>{ if(window.uiStaffTrend) uiStaffTrend(document.getElementById('staff-trend')); if(window.uiStaffAi) uiStaffAi(document.getElementById('staff-ai')); },0);
  if(weekErr&&!weekData){ el.innerHTML=`<div class="card" style="padding:20px;color:#f87171">${esc(weekErr)}</div>`; return; }
  const d=weekData; if(!d) return;
  const col={fail:'#f87171',warn:'#FBBF24',todo:'#9ca3af',ok:'#10B981'}, ico={fail:'🔴',warn:'🟡',todo:'⚪',ok:'✅'};
  const goBtn=go=>`<button onclick="weekGo('${esc(go)}')" style="flex:none;padding:5px 10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.12);border-radius:6px;color:#e5e7eb;font-size:12px">Open →</button>`;
  const att=d.attention.length?d.attention.map(a=>`<div style="display:flex;gap:10px;align-items:flex-start;padding:10px 0;border-top:1px solid rgba(255,255,255,0.06)"><div style="flex:none">${ico[a.level]||'•'}</div><div style="flex:1;min-width:0"><div style="font-weight:700;color:#e5e7eb">${esc(a.title)}</div><div style="font-size:12px;color:${col[a.level]||'#9ca3af'}">${esc(a.detail)}</div></div>${a.action?`<button onclick="weekAction(${JSON.stringify(a.action).replace(/"/g,'&quot;')},this)" style="flex:none;padding:5px 10px;background:rgba(var(--accent-rgb),0.12);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.3);border-radius:6px;font-size:12px;font-weight:700">${esc(a.action.label)}</button>`:''}${goBtn(a.go)}</div>`).join(''):'<div style="padding:10px 0;font-size:13px;color:#10B981">✅ Nothing needs attention. Everything the dashboard watches is in order.</div>';
  const todayKey=new Date().toLocaleDateString('en-CA',{timeZone:tzZone()});
  const dayLabel=k=>{ const diff=Math.round((Date.parse(k+'T12:00:00Z')-Date.parse(todayKey+'T12:00:00Z'))/86400000); return diff===0?'Today':diff===1?'Tomorrow':new Date(k+'T12:00:00Z').toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'short',timeZone:'UTC'}); };
  const days={}; d.upcoming.forEach(u=>{ const k=u.timed?new Date(u.atMs).toLocaleDateString('en-CA',{timeZone:tzZone()}):u.date; (days[k]=days[k]||[]).push(u); });
  const coming=Object.keys(days).sort().map(k=>`<div style="margin-top:12px"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:4px">${esc(dayLabel(k))}</div>${days[k].map(u=>`<div style="display:flex;gap:10px;align-items:center;padding:7px 0;border-top:1px solid rgba(255,255,255,0.05)"><div style="flex:none;min-width:48px;font-size:12px;color:#9ca3af">${u.timed?esc(new Date(u.atMs).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:tzZone()})+tzUtcSuffix(u.atMs,true)):'—'}</div><div style="flex:1;min-width:0"><div><span style="font-size:10px;font-weight:700;text-transform:uppercase;padding:1px 7px;border-radius:99px;background:rgba(var(--accent-rgb),0.1);color:var(--accent);margin-right:6px">${esc(u.kind)}</span><b>${esc(u.title)}</b></div><div style="font-size:12px;color:${col[u.level]||'#9ca3af'}">${esc(u.note)}</div></div>${goBtn(u.go)}</div>`).join('')}</div>`).join('')||'<div style="padding:10px 0;font-size:13px;color:#9ca3af">Nothing scheduled in the next '+d.windowDays+' days.</div>';
  el.innerHTML=`<div style="display:flex;justify-content:space-between;align-items:flex-end;gap:10px;margin-bottom:16px;flex-wrap:wrap"><div><h2 style="font-size:20px;font-weight:900;margin-bottom:4px">This week</h2><p style="font-size:13px;color:#8b95a5">What needs you, and what is coming up in the next ${d.windowDays} days.</p></div><button onclick="loadWeek()" style="padding:6px 12px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.12);border-radius:8px;color:#9ca3af;font-size:12px">↻ Refresh · ${esc(new Date(d.generated).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'}))}</button></div>
  ${weekAssistantCard()}
  ${weekOutlookCard(d)}
  ${weekQuietCard(d)}
  ${weekLiveCard(d)}
  ${weekNewCard(d)}
  ${weekSeriesStrip(d)}
  ${d.problems.length?`<div class="card" style="padding:10px 14px;margin-bottom:12px;font-size:12px;color:#FBBF24">Could not read: ${d.problems.map(esc).join(' · ')}</div>`:''}
  <div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800">Needs attention <span style="font-size:12px;font-weight:600;color:#9ca3af">${d.attention.length||'none'}</span></div>${att}</div>
  <div id="staff-trend"></div>
  <div id="staff-ai"></div>
  <div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800">Coming up</div>${coming}</div>
  ${weekAutoCard(d)}
  ${d.digest?`<label style="display:block;font-size:12px;color:#9ca3af;margin-top:12px"><input type="checkbox" ${d.digest.on?'checked':''} ${d.digest.canChange?'':'disabled'} onchange="weekDigestSet(this.checked)"> <b>Morning digest:</b> post what needs attention, what is on today and what the automation did to the admin channel once a day, from about 07:00 UK. Off until you tick it.</label>`:''}
  ${d.pub?`<label style="display:block;font-size:12px;color:#9ca3af;margin-top:8px"><input type="checkbox" ${d.pub.on?'checked':''} ${d.pub.canChange?'':'disabled'} onchange="weekPublicSet(this.checked)"> <b>Public club page:</b> show season tables, results and next races (team results only: no rider names, no private links) at <a href="/club.html" target="_blank" rel="noopener" style="color:var(--accent)">/club.html</a>. Off until you tick it.</label>`:''}`;
}
async function weekPublicSet(on){ try{ await fetch('/api/public/settings',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ on })}); }catch(e){ alert('Could not save that.'); } loadWeek(); }
async function weekDigestSet(on){ try{ await fetch('/api/digest',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ on })}); }catch(e){ alert('Could not save that.'); } loadWeek(); }
// New members and what each still has to do (Discord, a category, a team); the app messages those it can after three and ten days.
function weekNewCard(d){
  const list=(d.newMembers||[]).slice(0,12); if(!list.length) return '';
  return `<details class="card" style="padding:12px 16px;margin-bottom:16px"><summary style="cursor:pointer;font-weight:800;font-size:14px">👋 New members <span style="font-size:12px;font-weight:600;color:#9ca3af">${d.newMembers.length} in the last month</span></summary>
    <div data-filterable>${list.map(m=>`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:7px 0;border-top:1px solid rgba(255,255,255,0.06);font-size:12px"><b style="min-width:150px">${rn(m.name,m.zwid)}</b><span style="color:#8b95a5;min-width:70px">${m.days===0?'today':m.days+' day'+(m.days===1?'':'s')}</span>${m.steps.map(s=>`<span style="color:${s.done?'#10B981':'#FBBF24'}">${s.done?'✅':'☐'} ${esc(s.label)}</span>`).join('')}</div>`).join('')}</div></details>`;
}
// Members who have gone quiet (45 to 180 days without a race): a friendly message goes out when automatic messages are on; stepping anyone off stays a staff decision.
function weekQuietCard(d){
  const q=d.quiet; if(!q||!q.quiet.length) return '';
  return `<details class="card" style="padding:12px 16px;margin-bottom:16px"><summary style="cursor:pointer;font-weight:800;font-size:14px">😴 Gone quiet <span style="font-size:12px;font-weight:600;color:#9ca3af">${q.quiet.length} member${q.quiet.length===1?'':'s'}, ${q.from} to ${q.to} days since a race</span></summary>
    <div style="font-size:12px;color:#8b95a5;margin:6px 0">With automatic messages on, each gets one friendly message every two months (up to 20 a day). Nothing about their membership changes.</div>
    <div data-filterable>${q.quiet.slice(0,25).map(m=>`<div style="display:flex;gap:10px;font-size:12px;padding:4px 0;border-top:1px solid rgba(255,255,255,0.05)"><b style="flex:1">${rn(m.name,m.zwid)}</b><span style="color:#9ca3af">${m.days} days</span></div>`).join('')}</div>${q.quiet.length>25?`<div style="font-size:12px;color:#8b95a5;margin-top:4px">…and ${q.quiet.length-25} more</div>`:''}</details>`;
}
// Season outlook: the rest of the season if it goes like the first part (an average per race carried forward, not a prediction).
function weekOutlookCard(d){
  const o=d.outlook; if(!o||!(o.zrl.length||o.drs.length||o.ladder.length)) return '';
  const cell=(a,b)=>`<td style="padding:4px 6px;color:#9ca3af">${a}</td><td style="padding:4px 6px;font-weight:700">${b}</td>`;
  return `<details class="card" style="padding:12px 16px;margin-bottom:16px"><summary style="cursor:pointer;font-weight:800;font-size:14px">📈 Season outlook</summary><div style="font-size:12px;color:#8b95a5;margin:6px 0">If the rest of the season goes like the start. An average carried forward, not a prediction; it needs two results before it says anything.</div>
    ${o.zrl.length?`<div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:8px 0 2px">ZRL</div><table style="font-size:12px;border-collapse:collapse;width:100%">${o.zrl.map(t=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:4px 6px">${esc(t.team)}</td>${t.projected!==null?cell(t.points+' pts from '+t.raced+' race'+(t.raced===1?'':'s'),'→ about '+t.projected)+`<td style="padding:4px 6px;color:#9ca3af">${t.trend?esc(t.trend):''}</td>`:`<td colspan="3" style="padding:4px 6px;color:#8b95a5">${esc(t.note)}</td>`}</tr>`).join('')}</table>`:''}
    ${o.drs.length?`<div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:8px 0 2px">DIRT</div><table style="font-size:12px;border-collapse:collapse;width:100%">${o.drs.map(t=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:4px 6px">${esc(t.team)} <span style="color:#8b95a5">${esc(t.division)}</span></td>${t.projected!==null?cell(t.points+' pts from '+t.played+' stage'+(t.played===1?'':'s'),'→ about '+t.projected)+`<td style="padding:4px 6px;color:#FBBF24">${t.heading.length?'⚠️ '+t.heading.map(esc).join(', ')+' heading for the cap':''}</td>`:`<td colspan="3" style="padding:4px 6px;color:#8b95a5">${esc(t.note)}</td>`}</tr>`).join('')}</table>`:''}
    ${o.ladder.length?`<div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:8px 0 2px">Ladder</div><table style="font-size:12px;border-collapse:collapse;width:100%">${o.ladder.map(t=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:4px 6px">${esc(t.team)}</td>${t.winRate!==null&&t.expectedWins!==null?cell(t.won+'–'+t.lost+' ('+t.winRate+'% won)','about '+t.expectedWins+' win'+(t.expectedWins===1?'':'s')+' from the '+t.scheduled+' scheduled'):`<td colspan="2" style="padding:4px 6px;color:#8b95a5">${t.played?t.won+'–'+t.lost+'. ':''}${esc(t.note||'No match scheduled')}</td>`}</tr>`).join('')}</table>`:''}</details>`;
}
// "Ask the club": plain words in, a plan out, nothing runs until it is confirmed.
let asst={ text:'', busy:false, plan:null, reply:'', problems:[], done:null, err:'' };
function weekAssistantCard(){
  const a=asst, btn='padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  return `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800;margin-bottom:6px">✨ Ask the club</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><input id="asst-in" class="inp" style="flex:1;min-width:220px" maxlength="800" placeholder="e.g. Move Ann Lee to Beta, then pick this week's Ladder line-up" value="${esc(a.text)}" oninput="asst.text=this.value" onkeydown="if(event.key==='Enter')assistantAsk()"/><button onclick="assistantAsk()" ${a.busy?'disabled':''} style="${btn}">${a.busy?'Thinking…':'Ask'}</button></div>
    ${a.err?`<div style="font-size:12px;color:#f87171;margin-top:8px">${esc(a.err)}</div>`:''}
    ${a.plan?`<div style="margin-top:10px;font-size:13px">${a.reply?esc(a.reply):''}</div>${a.plan.length?`<ol style="margin:8px 0 0 18px;font-size:13px">${a.plan.map(p=>`<li>${esc(p.text)}</li>`).join('')}</ol><button class="btn-cyan" style="width:auto;padding:6px 16px;font-size:12px;margin-top:10px" onclick="assistantRun()">Do this</button> <button onclick="asst.plan=null;renderWeek()" style="${btn};margin-top:10px">Cancel</button>`:'<div style="font-size:12px;color:#9ca3af;margin-top:6px">Nothing to do.</div>'}${a.problems.length?`<div style="font-size:12px;color:#FBBF24;margin-top:8px">Left out: ${a.problems.map(esc).join(' · ')}</div>`:''}`:''}
    ${a.done?`<div style="margin-top:10px;font-size:13px">${a.done.map(d=>`<div style="color:${d.ok?'#10B981':'#f87171'}">${d.ok?'✅':'⚠️'} ${esc(d.text)}${d.ok?'':': '+esc(d.error)}</div>`).join('')}<div style="font-size:12px;color:#9ca3af;margin-top:4px">Undo any of it under "What the automation did".</div></div>`:''}
    <div style="font-size:11px;color:#8b95a5;margin-top:8px">It can move a ZRL rider, set a ZRL captain, run the ZRL fixes, and pick the next Ladder line-up or DIRT scoring four. It shows you the plan first.</div></div>`;
}
async function assistantAsk(){
  if(asst.text.trim().length<3||asst.busy) return;
  asst={ ...asst, busy:true, plan:null, done:null, err:'' }; renderWeek();
  try{ const r=await fetch('/api/assistant',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ message:asst.text })}); const d=await r.json(); if(!r.ok) throw new Error(d.error||'Could not ask.'); asst={ ...asst, busy:false, plan:d.plan, reply:d.reply, problems:d.problems||[] }; }
  catch(e){ asst={ ...asst, busy:false, err:e.message }; }
  renderWeek(); const el=document.getElementById('asst-in'); if(el) el.focus();
}
async function assistantRun(){
  const plan=asst.plan; if(!plan||!plan.length) return;
  try{ const r=await fetch('/api/assistant/run',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ plan })}); const d=await r.json(); if(!r.ok) throw new Error(d.error||'Could not do that.'); asst={ ...asst, plan:null, text:'', done:d.done }; }
  catch(e){ asst={ ...asst, err:e.message }; }
  zrlReady=null; loadWeek();
}
// Race day: what is on within a day, who has said they are in the pen. Refreshes every minute while the page is open.
setInterval(()=>{ const pg=document.getElementById('page-week'); if(pg&&pg.classList.contains('active')&&!document.hidden&&(weekData&&(weekData.live||[]).length)) loadWeek(); },120000);
async function weekSwap(kind,id,out,inn){
  if(!confirm('Swap them in? The line-up is changed straight away and the swap is not posted to Discord.')) return;
  try{ const r=await fetch('/api/live/swap',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ kind, id, out, in:inn })}); if(!r.ok){ const d=await r.json().catch(()=>({})); alert(d.error||'Could not swap.'); return; } }catch(e){ alert('Could not reach the server.'); return; }
  loadWeek();
}
async function weekPen(kind,id,zwid,on){
  try{ const r=await fetch('/api/live/checkin',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ kind, id, zwid, in:on })}); if(!r.ok){ const d=await r.json().catch(()=>({})); alert(d.error||'Could not save that.'); return; } }catch(e){ alert('Could not reach the server.'); return; }
  loadWeek();
}
function weekLiveCard(d){
  const ev=d.live||[]; if(!ev.length) return '';
  const ans={yes:'✅',maybe:'🤔',no:'❌','':'·'};
  return `<div class="card" style="padding:14px 16px;margin-bottom:16px;border-color:rgba(var(--accent-rgb),0.35)"><div style="font-weight:800;margin-bottom:4px">🏁 Race day <span style="font-size:12px;font-weight:600;color:#9ca3af">${ev.length} on in the next day</span></div>
    ${ev.map(e=>{ const label=e.status==='started'?'started '+Math.abs(e.minutes)+' min ago':e.minutes>=90?'in '+Math.round(e.minutes/60)+' h':'in '+e.minutes+' min'; const col=e.status==='later'?'#9ca3af':e.late.length?'#FBBF24':'#10B981';
      return `<div style="padding:10px 0;border-top:1px solid rgba(255,255,255,0.06)"><div style="display:flex;gap:8px;align-items:baseline;flex-wrap:wrap"><b style="font-size:14px">${esc(e.title)}</b><span style="font-size:12px;color:${col}">${esc(label)} · ${e.ready} of ${e.need} in the pen</span>${e.link?`<a href="${esc(e.link)}" target="_blank" rel="noopener" style="font-size:12px;color:var(--accent)">private event →</a>`:''}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">${e.riders.map(r=>`<span style="display:inline-flex;gap:6px;align-items:center;padding:3px 10px;border-radius:99px;font-size:12px;border:1px solid ${r.inPen?'rgba(16,185,129,0.5)':e.status!=='later'&&r.role!=='reserve'?'rgba(251,191,36,0.5)':'rgba(255,255,255,0.12)'};background:${r.inPen?'rgba(16,185,129,0.12)':'transparent'}">${ans[r.answer]||'·'} ${rn(r.name,r.zwid,'',true)}${r.role&&r.role!=='starter'?`<span style="color:#8b95a5">${esc(r.role)}</span>`:''}<button title="${r.inPen?'Mark as not in the pen':'Mark as in the pen'}" onclick="weekPen('${esc(e.kind)}','${esc(e.id)}','${esc(r.zwid)}',${!r.inPen})" style="background:none;border:none;cursor:pointer;color:${r.inPen?'#34d399':'#8b95a5'};padding:0">${r.inPen?'🏁':'○'}</button></span>`).join('')}</div>
      ${e.status!=='later'&&e.late.length?`<div style="font-size:12px;color:#FBBF24;margin-top:6px">⏳ Not in the pen yet: ${e.late.map(esc).join(', ')}</div>`:''}
      ${e.status!=='later'&&e.lateIds.length&&e.bench.length?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">${e.lateIds.flatMap((z,i)=>e.bench.slice(0,2).map(b=>`<button onclick="weekSwap('${esc(e.kind)}','${esc(e.id)}','${esc(z)}','${esc(b.zwid)}')" style="padding:4px 10px;font-size:12px;border-radius:6px;cursor:pointer;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(251,191,36,0.5)">🔁 ${esc(e.late[i])} → ${esc(b.name)}</button>`)).join('')}</div>`:''}</div>`; }).join('')}</div>`;
}
// One card per series: all fine, or the one thing that is next.
function weekSeriesStrip(d){
  if(!d.series) return '';
  const ico={ok:'✅',warn:'🟡',todo:'⚪',idle:'·'}, col={ok:'#10B981',warn:'#FBBF24',todo:'#9ca3af',idle:'#8b95a5'};
  return `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px;margin-bottom:16px">${d.series.map(s=>`<button onclick="weekGo('${esc(s.go)}')" style="text-align:left;cursor:pointer;padding:12px 14px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid ${s.state==='ok'?'rgba(16,185,129,0.3)':s.state==='warn'?'rgba(251,191,36,0.4)':'rgba(255,255,255,0.1)'};color:#e5e7eb"><div style="font-size:13px;font-weight:800">${ico[s.state]} ${esc(s.label)}</div><div style="font-size:12px;color:${col[s.state]};margin-top:4px">${esc(s.text)}</div></button>`).join('')}</div>`;
}
// What the automatic steps changed, newest first, each with a way back.
function weekAutoCard(d){
  const list=d.auto||[]; if(!list.length) return '';
  return `<details class="card" style="padding:12px 16px"><summary style="cursor:pointer;font-weight:800;font-size:14px">🤖 What the automation did <span style="font-size:12px;font-weight:600;color:#9ca3af">${list.length}</span></summary>
    <div data-filterable>${list.slice(0,20).map(e=>`<div style="display:flex;gap:10px;align-items:center;padding:8px 0;border-top:1px solid rgba(255,255,255,0.06);font-size:12px"><div style="flex:1;min-width:0"><b>${esc(e.series)}</b> · ${esc(e.summary)}<div style="color:#8b95a5">${esc(new Date(e.ts).toLocaleString(undefined,{timeZone:tzZone(),day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))} · ${esc(e.by)}${e.undone?' · undone':''}</div></div>${e.undone?'':`<button onclick="weekUndo('${esc(e.id)}')" style="flex:none;padding:4px 10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.15);border-radius:6px;color:#e5e7eb;font-size:12px;cursor:pointer">Undo</button>`}</div>`).join('')}</div></details>`;
}
async function weekUndo(id){
  if(!confirm('Put things back as they were before this step? Anything changed by hand since then on the same riders, teams or matches will be overwritten.')) return;
  try{ const r=await fetch('/api/auto/undo',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ id })}); const d=await r.json().catch(()=>({})); if(!r.ok) throw new Error(d.error||('HTTP '+r.status)); }catch(e){ alert(e.message); return; }
  zrlReady=null; try{ zrlData=null; }catch(e){} loadWeek();
}

// ── My Discord (riders): save your Discord ID, confirm it with a code, switch club messages on or off ──
let myDiscord=null, myDiscordMsg='';
async function dcCall(method,path,body){
  const r=await fetch(path,{method,headers:tttHeaders(),body:method==='GET'?undefined:JSON.stringify(body||{})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
  return d;
}
// Discord sends the rider back to /#discord=<outcome>.
(function(){ const m=/#discord=(\w+)/.exec(location.hash||''); if(!m) return; history.replaceState(null,'',location.pathname);
  const msg={ linked:'✓ Your Discord is linked.', denied:'You did not allow Discord, so nothing was linked.', expired:'That sign-in link expired. Please try again.', failed:'Discord did not confirm your account. Please try again.' }[m[1]]||'';
  window.addEventListener('load',()=>{ myDiscordMsg=msg; });
})();
// Notifications on this device (web push): for riders who do not use Discord, or who want a nudge on their phone. Only shown when the club has push set up.
let pushState=null;
async function fillPushSlots(){
  if(!document.querySelector('.push-slot')) return;
  if(!('serviceWorker' in navigator)||!('PushManager' in window)||role!=='member'){ document.querySelectorAll('.push-slot').forEach(el=>el.innerHTML=''); return; }
  try{ const r=await fetch('/api/push/status',{headers:tttHeaders()}); pushState=r.ok?await r.json():null; }catch(e){ pushState=null; }
  if(pushState){ try{ const reg=await navigator.serviceWorker.ready; pushState.here=!!(await reg.pushManager.getSubscription()); }catch(e){ pushState.here=false; } }
  renderPushSlots();
}
function renderPushSlots(){
  const d=pushState; document.querySelectorAll('.push-slot').forEach(el=>{
    if(!d||!d.configured){ el.innerHTML=''; return; }
    const denied=typeof Notification!=='undefined'&&Notification.permission==='denied';
    el.innerHTML=`<div class="card" style="padding:14px 16px"><div style="font-weight:800;margin-bottom:6px">🔔 Notifications on this device</div><div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Race reminders and line-up changes as a notification, even when the dashboard is closed. They respect the message kinds you switch off above.</div>
      ${denied?'<div style="font-size:12px;color:#FBBF24">Notifications are blocked for this site in your browser settings.</div>':`<button onclick="pushToggle()" style="padding:6px 14px;font-size:12px;background:${d.here?'rgba(255,255,255,0.05)':'rgba(var(--accent-rgb),0.12)'};color:${d.here?'#e5e7eb':'var(--accent)'};border:1px solid ${d.here?'rgba(255,255,255,0.15)':'rgba(var(--accent-rgb),0.4)'};border-radius:6px;cursor:pointer">${d.here?'Turn off on this device':'Turn on for this device'}</button>`}</div>`;
  });
}
async function pushToggle(){
  try{
    const reg=await navigator.serviceWorker.ready, existing=await reg.pushManager.getSubscription();
    if(existing){ await fetch('/api/push/unsubscribe',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ endpoint:existing.endpoint })}); await existing.unsubscribe(); }
    else{
      if(await Notification.requestPermission()!=='granted') return renderPushSlots();
      const pad='='.repeat((4-pushState.publicKey.length%4)%4), raw=atob((pushState.publicKey+pad).replace(/-/g,'+').replace(/_/g,'/'));
      const sub=await reg.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey:Uint8Array.from(raw,c=>c.charCodeAt(0)) });
      const j=sub.toJSON(), r=await fetch('/api/push/subscribe',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ endpoint:j.endpoint, keys:j.keys })});
      if(!r.ok){ await sub.unsubscribe(); const d=await r.json().catch(()=>({})); alert(d.error||'Could not turn notifications on.'); }
    }
  }catch(e){ alert('Could not change notifications on this device: '+e.message); }
  fillPushSlots();
}
async function fillDiscordSlots(){
  if(!document.querySelector('.discord-slot')) return;
  if(!myDiscord){ try{ myDiscord=await dcCall('GET','/api/me/discord'); }catch(e){ return; } }
  renderDiscordSlots();
}
function renderDiscordSlots(){
  const d=myDiscord; if(!d) return;
  const inp='background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.12);border-radius:8px;padding:8px 12px;color:white;font-size:13px';
  const btn='padding:7px 14px;font-size:12px;font-weight:700;border-radius:8px;cursor:pointer;background:rgba(88,101,242,0.18);color:#a5b4fc;border:1px solid rgba(88,101,242,0.5)';
  const ghost='padding:6px 12px;font-size:12px;border-radius:8px;cursor:pointer;background:none;color:#9ca3af;border:1px solid rgba(255,255,255,0.15)';
  let body;
  if(!d.linked) body=`<div style="font-size:13px;color:#9ca3af;margin-bottom:10px">Connect your Discord so the club can message you directly: reminders, line-ups and results. ${d.oauth?'You sign in with Discord, so there is nothing to copy. ':d.canVerify?'We send a code to your Discord to confirm it is you. ':''}You can switch messages off, or pick which kinds you want, whenever you like.</div>
    ${d.oauth?`<div style="margin-bottom:10px"><button onclick="dcConnect()" style="${btn};padding:9px 18px;font-size:13px">Connect with Discord</button></div><div style="font-size:11px;color:#8b95a5;margin-bottom:6px">Or enter your Discord ID by hand:</div>`:''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><input id="dc-id" inputmode="numeric" placeholder="Your Discord user ID (17 to 19 digits)" style="${inp};flex:1;min-width:220px"/><button onclick="dcSave()" style="${btn}">Save</button></div>
    <details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px;color:#8b95a5">Where do I find my Discord ID?</summary><ol style="font-size:12px;color:#9ca3af;margin:6px 0 0 18px;padding:0"><li>In Discord open <b>User Settings → Advanced</b> and turn on <b>Developer Mode</b>.</li><li>Right-click your own name anywhere and choose <b>Copy User ID</b>.</li><li>Paste it here. It is only digits, not your username.</li></ol></details>`;
  else if(!d.verified&&d.canVerify) body=`<div style="font-size:13px;color:#FBBF24;margin-bottom:8px">⏳ We sent a 6-digit code to your Discord (ID ${esc(d.id)}). Enter it to finish.</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><input id="dc-code" inputmode="numeric" maxlength="6" placeholder="6-digit code" style="${inp};width:150px"/><button onclick="dcVerify()" style="${btn}">Confirm</button><button onclick="dcResend()" style="${ghost}">Send a new code</button><button onclick="dcRemove()" style="${ghost}">Wrong ID? Remove</button></div>
    <div style="font-size:11px;color:#8b95a5;margin-top:6px">No message? Check you are in the CRYO-GEN Discord server and that “Allow direct messages from server members” is on.</div>`;
  else body=`<div style="font-size:13px;color:#10B981;margin-bottom:8px">${d.verified?'✅ Your Discord is linked':'✅ Saved'}${d.tag?' as <b>'+esc(d.tag)+'</b>':''}. <span style="color:#8b95a5">(ID ${esc(d.id)})</span></div>
    <label style="display:flex;gap:8px;align-items:center;font-size:13px;cursor:pointer"><input type="checkbox" ${d.dm?'checked':''} onchange="dcPrefs(this.checked)"/> Let the club message me on Discord</label>
    ${d.dm?`<div style="margin:8px 0 0 24px;font-size:12px;color:#9ca3af">What I want to hear about:${Object.entries(d.kinds||{}).map(([k,l])=>`<label style="display:flex;gap:8px;align-items:center;margin-top:4px;cursor:pointer;color:#d1d5db"><input type="checkbox" ${(d.prefs||{})[k]!==false?'checked':''} onchange="dcKind('${esc(k)}',this.checked)"/> ${esc(l.charAt(0).toUpperCase()+l.slice(1))}</label>`).join('')}</div>`:''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">${d.verified&&d.canVerify?`<button onclick="dcTest()" style="${btn}">Send me a test message</button>`:''}<button onclick="dcRemove()" style="${ghost}">Remove my Discord ID</button></div>`;
  document.querySelectorAll('.discord-slot').forEach(el=>{ el.innerHTML=`<div class="card" style="padding:14px 16px"><div style="font-weight:800;margin-bottom:6px">💬 Discord messages</div>${body}${myDiscordMsg?`<div style="font-size:12px;margin-top:8px;color:${myDiscordMsg.startsWith('✓')?'#10B981':'#f87171'}">${esc(myDiscordMsg)}</div>`:''}</div>`; });
}
async function fillCalSlots(){ return window.CryogenCalendarSettings.fill(dcCall,esc); }
function renderCalSlots(){ return window.CryogenCalendarSettings.render(esc); }
async function calAct(how,body,okMsg){ return window.CryogenCalendarSettings.act(how,body,okMsg,dcCall,esc); }
async function calCopy(){ return window.CryogenCalendarSettings.copy(esc); }
async function dcAct(fn,okMsg){ myDiscordMsg=''; try{ await fn(); if(okMsg) myDiscordMsg='✓ '+okMsg; }catch(e){ myDiscordMsg=e.message; } try{ myDiscord=await dcCall('GET','/api/me/discord'); }catch(e){ /* keep what we have */ } renderDiscordSlots(); }
function dcSave(){ const v=document.getElementById('dc-id').value.trim(); return dcAct(async()=>{ const r=await dcCall('POST','/api/me/discord',{ discordId:v }); myDiscordMsg=r.needsCode?'✓ Code sent. Check your Discord messages.':''; },''); }
function dcResend(){ return dcAct(async()=>{ await dcCall('POST','/api/me/discord',{ discordId:myDiscord.id }); },'A new code is on its way.'); }
function dcVerify(){ const c=document.getElementById('dc-code').value.trim(); return dcAct(()=>dcCall('POST','/api/me/discord/verify',{ code:c }),'Linked. Thank you!'); }
function dcPrefs(on){ return dcAct(()=>dcCall('POST','/api/me/discord/prefs',{ dm:on }),on?'The club can message you.':'The club will not message you on Discord.'); }
async function dcConnect(){ try{ const r=await dcCall('GET','/api/me/discord/start'); location.href=r.url; }catch(e){ myDiscordMsg=e.message; renderDiscordSlots(); } }
function dcKind(k,on){ return dcAct(()=>dcCall('POST','/api/me/discord/prefs',{ kinds:{ [k]:on } }),'Saved.'); }
function dcTest(){ return dcAct(()=>dcCall('POST','/api/me/discord/test',{}),'Sent. Check your Discord.'); }
function dcRemove(){ if(!confirm('Remove your Discord ID?')) return; return dcAct(()=>dcCall('POST','/api/me/discord/remove',{}),'Removed.'); }

// ── Comms (staff): a message to Discord for everyone, or for chosen members ───────────────
let commsKind='club', commsData=null, commsTpl=[], commsVars={}, commsTemplate='', commsErr='', commsAudience='all', commsSel=new Set(), commsQ='', commsMsg='', commsPing=false, commsResult=null, commsBusy=false;
async function commsCall(method,path,body){
  const r=await fetch(path,{method,headers:tttHeaders(),body:method==='GET'?undefined:JSON.stringify(body||{})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
  return d;
}
async function loadComms(){
  const el=document.getElementById('comms-content'); if(!el) return;
  try{ commsData=await commsCall('GET','/api/comms'); commsErr=''; }catch(e){ commsErr=e.message; }
  renderComms();
  try{ commsTpl=(await commsCall('GET','/api/comms/templates')).templates; renderComms(); }catch(e){ /* the page works without the templates */ }
}
function commsFromMembers(){
  commsAudience='members'; commsSel=new Set(mSel); commsResult=null;
  showTab('comms',document.getElementById('nav-comms'));
}
function commsPeople(){ return [...riders,...wpOnly].filter(m=>m.id!==undefined&&m.id!==null).map(m=>({ id:String(m.id), name:m.name||String(m.id) })).sort((a,b)=>a.name.localeCompare(b.name)); }
function renderComms(){
  const el=document.getElementById('comms-content'); if(!el) return;
  if(commsErr&&!commsData){ el.innerHTML=`<div class="card" style="padding:20px;color:#f87171">${esc(commsErr)}</div>`; return; }
  const d=commsData; if(!d) return;
  const listScroll=(document.getElementById('comms-list')||{}).scrollTop||0;
  const people=commsPeople(), q=commsQ.trim().toLowerCase();
  const inp='background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.12);border-radius:8px;padding:9px 12px;color:white;font-size:13px';
  const aud=(id,label,sub)=>`<label style="flex:1;min-width:180px;cursor:pointer;padding:10px 14px;border-radius:10px;border:1px solid ${commsAudience===id?'rgba(var(--accent-rgb),0.6)':'rgba(255,255,255,0.14)'};background:${commsAudience===id?'rgba(var(--accent-rgb),0.1)':'rgba(255,255,255,0.03)'}"><input type="radio" name="comms-aud" ${commsAudience===id?'checked':''} onchange="commsSetAudience('${id}')" style="margin-right:8px"/><b>${label}</b><div style="font-size:11px;color:#9ca3af;margin:2px 0 0 22px">${sub}</div></label>`;
  const row=m=>{ const linked=d.links[m.id], st=!linked?'':linked.dm===false?'<span style="font-size:11px;color:#f87171">opted out</span>':linked.verified?'<span style="font-size:11px;color:#10B981">✅ Discord linked</span>':'<span style="font-size:11px;color:#FBBF24">⏳ own ID, not verified</span>'; return `<div data-s="${esc((m.name+' '+m.id).toLowerCase())}" style="display:${!q||(m.name+' '+m.id).toLowerCase().includes(q)?'flex':'none'};gap:8px;align-items:center;padding:6px 8px;border-top:1px solid rgba(255,255,255,0.05);font-size:13px"><input type="checkbox" ${commsSel.has(m.id)?'checked':''} onchange="commsToggle('${esc(m.id)}',this.checked)"/><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${rn(m.name,m.id)}</span>${linked?st+((linked.off||[]).length?` <span style="font-size:11px;color:#9ca3af">· off: ${esc(linked.off.join(', '))}</span>`:''):'<span style="font-size:11px;color:#FBBF24">no Discord ID</span>'}<button data-id="${esc(m.id)}" onclick="commsLink(this.dataset.id)" style="padding:3px 8px;font-size:11px;background:rgba(255,255,255,0.05);color:#9ca3af;border:1px solid rgba(255,255,255,0.14);border-radius:6px">${linked?'Change':'Add ID'}</button></div>`; };
  const logRows=d.log.length?d.log.map(l=>`<tr style="border-top:1px solid rgba(255,255,255,0.06)"><td style="padding:6px 8px;font-size:12px;white-space:nowrap;color:#9ca3af">${esc(new Date(l.at).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))}</td><td style="padding:6px 8px;font-size:12px">${l.audience==='all'?'Everyone'+(l.ping?' (@everyone)':''):esc(l.count+' member'+(l.count===1?'':'s'))}${l.audience==='members'?` <span style="color:#8b95a5">${l.via==='dm'?'DM':'mention'}</span>`:''}</td><td style="padding:6px 8px;font-size:12px;color:#d1d5db">${esc(l.text)}</td><td style="padding:6px 8px;font-size:12px;color:${l.failed?'#FBBF24':'#10B981'};white-space:nowrap">${l.failed?l.ok+' sent, '+l.failed+' not':'sent'}</td></tr>`).join(''):`<tr><td colspan="4" style="padding:10px;font-size:13px;color:#8b95a5">Nothing sent yet.</td></tr>`;
  const result=commsResult?`<div class="card" style="padding:12px 14px;margin-top:12px;border-color:${commsResult.failed?'rgba(251,191,36,0.4)':'rgba(16,185,129,0.4)'}"><div style="font-weight:700;color:${commsResult.failed?'#FBBF24':'#10B981'}">${commsResult.audience==='all'?'✅ Sent to the club channel.':`${commsResult.sent} sent${commsResult.failed?`, ${commsResult.failed} not`:''} (${commsResult.via==='dm'?'direct messages':'mentioned in the club channel'})`}</div>${(commsResult.results||[]).filter(r=>!r.ok).map(r=>`<div style="font-size:12px;color:#9ca3af;margin-top:3px">• ${esc(r.name)}: ${esc(r.error||'not sent')}</div>`).join('')}</div>`:'';
  el.innerHTML=`<div style="margin-bottom:16px"><h2 style="font-size:20px;font-weight:900;margin-bottom:4px">💬 Comms</h2><p style="font-size:13px;color:#8b95a5">Send a message to Discord: everyone in the club channel, or chosen members.</p></div>
  <div class="card" style="padding:14px 16px;margin-bottom:12px;font-size:12px;color:#9ca3af">${d.channel?'✅ Club channel is set.':'⚠️ No club Discord channel is set (DISCORD_WEBHOOK_PUBLIC), so nothing can be posted there.'} ${d.dm?'✅ Direct messages are on: members get a private DM.':'ℹ️ Direct messages are off. Members are <b>@mentioned in the club channel</b> instead, so everyone in the channel sees the message. To send private DMs, add <b>DISCORD_BOT_TOKEN</b> in Hostinger.'}</div>
  ${commsAutoHtml(d)}${commsImportHtml(d)}${commsTemplatesHtml(d)}
  <div class="card" style="padding:16px"><label class="lbl">Who gets it</label>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">${aud('all','Everyone','One post in the club channel')}${aud('members','Chosen members',d.dm?'A private DM each':'An @mention in the channel')}</div>
    ${commsAudience==='members'?`<input id="comms-q" placeholder="Search members…" value="${esc(commsQ)}" oninput="commsSearch(this.value)" style="${inp};width:100%;margin-bottom:6px"/>
      <div id="comms-list" style="max-height:240px;overflow-y:auto;border:1px solid rgba(255,255,255,0.08);border-radius:8px">${people.map(row).join('')||'<div style="padding:10px;font-size:13px;color:#8b95a5">No members loaded yet.</div>'}</div>
      <div id="comms-sel" style="font-size:12px;color:#9ca3af;margin:8px 0 14px"></div>`:''}
    <label class="lbl">Type of message</label>
    <select onchange="commsKind=this.value" style="${inp};width:auto;margin-bottom:12px">${[['club','Club news'],['race','Race reminders'],['rides','Social rides']].map(([v,l])=>`<option value="${v}" ${commsKind===v?'selected':''}>${l}</option>`).join('')}</select>
    <div style="font-size:11px;color:#8b95a5;margin:-6px 0 12px">Members can switch off the kinds they do not want, so choose the one that fits.</div>
    <label class="lbl">Message <span id="comms-count" style="float:right;font-weight:400;text-transform:none"></span></label>
    <textarea id="comms-msg" maxlength="${d.limits.text}" oninput="commsInput(this.value)" placeholder="Write your message…" style="${inp};width:100%;min-height:110px;resize:vertical;font-family:inherit">${esc(commsMsg)}</textarea>
    <div style="font-size:11px;color:#8b95a5;margin-top:4px">It is signed “— CRYO-GEN staff”. Typed @mentions do not ping anyone.</div>
    ${commsAudience==='all'&&d.canPingEveryone?`<label style="display:flex;gap:8px;align-items:center;margin-top:10px;font-size:13px;cursor:pointer"><input type="checkbox" ${commsPing?'checked':''} onchange="commsPing=this.checked"/> Notify everyone (@everyone) <span style="color:#8b95a5;font-size:11px">administrators only</span></label>`:''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:14px"><button id="comms-send" onclick="commsSend()" ${commsBusy?'disabled':''} class="btn-cyan" style="width:auto;padding:10px 20px">Send</button>${waBtn('comms-msg',commsMsg,'Copy for WhatsApp')}</div>
    ${result}</div>
  <div class="card" style="padding:14px 16px;margin-top:16px;overflow-x:auto"><div style="font-weight:800;margin-bottom:6px">Recently sent</div><table style="width:100%;border-collapse:collapse"><tbody>${logRows}</tbody></table></div>`;
  const lst=document.getElementById('comms-list'); if(lst) lst.scrollTop=listScroll;
  commsRefreshBits();
}

// ── Import Discord IDs in bulk: from the server's member list (through the bot) or from a CSV file ──
let commsImp=null;
function commsImpShow(){ const el=document.getElementById('comms-imp'); if(el) el.innerHTML=commsImportBody(); }
function commsImportHtml(d){
  return `<div class="card" style="padding:14px 16px;margin-bottom:12px"><div style="font-weight:800;margin-bottom:4px">📥 Import Discord IDs</div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:10px">Get everyone's Discord ID into the app at once. Members are paired with riders by name and you confirm before anything is saved. Riders who connect themselves later replace an imported link with a verified one.</div>
    <div id="comms-imp">${commsImportBody()}</div></div>`;
}
function commsImportBody(){
  const easy=`<div style="margin-bottom:12px;padding:10px 12px;border-radius:10px;background:rgba(88,101,242,0.1);border:1px solid rgba(88,101,242,0.35);font-size:12px;line-height:1.5"><b>Easiest way: let members link themselves.</b> Matching names by hand is slow because Discord names rarely match Zwift names, and many Discord members are not riders at all. Instead, email the members who are not linked yet: they tap <i>Connect with Discord</i> once, and the link is verified. <div style="margin-top:8px"><button type="button" onclick="mailPrefillUnlinked()" style="padding:7px 14px;font-size:12px;font-weight:700;border-radius:8px;cursor:pointer;background:rgba(88,101,242,0.18);color:#a5b4fc;border:1px solid rgba(88,101,242,0.5)">✉️ Write that email now</button></div></div>`;
  const c=commsImp, b='padding:7px 14px;font-size:12px;font-weight:700;border-radius:8px;cursor:pointer;background:rgba(var(--accent-rgb),0.12);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.4)';
  const start=`<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><button onclick="commsImpFetch()" style="${b}">Fetch from the Discord server</button><label style="${b};display:inline-block">Upload a CSV file<input type="file" accept=".csv,.txt,text/csv" onchange="commsImpFile(this.files[0])" style="display:none"/></label>
    <span style="font-size:11px;color:#8b95a5">A CSV needs a column of Discord user IDs (17 to 19 digits) and, ideally, a name column.</span></div>`;
  if(!c) return easy+start;
  if(c.loading) return easy+start+'<div style="font-size:12px;color:#9ca3af;margin-top:10px">Asking Discord…</div>';
  if(c.error&&!c.rows) return start+`<div style="font-size:12px;color:#f87171;margin-top:10px">${esc(c.error)}</div>`;
  if(c.done) return start+`<div style="font-size:13px;margin-top:10px;color:#10B981">✓ Saved ${c.done.saved} link${c.done.saved===1?'':'s'}.${c.done.skipped.length?` <span style="color:#FBBF24">${c.done.skipped.length} not saved: ${esc(c.done.skipped.slice(0,4).map(x=>x.reason).join('; '))}${c.done.skipped.length>4?'…':''}</span>`:''}</div>`;
  const rows=c.rows.filter(r=>c.filter==='all'||r.status===c.filter||(c.filter==='linked'&&r.alreadyLinkedTo)||(c.filter==='conflict'&&r.conflict));
  const chip=(id,l,n)=>`<button onclick="commsImp.filter='${id}';commsImpShow()" style="padding:3px 11px;font-size:12px;border-radius:99px;cursor:pointer;border:1px solid ${c.filter===id?'rgba(var(--accent-rgb),0.5)':'rgba(255,255,255,0.12)'};background:${c.filter===id?'rgba(var(--accent-rgb),0.12)':'transparent'};color:${c.filter===id?'var(--accent)':'#9ca3af'}">${l} (${n})</button>`;
  const ridersList=(typeof riders!=='undefined'?riders:[]);
  const chosen=()=>Object.values(c.pick).filter(Boolean).length;
  const row=r=>{
    const pick=c.pick[r.discordId]||'', linked=r.alreadyLinkedTo;
    const opts=r.matches.map(m=>`<option value="${esc(m.zwid)}" ${pick===m.zwid?'selected':''}>${esc(m.name)}${m.score>=90?'':' (close)'}</option>`).join('');
    const who=pick&&!r.matches.some(m=>m.zwid===pick)?(ridersList.find(x=>String(x.id)===pick)||{name:pick}).name:'';
    return `<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:6px 8px 6px 0;font-size:12px"><b>${esc(r.discordName)}</b><div style="color:#8b95a5;font-size:10px">${esc(r.discordId)}</div>${r.conflict?`<div style="color:#FBBF24;font-size:10px">Same rider as ${esc(r.conflict)}: choose one</div>`:''}</td>
      <td style="padding:6px 0;font-size:12px">${linked?`<span style="color:#8b95a5">Already linked (Zwift ID ${esc(linked)})</span>`:`<select class="inp" onchange="commsImpPick('${esc(r.discordId)}',this.value)" style="width:auto;max-width:230px;font-size:12px"><option value="">— don't link —</option>${opts}${who?`<option value="${esc(pick)}" selected>${esc(who)}</option>`:''}</select> <input list="comms-imp-riders" placeholder="or search a rider…" onchange="commsImpSearch('${esc(r.discordId)}',this.value);this.value=''" style="width:140px;font-size:11px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.12);border-radius:6px;padding:4px 8px;color:white"/>`}</td></tr>`;
  };
  return start+`<div style="font-size:12px;color:#9ca3af;margin:12px 0 8px">${c.total} Discord members: <b style="color:#10B981">${c.counts.exact} matched</b>, ${c.counts.near} close, ${c.counts.none} with no match${c.counts.linked?`, ${c.counts.linked} already linked`:''}. ${chosen()} will be linked.</div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">${chip('all','All',c.rows.length)}${chip('exact','Matched',c.counts.exact)}${chip('near','Close',c.counts.near)}${chip('none','No match',c.counts.none)}${c.counts.linked?chip('linked','Linked',c.counts.linked):''}${c.conflicts?chip('conflict','⚠ Same rider twice',c.conflicts):''}</div>${c.saveError?`<div style="font-size:12px;color:#f87171;margin-bottom:8px">${esc(c.saveError)}</div>`:''}
    <datalist id="comms-imp-riders">${ridersList.slice(0,3000).map(x=>`<option value="${esc(x.name)} (${esc(String(x.id))})"></option>`).join('')}</datalist>
    <div style="max-height:340px;overflow:auto"><table style="width:100%;border-collapse:collapse">${rows.slice(0,400).map(row).join('')||'<tr><td style="padding:10px;color:#8b95a5;font-size:12px">Nothing in this view.</td></tr>'}</table>${rows.length>400?`<div style="font-size:11px;color:#8b95a5;padding:6px">Showing the first 400 of ${rows.length}: use the filters.</div>`:''}</div>
    <div style="display:flex;gap:8px;margin-top:10px;align-items:center;flex-wrap:wrap"><button class="btn-cyan" style="width:auto;padding:8px 18px" onclick="commsImpSave()" ${chosen()&&!c.saving?'':'disabled'}>${c.saving?'Saving…':'Save '+chosen()+' link'+(chosen()===1?'':'s')}</button><button onclick="commsImpCsv()" title="Download the Discord members in this view (names and IDs) as a spreadsheet file" style="padding:8px 14px;font-size:12px;font-weight:700;border-radius:8px;cursor:pointer;background:rgba(255,255,255,0.05);color:#9ca3af;border:1px solid rgba(255,255,255,0.12)">⬇ Download this list (CSV)</button><button onclick="commsImp=null;commsImpShow()" style="padding:7px 14px;font-size:12px;border-radius:8px;cursor:pointer;background:none;color:#9ca3af;border:1px solid rgba(255,255,255,0.15)">Cancel</button></div>`;
}
function commsImpCsv(){
  const c=commsImp; if(!c||!c.rows||!window.TableFilter) return;
  const rows=c.rows.filter(r=>c.filter==='all'||r.status===c.filter||(c.filter==='linked'&&r.alreadyLinkedTo)||(c.filter==='conflict'&&r.conflict));
  const ridersList=(typeof riders!=='undefined'?riders:[]), nameOf=z=>{ const r=ridersList.find(x=>String(x.id)===String(z)); return r?r.name:''; };
  const state=r=>r.alreadyLinkedTo?'already linked':r.status==='exact'?'matched':r.status==='near'?'close match':'no match';
  const out=[['Discord name','Discord ID','Status','Suggested or chosen rider','Zwift ID']];
  for(const r of rows){ const z=r.alreadyLinkedTo||c.pick[r.discordId]||''; out.push([r.discordName,r.discordId,state(r),z?(nameOf(z)||(r.matches.find(m=>String(m.zwid)===String(z))||{}).name||''):'',z]); }
  window.TableFilter.downloadCsv('cryogen-discord-members-'+new Date().toISOString().slice(0,10)+'.csv',out,[1]);
}
function commsImpLoaded(d){
  const pick=Object.fromEntries(d.rows.map(r=>[r.discordId,r.alreadyLinkedTo?'':r.pick]));
  // Two Discord members that both match one rider (an alt account, or two people with the same name): link neither until staff choose.
  const by={}; d.rows.forEach(r=>{ if(pick[r.discordId]) (by[pick[r.discordId]]=by[pick[r.discordId]]||[]).push(r); });
  let conflicts=0;
  Object.values(by).filter(g=>g.length>1).forEach(g=>g.forEach(r=>{ r.conflict=g.filter(x=>x!==r).map(x=>x.discordName).join(', '); pick[r.discordId]=''; conflicts++; }));
  commsImp={ ...d, filter:'all', pick, conflicts }; commsImpShow();
}
async function commsImpFetch(){
  commsImp={ loading:true }; commsImpShow();
  try{ commsImpLoaded(await commsCall('GET','/api/comms/discord-members')); }catch(e){ commsImp={ error:e.message }; commsImpShow(); }
}
// Reads a CSV: finds the column of 17 to 19 digit IDs and a name column (a header such as name, nickname, display name or username, else the first text column).
function commsImpParse(textIn){
  const rows=[]; for(const line of String(textIn).replace(/^﻿/,'').split(/\r?\n/)){ if(!line.trim()) continue; const cells=[]; let cur='', q=false; const sep=line.includes('\t')?'\t':line.includes(';')&&!line.includes(',')?';':',';
    for(const ch of line){ if(ch==='"') q=!q; else if(ch===sep&&!q){ cells.push(cur.trim()); cur=''; } else cur+=ch; } cells.push(cur.trim()); rows.push(cells.map(c=>c.replace(/^="?(\d+)"?$/,'$1'))); }
  if(!rows.length) return [];
  const idCol=(()=>{ const n=Math.max(...rows.map(r=>r.length)); let best=-1,cnt=0; for(let i=0;i<n;i++){ const c=rows.filter(r=>/^\d{15,25}$/.test(r[i]||'')).length; if(c>cnt){ cnt=c; best=i; } } return best; })();
  if(idCol<0) return [];
  const head=rows[0].map(x=>x.toLowerCase()), isHead=!/^\d{15,25}$/.test(rows[0][idCol]||'');
  let nameCol=head.findIndex((x,i)=>i!==idCol&&/nick|display|global|name|member/.test(x)&&!/user ?name|^username$/.test(x)); if(nameCol<0) nameCol=head.findIndex((x,i)=>i!==idCol&&/user/.test(x));
  if(nameCol<0) nameCol=rows[1||0].findIndex((x,i)=>i!==idCol&&x&&!/^\d+$/.test(x));
  return rows.slice(isHead?1:0).filter(r=>/^\d{15,25}$/.test(r[idCol]||'')).map(r=>({ id:r[idCol], name:nameCol>=0?r[nameCol]||'':'' }));
}
async function commsImpFile(f){
  if(!f) return; commsImp={ loading:true }; commsImpShow();
  try{
    const list=commsImpParse(await f.text()); if(!list.length) throw new Error('No Discord user IDs (17 to 19 digits) were found in that file.');
    commsImpLoaded(await commsCall('POST','/api/comms/discord-match',{ members:list }));
  }catch(e){ commsImp={ error:e.message }; commsImpShow(); }
}
function commsImpPick(id,z){ commsImp.pick[id]=z; commsImpShow(); }
function commsImpSearch(id,v){ const m=/\((\d{1,12})\)\s*$/.exec(v||''); if(m){ commsImp.pick[id]=m[1]; commsImpShow(); } }
async function commsImpSave(){
  const picks=Object.entries(commsImp.pick).filter(([,z])=>z), seen={}, dup=[];
  picks.forEach(([id,z])=>{ if(seen[z]) dup.push(z); seen[z]=1; });
  if(dup.length){
    const names=[...new Set(dup)].slice(0,6).map(z=>((typeof riders!=='undefined'?riders:[]).find(x=>String(x.id)===z)||{name:z}).name);
    commsImp.saveError='These riders are chosen for more than one Discord member: '+names.join(', ')+(dup.length>6?'…':'')+'. Choose one each (or "don\'t link") and save again.'; commsImpShow(); return;
  }
  const tag=id=>(commsImp.rows.find(r=>r.discordId===id)||{}).discordName||'';
  const links=picks.map(([id,z])=>({ zwid:z, discordId:id, tag:tag(id) }));
  commsImp.saveError=''; commsImp.saving=true; commsImpShow();
  const total={ saved:0, skipped:[] };
  try{
    for(let i=0;i<links.length;i+=300){   // in batches, so each request stays a sensible size
      const r=await commsCall('POST','/api/comms/import',{ links:links.slice(i,i+300) });
      total.saved+=r.saved; total.skipped.push(...r.skipped);
    }
    commsImp={ done:total }; try{ commsData=await commsCall('GET','/api/comms'); }catch(e){} renderComms();
  }catch(e){ commsImp.saving=false; commsImp.saveError=(total.saved?total.saved+' saved before it stopped. ':'')+e.message; commsImpShow(); }
}
function commsAutoHtml(d){
  if(!d.auto) return commsSlashHtml();
  const on=d.auto.nudge;
  return `<div class="card" style="padding:12px 16px;margin-bottom:12px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:240px"><div style="font-weight:800;font-size:13px">⏰ Automatic reminder ${on?'<span style="color:#10B981;font-size:12px">on</span>':'<span style="color:#9ca3af;font-size:12px">off</span>'}</div><div style="font-size:12px;color:#9ca3af;margin-top:2px">The day before a ZRL race or Ladder match, riders who have not answered get one direct message. It skips anyone not linked, opted out, or who turned race reminders off.${d.dm?'':' <b style="color:#FBBF24">Needs the Discord bot first.</b>'}</div></div>${d.auto.canChange?`<button onclick="commsAuto(${!on})" style="padding:7px 14px;font-size:12px;font-weight:700;border-radius:8px;cursor:pointer;border:1px solid rgba(255,255,255,0.18);background:${on?'rgba(255,255,255,0.05)':'rgba(var(--accent-rgb),0.14)'};color:${on?'#e5e7eb':'var(--accent)'}">${on?'Turn off':'Turn on'}</button>`:'<span style="font-size:11px;color:#8b95a5">Administrators can change this</span>'}</div>`+commsSlashHtml();
}
function commsSlashHtml(){
  if(role!=='admin') return '';
  return `<div class="card" style="padding:12px 16px;margin-bottom:12px"><div style="font-weight:800;font-size:13px">⌨️ Discord slash commands</div><div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">Riders with a linked Discord can type /week, /recap, /badges and /answer. Needs the bot token, the application's client ID and the Interactions Endpoint URL saved in the Discord developer portal. Press the button once, and again whenever the commands change.</div><button type="button" class="btn-cyan" style="width:auto;padding:6px 14px;font-size:12px" onclick="commsSlashRegister(this)">Register the commands</button> <span id="slash-msg" role="status" style="font-size:12px;color:#8b95a5"></span></div>`;
}
async function commsSlashRegister(btn){
  const m=document.getElementById('slash-msg'); btn.disabled=true; m.textContent='Registering…';
  try{ const d=await commsCall('POST','/api/discord/register-commands',{}); m.textContent=`Done: ${d.registered} commands are live (they can take a minute to appear).`; }catch(e){ m.textContent=e.message; }
  btn.disabled=false;
}
async function commsAuto(on){ try{ await commsCall('POST','/api/comms/auto',{ nudge:on }); commsData=await commsCall('GET','/api/comms'); renderComms(); }catch(e){ alert(e.message); } }
function commsTemplatesHtml(d){
  const reach=d.stats?`<span style="color:#8b95a5;font-size:12px;font-weight:400"> · ${d.stats.linked} member${d.stats.linked===1?' has':'s have'} a Discord ID saved (${d.stats.verified} verified)</span>`:'';
  if(!commsTpl.length) return `<div style="font-size:12px;color:#8b95a5;margin-bottom:12px">Ready-made reminders${reach}</div>`;
  const card=t=>{ const n=t.audience==='all'?null:t.recipients.length; const none=n===0;
    return `<button onclick="commsUseTemplate('${esc(t.id)}')" ${none?'disabled':''} style="text-align:left;padding:10px 12px;border-radius:10px;cursor:${none?'default':'pointer'};opacity:${none?.55:1};border:1px solid ${commsTemplate===t.id?'rgba(var(--accent-rgb),0.6)':'rgba(255,255,255,0.14)'};background:${commsTemplate===t.id?'rgba(var(--accent-rgb),0.1)':'rgba(255,255,255,0.03)'};color:#e5e7eb"><div style="font-weight:700;font-size:13px">${esc(t.title)}</div><div style="font-size:11px;color:#9ca3af;margin-top:2px">${esc(t.hint)}</div><div style="font-size:12px;margin-top:4px;color:${none?'#8b95a5':'var(--accent)'}">${n===null?'To the club channel':none?'Nobody to remind right now':n+' member'+(n===1?'':'s')}</div></button>`; };
  return `<div style="margin-bottom:12px"><div style="font-size:12px;font-weight:800;margin-bottom:6px">Ready-made reminders${reach}</div><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:8px">${commsTpl.map(card).join('')}</div></div>`;
}
function commsUseTemplate(id){
  const t=commsTpl.find(x=>x.id===id); if(!t) return;
  commsTemplate=id; commsKind=t.kind||'club'; commsResult=null; commsMsg=t.text; waStore['comms-msg']=t.text; commsPing=false;
  if(t.audience==='all'){ commsAudience='all'; commsSel=new Set(); commsVars={}; }
  else{ commsAudience='members'; commsSel=new Set(t.recipients.map(r=>r.zwid)); commsVars=Object.fromEntries(t.recipients.filter(r=>r.vars).map(r=>[r.zwid,r.vars])); commsNames=Object.fromEntries(t.recipients.map(r=>[r.zwid,r.name])); }
  renderComms();
  if(t.note) waToast(t.note);
}
let commsNames={};
function commsRefreshBits(){
  const cnt=document.getElementById('comms-count'); if(cnt&&commsData) cnt.textContent=commsMsg.length+' / '+commsData.limits.text;
  const sel=document.getElementById('comms-sel');
  if(sel){ const names=new Map([...Object.entries(commsNames),...commsPeople().map(m=>[m.id,m.name])]); const list=[...commsSel]; sel.innerHTML=list.length?`<b style="color:#e5e7eb">${list.length} selected</b>${list.length>commsData.limits.members?` <span style="color:#f87171">(at most ${commsData.limits.members} at a time)</span>`:''}: ${list.slice(0,12).map(id=>esc(names.get(id)||id)).join(', ')}${list.length>12?' and '+(list.length-12)+' more':''} <a href="#" onclick="commsSel.clear();renderComms();return false" style="color:var(--accent);margin-left:6px">clear</a>${(()=>{ const miss=list.filter(id=>!(commsData.links||{})[id]).length; return miss?`<div style="color:#FBBF24;margin-top:4px">${miss} of them ${miss===1?'has':'have'} no Discord ID yet, so ${miss===1?'will':'will'} be skipped.</div>`:''; })()}`:'Nobody picked yet.'; }
  const b=document.getElementById('comms-send'); if(b) b.textContent=commsBusy?'Sending…':(commsAudience==='all'?'Send to everyone':'Send to '+(commsSel.size||'…')+' member'+(commsSel.size===1?'':'s'));
}
function commsSetAudience(a){ commsAudience=a; commsResult=null; renderComms(); }
function commsToggle(id,on){ if(on) commsSel.add(id); else commsSel.delete(id); commsRefreshBits(); }
function commsSearch(v){ commsQ=v; const q=v.trim().toLowerCase(); document.querySelectorAll('#comms-list [data-s]').forEach(r=>{ r.style.display=!q||r.dataset.s.includes(q)?'flex':'none'; }); }
function commsInput(v){ commsMsg=v; waStore['comms-msg']=v; commsRefreshBits(); }
async function commsLink(id){
  const cur=((commsData.links||{})[id]||{}).id||'';
  const v=prompt('Discord user ID for this member (17 to 19 digits). In Discord turn on Developer Mode, right-click the member, Copy User ID.\n\nLeave empty to remove it.',cur); if(v===null) return;
  try{ const r=await commsCall('POST','/api/comms/link',{ zwid:id, discordId:v.trim() }); if(r.discordId) commsData.links[id]={ id:r.discordId, self:false, verified:true, dm:true }; else delete commsData.links[id]; }catch(e){ alert(e.message); }
  renderComms();
}
async function commsSend(){
  const message=commsMsg.trim(); if(!message){ alert('Write a message first.'); return; }
  const all=commsAudience==='all', ids=[...commsSel];
  if(!all&&!ids.length){ alert('Pick at least one member.'); return; }
  const where=all?'everyone in the club channel'+(commsPing?' and notify @everyone':''):ids.length+' member'+(ids.length===1?'':'s')+(commsData.dm?' by direct message':', mentioned in the club channel');
  if(!confirm('Send this to '+where+'?\n\n'+message.slice(0,300))) return;
  commsBusy=true; renderComms();
  try{
    commsResult=await commsCall('POST','/api/comms/send',{ audience:all?'all':'members', zwids:ids, message, pingEveryone:all&&commsPing, vars:commsVars, template:commsTemplate, kind:commsKind });
    if(!commsResult.failed){ commsMsg=''; waStore['comms-msg']=''; commsPing=false; commsTemplate=''; commsVars={}; if(!all) commsSel.clear(); }
    else commsSel=new Set((commsResult.results||[]).filter(r=>!r.ok).map(r=>r.zwid));   // the ones that did not get it stay picked
  }catch(e){ commsBusy=false; alert('Not sent: '+e.message); renderComms(); return; }
  commsBusy=false;
  try{ commsData=await commsCall('GET','/api/comms'); commsTpl=(await commsCall('GET','/api/comms/templates')).templates; }catch(e){ /* the log refreshes next time */ }
  renderComms();
}

// ── Share to WhatsApp (staff) ───────────────────────────────────────────────────────────
// WhatsApp has no way to post into a Community for us, so each message is built here and staff send it: "WhatsApp" opens WhatsApp with the text
// ready (pick the Community or group), "Copy" puts it on the clipboard. Private Zwift event links are never put in these messages.
const waStore={}, WA_URL_MAX=1900;
const waDay=ms=>new Date(ms).toLocaleString('en-GB',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'Europe/London'})+' UK';
const waSite=()=>location.origin;
function waBtn(key,text,label){
  key=String(key).replace(/[^a-z0-9_-]/gi,'_'); waStore[key]=text;
  const b='padding:5px 12px;font-size:12px;border-radius:6px;cursor:pointer;border:1px solid rgba(37,211,102,0.45);background:rgba(37,211,102,0.1);color:#25D366';
  return `<span style="display:inline-flex;gap:4px"><button type="button" onclick="event.stopPropagation();waShare('${key}')" title="Opens WhatsApp with this message ready. Pick the Community or group." style="${b}">💬 ${esc(label||'WhatsApp')}</button><button type="button" onclick="event.stopPropagation();waCopy('${key}')" style="${b};border-color:rgba(255,255,255,0.15);background:rgba(255,255,255,0.05);color:#e5e7eb">📋 Copy</button></span>`;
}
function waToast(msg){
  let t=document.getElementById('wa-toast');
  if(!t){ t=document.createElement('div'); t.id='wa-toast'; t.style.cssText='position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#0f1623;border:1px solid rgba(37,211,102,0.5);color:#e5e7eb;padding:10px 16px;border-radius:10px;font-size:13px;z-index:300;max-width:90vw'; document.body.appendChild(t); }
  t.textContent=msg; t.style.display='block'; clearTimeout(t._h); t._h=setTimeout(()=>{ t.style.display='none'; },3500);
}
async function waCopy(k,quiet){
  const text=waStore[k]||''; let ok=false;
  try{ await navigator.clipboard.writeText(text); ok=true; }catch(e){
    const ta=document.createElement('textarea'); ta.value=text; ta.style.cssText='position:fixed;opacity:0'; document.body.appendChild(ta); ta.select();
    try{ ok=document.execCommand('copy'); }catch(e2){ /* nothing more to try */ } ta.remove();
  }
  if(!quiet) waToast(ok?'Copied. Paste it into WhatsApp.':'Could not copy. Select the text and copy it by hand.');
  return ok;
}
async function waShare(k){
  const text=waStore[k]||''; const url='https://wa.me/?text='+encodeURIComponent(text);
  if(url.length>WA_URL_MAX){ const ok=await waCopy(k,true); waToast(ok?'That message is too long to open directly, so it is copied. Paste it into WhatsApp.':'That message is too long to open directly.'); return; }
  window.open(url,'_blank','noopener');
}
// Names and titles go into the message as plain text: line breaks and WhatsApp's own formatting characters are taken out so a name cannot bend the layout.
const waT=v=>String(v==null?'':v).replace(/[\r\n]+/g,' ').replace(/[*_~`]/g,'').trim();
const waNames=list=>list.filter(Boolean).map(waT).join(', ');
function waLadderText(m){
  const route=m.route&&(m.route.name||m.route.km||m.route.minutes)?[m.route.name,m.route.km?m.route.km+' km':'',m.route.minutes?'about '+m.route.minutes+' min':''].filter(Boolean).join(' · '):'';
  const five=(m.lineupInfo||[]).map(r=>r.name+(r.cat?' ('+r.cat+')':''));
  return [`🪜 *Ladder: ${waT(m.teamName||'CRYO-GEN')} v ${waT(m.opponent)}*`, m.at?`🗓️ ${ladderWhen(m.at)}`:'🗓️ Date and time to be agreed', route&&`🗺️ ${route}`,
    five.length?`*Our five:* ${waNames(five)}`:(m.upcoming?'Looking for riders: can you ride? Tell the staff.':''), m.result?`${m.result.won?'🏆 Won':'Lost'} ${m.result.ourPoints}–${m.result.theirPoints}`:'',
    'The private event link is on the dashboard for the line-up.', waSite()].filter(Boolean).join('\n');
}
function waDrsText(st){
  const s=drs.season||{}, roles=st.roles||{}, names=Object.fromEntries((drs.squad||[]).map(r=>[r.zwid,r.name]));
  const sc=Object.keys(roles).filter(z=>roles[z]==='scorer'&&names[z]).map(z=>names[z]), sp=Object.keys(roles).filter(z=>roles[z]==='support'&&names[z]).map(z=>names[z]);
  return [`🏜️ *DIRT Series${drs.teams&&drs.teams.length>1?' ('+waT(drs.team.name)+')':''}: Stage ${st.n} · ${drs.types[st.type]||st.type}${st.route?' · '+waT(st.route):''}*`, `🗓️ ${drsWhen(st.startMs)}${s.slot?' · '+s.slot:''}`, st.km?`📏 ${st.km} km`:'',
    sc.length?`🎯 *Scoring ${s.scorers||4}:* ${waNames(sc)}`:'', sc.length?`🛡️ *Support:* ${sp.length?waNames(sp):'—'}`:'', st.tactics?`💡 ${st.tactics}`:'',
    st.result?`🏆 Team ${st.result.teamPoints} pts`:'', 'The private event link is on the dashboard for the squad.'].filter(Boolean).join('\n');
}
function waLadderResultText(m){
  const r=m.result, pos=r.positions||{}, rows=(m.lineupInfo||[]).filter(x=>pos[x.zwid]).sort((a,b)=>pos[a.zwid]-pos[b.zwid]);
  return [`${r.won?'🏆':'🏁'} *Ladder result: ${waT(m.teamName||'CRYO-GEN')} v ${waT(m.opponent)}*`, `${r.won?'We won':'They won this one'}, ${r.ourPoints} to ${r.theirPoints}.`, rows.map(x=>ordinal(pos[x.zwid])+' '+waT(x.name)).join('\n'), waSite()].filter(Boolean).join('\n');
}
function waDrsResultText(st){
  const names=Object.fromEntries((drs.squad||[]).map(r=>[r.zwid,r.name])), rs=st.result.riders||{}, sc=new Set(st.result.scorers||[]);
  const rows=Object.keys(rs).filter(z=>rs[z].pos).sort((a,b)=>rs[a].pos-rs[b].pos);
  return [`🏁 *DIRT Series${drs.teams&&drs.teams.length>1?' ('+waT(drs.team.name)+')':''}: Stage ${st.n} result*`, `Team ${st.result.teamPoints} pts`, rows.map(z=>(sc.has(z)?'⭐ ':'')+'P'+rs[z].pos+' '+waT(names[z]||z)+(rs[z].pts?' · '+rs[z].pts+' pts':'')).join('\n'), '⭐ = points counted', waSite()].filter(Boolean).join('\n');
}
function waRideText(ride,count,max){
  return [`🚴 *${waT(ride.title)}*`, `🗓️ ${new Date(ride.date+'T00:00:00').toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long'})}${ride.time?' · '+ride.time:''}`,
    [ride.route&&'📍 '+waT(ride.route), ride.dist&&'📏 '+waT(ride.dist), ride.pace&&'⚡ '+waT(ride.pace)].filter(Boolean).join('  '), waT(ride.desc), `👥 ${count}${max?'/'+max:''} signed up`,
    safeUrl(ride.link)?`Zwift event: ${safeUrl(ride.link)}`:'', `RSVP: ${waSite()}`].filter(Boolean).join('\n');
}
function waCoverText(){
  if(!cover) return '';
  const horizon=Date.now()+14*86400000, lines=[];
  for(const s of cover.series) for(const o of s.occurrences){
    if(o.cancelled||o.startMs>horizon||o.startMs<Date.now()-3*3600000) continue;
    const need=(o.gaps||[]).filter(g=>g==='leader'||g==='sweeper'); if(!need.length) continue;
    lines.push(`• ${new Date(o.startMs).toLocaleString('en-GB',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:s.zone||'Europe/London'})}: ${waT(s.title)}${s.pace?' ('+waT(s.pace)+')':''} needs ${need.join(' and ')}`);
  }
  return lines.length?`🚴 *Ride cover needed (next 2 weeks)*\n${lines.slice(0,20).join('\n')}\nApproved leaders and sweepers can offer at ${waSite()}`:'';
}
function waTttText(d,open){
  const w=d.week;
  if(open) return [`🏁 *${waT(w.title)}: sign-ups are open*`, w.closesAt?`Closes ${waDay(Date.parse(w.closesAt))}`:'', `Sign up: ${waSite()}`].filter(Boolean).join('\n');
  const by={}; d.signups.forEach(s=>(d.assign[tttKey(s.name)]||[]).forEach(id=>(by[id]=by[id]||[]).push(s.name)));
  const teams=w.teams.filter(t=>(by[t.id]||[]).length);
  return [`🏁 *${waT(w.title)}: teams*${w.published?'':' (not published yet)'}`, ...teams.map(t=>`\n*${waT(t.name)}*${t.level?' ('+t.level+')':''}\n${waNames(by[t.id].sort())}`), `\n${waSite()}`].join('\n');
}
function waZrlTeamText(t,riders,r){
  const zone=((r.regions||[]).find(z=>z.id===t.region)||{}).name||t.region;
  const list=[...riders].sort((a,b)=>(b.captain-a.captain)||a.name.localeCompare(b.name)).map(x=>(x.zwid&&x.zwid===t.captain?'⭐ ':'')+waT(x.name)+(x.commit==='reserve'?' (reserve)':''));
  return [`🚀 *ZRL ${waT(r.name)}: ${waT(t.name)}*`, [t.division,t.grade,t.league].filter(Boolean).join(' · '), `🌍 ${zone}${t.slot?' · 🕒 '+t.slot:''}`, t.captain?`Captain: ${waT(t.captainName||t.captain)}`:'', list.length?`*Riders:* ${waNames(list)}`:'', waSite()].filter(Boolean).join('\n');
}
function waZrlAllText(d,st){
  const r=d.round, teams=r.teams.filter(t=>(st.by[t.id]||[]).length);
  return [`🚀 *ZRL ${waT(r.name)}: teams*${r.published?'':' (not published yet)'}`, ...teams.map(t=>'\n'+waZrlTeamText(t,st.by[t.id],r).split('\n').slice(0,-1).join('\n')), `\n${waSite()}`].join('\n');
}
function waZrlOpenText(r){
  return [`🚀 *ZRL ${waT(r.name)}: sign-ups are open*`, `${r.weeks} race${r.weeks===1?'':'s'} from ${r.start}`, r.closesAt?`Sign-ups close ${waDay(Date.parse(r.closesAt))}`:'', `Sign up on the dashboard: ${waSite()}`].filter(Boolean).join('\n');
}
function waZrlLineupText(teamId,w,riders){
  const t=((zrlData&&zrlData.round&&zrlData.round.teams)||[]).find(x=>x.id===teamId)||{name:teamId};
  const names=(w.lineup||[]).map(z=>(riders.find(x=>x.zwid===z)||{}).name).filter(Boolean);
  return [`🏁 *${waT(t.name)}: race ${w.i+1} line-up*`, `🗓️ ${seasonDay(w.date)}${t.slot?' · '+t.slot:''}`, names.length?`*Riding:* ${waNames(names)}`:'Line-up not picked yet', waSite()].filter(Boolean).join('\n');
}

// ── Role Setup ─────────────────────────────────────────────
// A section label shows only when at least one button under it does (riders and associates see fewer tabs).
function updateNavGroups(){
  const nav=document.getElementById('main-nav'); if(!nav) return;
  let label=null, shown=0;
  const close=()=>{ if(label) label.style.display=shown?'':'none'; };
  for(const el of nav.children){
    if(el.classList.contains('navgroup')){ close(); label=el; shown=0; }
    else if(el.id==='pinned-nav') continue;   // the pinned box has its own heading and does not belong to the group above it
    else if(el.style.display!=='none') shown++;
  }
  close();
}
function isAssoc(){ return role==='member' && sessionStorage.getItem('assoc')==='1'; }
function setupRole(){
  const badges={admin:{text:'Administrator',bg:'rgba(239,68,68,0.15)',color:'#f87171'},mod:{text:'Moderator',bg:'rgba(251,191,36,0.12)',color:'#FBBF24'},member:{text:'Member',bg:'rgba(var(--accent-rgb),0.1)',color:'var(--accent)'}};
  const assoc=isAssoc();
  const b=assoc?{text:'Associate',bg:'rgba(168,85,247,0.15)',color:'#c084fc'}:badges[role];
  const rb=document.getElementById('role-badge');
  rb.textContent=b.text; rb.style.background=b.bg; rb.style.color=b.color;
  if(role==='admin'){document.getElementById('nav-admin-btn').style.display='flex'; healthDotStart();}
  if(role==='member'){
    document.getElementById('nav-profile').style.display=assoc?'none':'flex';
    document.getElementById('new-ride-btn').style.display='none';
  }
  if(assoc){   // associates see the weekly TTT, ZRL and race sign-ups, the social rides and their own upgrade page
    for(const b of document.querySelectorAll('#main-nav .navbtn')){
      if(/Racing|TTT Season|Ladder|DIRT Series|Members/.test(b.textContent)) b.style.display='none';
    }
    document.getElementById('nav-upgrade').style.display='flex';
  }
  if(role==='admin'||role==='mod'){ document.getElementById('nav-week').style.display='flex'; document.getElementById('nav-comms').style.display='flex'; document.getElementById('nav-fair').style.display='flex'; document.getElementById('nav-clubstats').style.display='flex'; staffReady().catch(()=>{}); document.getElementById('nav-inv').style.display='flex'; document.getElementById('nav-studio').style.display='flex'; document.getElementById('nav-mail').style.display='flex'; document.getElementById('nav-aidesk').style.display='flex'; document.getElementById('nav-control').style.display='flex'; }
  if(role==='member'&&!isAssoc()) document.getElementById('nav-coach').style.display='flex';
  if(role==='member'&&window.captainInit) captainInit();
  if(role==='member'){ document.getElementById('nav-mydetails').style.display='flex'; if(!isAssoc()) document.getElementById('nav-plan').style.display='flex'; }
  openDeepLink();
  applyAccessBadge();
  if(role!=='admin'){document.getElementById('event-admin-btns').innerHTML='';}
  updateNavGroups();
}

// A link like /?tab=control (from the installed app's shortcuts or an alert) opens that page once signed in.
function openDeepLink(){
  try{ const t=new URLSearchParams(location.search).get('tab'); if(!t) return; const b=document.getElementById('nav-'+t); if(b&&b.style.display!=='none'&&getComputedStyle(b).display!=='none') showTab(t,b); }catch(e){ /* stay on the home page */ }
}
// The header badge says the person's real level: Owner, Administrator, Moderator, Captain, Racing, Standard or Social (worked out by the server).
const LEVEL_BADGE={Owner:['rgba(250,204,21,0.15)','#facc15'],Administrator:['rgba(239,68,68,0.15)','#f87171'],Moderator:['rgba(251,191,36,0.12)','#FBBF24'],Captain:['rgba(var(--accent-rgb),0.18)','var(--accent)'],Racing:['rgba(var(--accent-rgb),0.1)','var(--accent)'],Standard:['rgba(148,163,184,0.15)','#cbd5e1'],Social:['rgba(168,85,247,0.15)','#c084fc']};
async function applyAccessBadge(){
  try{
    const r=await fetch('/api/access/me',{headers:tttHeaders()}); if(!r.ok) return; const d=await r.json(), b=LEVEL_BADGE[d.level]; if(!b) return;
    if(d.owner) sessionStorage.setItem('owner','1'); else sessionStorage.removeItem('owner');
    const rb=document.getElementById('role-badge'); rb.textContent=d.level+(d.type&&d.captain?' · '+d.type[0].toUpperCase()+d.type.slice(1):''); rb.style.background=b[0]; rb.style.color=b[1]; rb.title=d.typeBy?('Worked out from: '+d.typeBy):'';
  }catch(e){ /* the plain badge stays */ }
}

// ── Navigation ─────────────────────────────────────────────
function showTab(id,btn){
  try{ if(window.QuickFind&&QuickFind.note) QuickFind.note(id); }catch(e){}
  const pg=document.getElementById('page-'+id); if(!pg) return;   // an unknown page: stay where we are
  document.querySelectorAll('.page').forEach(p=>p.classList.remove('active'));
  document.querySelectorAll('.navbtn').forEach(b=>b.classList.remove('active'));
  pg.classList.add('active');
  btn=btn||document.getElementById('nav-'+id);   // some callers pass no button, or one this sign-in does not show
  if(btn) btn.classList.add('active');
  if(id==='dashboard')loadResults();
  if(id==='events'){renderEvents();if(window.CEvents)CEvents.load();}
  if(id==='profile')renderProfile(); if(id==='profile'&&role==='member'&&window.MemberCards) MemberCards.loadMyData();
  if(id==='rides'){ renderRidesTabs(); if(!isAssoc()) loadCover(); }
  if(id==='ttt'){ loadTtt(); syncAuto('ttt'); }
  if(id==='season')loadSeason();
  if(id==='zrl'){ loadZrl(); syncAuto('zrl'); }
  if(id==='ladder')loadLadder();
  if(id==='drs')loadDrs();
  if(id==='members'){ renderMembers(); loadAssocPanel(); loadNeverOpened(); }
  if(id==='upgrade')loadUpgrade();
  if(id==='week')loadWeek();
  if(id==='comms'){loadComms();if(window.DiscordRolesUI)DiscordRolesUI.load();}
  if(id==='fair')loadFair();
  if(id==='clubstats'&&window.ClubStatsUI)ClubStatsUI.load();
  if(id==='inv'&&window.invLoad)invLoad();
  if(id==='studio'&&window.studioLoad)studioLoad();
  if(id==='mail'&&window.mailLoad)mailLoad();
  if(id==='aidesk'&&window.aideskLoad)aideskLoad();
  if(id==='control'&&window.controlLoad)controlLoad();
  if(id==='captain'&&window.captainLoad)captainLoad();
  if(id==='mydetails'&&window.mydetailsLoad)mydetailsLoad();
  if(id==='plan'&&window.planLoad)planLoad();
  if(id==='profile'&&window.referralLoad)setTimeout(referralLoad,400);
  if(id==='coach'&&window.coachOpen)coachOpen();
  if(window.uiSeries) uiSeries(id);
}

// ── Live Data ──────────────────────────────────────────────
async function loadLive() {
  rosterLoading=true;
  rosterError='';
  setRosterLoginStatus('Loading the live club roster…');
  setZRA('#FBBF24', 'Loading live roster...');
  try {
    const res = await fetch('/api/roster', { headers: tttHeaders() });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || ('HTTP ' + res.status));
    // Member records (tier/status) come from WordPress when the server has credentials for it.
    // Without them, everyone on the live Zwift club roster counts as an active member.
    if(d.locked){ riders=[]; wpOnly=[]; setRosterLoginStatus(''); setZRA('#8b95a5','Sign in to load the club roster'); return; }   // signed out: nothing is shared
    const haveDb = Array.isArray(d.members);
    rosterMeta=d.roster||null;
    const dbLookup = {};
    (d.members || []).forEach(m => dbLookup[m.zwift_id] = m);
    riders = d.riders.map(r => {
      const dbRecord = dbLookup[r.riderId] || {};
      const status = dbRecord.status || (haveDb ? 'pending' : 'active');
      return {
        id: r.riderId,
        name: dbRecord.name || r.name,
        cc: ccClean(r.country),
        cat: r.zpCategory || 'D',
        ftp: Math.round(r.zpFTP || 0),
        wkg: r.power ? Math.round((r.power.wkg1200 || 0) * 100) / 100 : 0,
        velo: r.race?.current?.rating ? Math.round(r.race.current.rating) : 0,
        zraCat: r.race?.current?.mixed?.category || '',
        ph: phFrom(r.phenotype),
        active: status === 'active',
        tier: dbRecord.tier || 'full',   // on the club roster with no member record: treated as a member, as the server does
        status,
        ob_discord: String(dbRecord.offboard_discord) === '1',
        ob_fb: String(dbRecord.offboard_fb) === '1',
        ob_zp: String(dbRecord.offboard_zp) === '1',
        raw: r,
      };
    });
    const onRoster=new Set(d.riders.map(r=>String(r.riderId)));
    wpOnly=(d.members||[]).filter(m=>!onRoster.has(String(m.zwift_id))).map(m=>({
      id:/^\d+$/.test(String(m.zwift_id))?Number(m.zwift_id):m.zwift_id, name:m.name||String(m.zwift_id), cc:'', cat:'', ftp:0, wkg:0, velo:0, zraCat:'', ph:'',
      active:m.status==='active', tier:m.tier||'associate', status:m.status||'pending',
      ob_discord:String(m.offboard_discord)==='1', ob_fb:String(m.offboard_fb)==='1', ob_zp:String(m.offboard_zp)==='1', raw:null, noZwift:true }));
    const updatedAt=rosterMeta&&Date.parse(rosterMeta.updatedAt);
    const updatedText=Number.isFinite(updatedAt)?` · updated ${new Date(updatedAt).toLocaleString()}`:'';
    const stale=!!(rosterMeta&&rosterMeta.stale);
    const status=`${haveDb?'Synced DB + live roster':'Live roster'} · ${riders.length} riders${stale?' · cached copy may be out of date':' ✓'}${updatedText}${d.membersAvailable===false?' · membership details unavailable':''}`;
    setZRA(stale?'#FBBF24':'#10B981', status);
    setRosterLoginStatus(`${stale?'Cached roster may be out of date. ':'Live roster loaded. '}${riders.length} riders${updatedText}${d.membersAvailable===false?'; membership details unavailable':''}.`,stale?'#FBBF24':'#10B981');
    trackAffiliations(riders);
    renderAll();
    if (document.getElementById('page-ttt').classList.contains('active') && tttData) renderTtt();
  } catch (e) {
    rosterError=e.message;
    setRosterLoginStatus(`Live roster unavailable: ${e.message}. Member search is disabled until the roster loads.`,'#F87171');
    setZRA('#F87171', 'Live roster unavailable: ' + e.message);
  } finally {
    rosterLoading=false;
  }
}

// ── Members: change many at once (staff) ───────────────────────────────────────────────
let mSel=new Set(), mFilteredIds=[], mBulkBusy=false;
function mSelect(id,on){ if(on) mSel.add(String(id)); else mSel.delete(String(id)); renderMembers(); }
function mSelectAll(on){ mFilteredIds.forEach(id=>{ if(on) mSel.add(id); else mSel.delete(id); }); renderMembers(); }
function mSelClear(){ mSel.clear(); renderMembers(); }
function renderBulkBar(){
  const el=document.getElementById('m-bulkbar'); if(!el) return;
  if(!(role==='admin'||role==='mod')||!mSel.size){ el.innerHTML=''; return; }
  const sel='padding:6px 8px;font-size:12px;background:#0f1623;color:white;border:1px solid rgba(255,255,255,0.15);border-radius:6px';
  el.innerHTML=`<div class="card" style="padding:10px 14px;margin-bottom:12px;border-color:rgba(var(--accent-rgb),0.35);display:flex;gap:10px;align-items:center;flex-wrap:wrap">
    <b style="color:var(--accent)">${mSel.size} selected</b>
    <select id="mb-tier" style="${sel}"><option value="">Tier: no change</option><option value="full">Set to Full</option><option value="associate">Set to Associate</option></select>
    <select id="mb-status" style="${sel}"><option value="">Status: no change</option><option value="active">Set to Active</option><option value="suspended">Suspend</option><option value="left">Offboard (left)</option></select>
    <button onclick="mBulkApply()" ${mBulkBusy?'disabled':''} style="padding:6px 14px;font-size:12px;font-weight:700;background:#06b6d4;color:#000;border:none;border-radius:6px">${mBulkBusy?'Saving…':'Apply to '+mSel.size}</button>
    <button onclick="commsFromMembers()" style="padding:6px 12px;font-size:12px;background:rgba(88,101,242,0.15);color:#a5b4fc;border:1px solid rgba(88,101,242,0.45);border-radius:6px">💬 Message them</button>
    <button onclick="mSelClear()" style="padding:6px 10px;font-size:12px;background:none;color:#9ca3af;border:1px solid rgba(255,255,255,0.15);border-radius:6px">Clear</button></div>`;
}
async function mBulkApply(){
  const changes={}, tier=document.getElementById('mb-tier').value, status=document.getElementById('mb-status').value;
  if(tier) changes.tier=tier; if(status) changes.status=status;
  if(!Object.keys(changes).length){ alert('Choose a tier or a status to apply.'); return; }
  const ids=[...mSel], what=[tier&&'tier → '+tier, status&&'status → '+status].filter(Boolean).join(' and ');
  if(!confirm(`Change ${what} for ${ids.length} member${ids.length===1?'':'s'}?${status==='left'?'\n\nOffboarding marks them as having left the club.':''}`)) return;
  mBulkBusy=true; renderBulkBar();
  let d;
  try{
    const r=await fetch('/api/members/bulk',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ zwids:ids, changes })});
    d=await r.json(); if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
  }catch(e){ mBulkBusy=false; renderBulkBar(); alert('Not saved: '+e.message); return; }
  mBulkBusy=false;
  const done=new Set(d.results.filter(x=>x.ok).map(x=>x.zwid));
  for(const rec of [...riders,...wpOnly]) if(done.has(String(rec.id))) applyMemberRecord(rec,changes);
  done.forEach(id=>mSel.delete(id));   // what failed stays selected so it can be tried again
  renderMembers();
  if(d.failed) alert(`Saved ${d.saved}. ${d.failed} could not be saved:\n`+d.results.filter(x=>!x.ok).slice(0,15).map(x=>`• ${x.zwid}: ${x.error}`).join('\n')+(d.failed>15?`\n…and ${d.failed-15} more`:'')+'\n\nThey are still selected.');
}

// ── Action Functions (Tier Toggle & Off-boarding) ──────────
async function changeTier(id, tier) {
  if (!await saveMember(id, { tier })) renderMembers();
}

function updateStatus(id, action, days) {
  let msg = action === 'left' ? 'Permanently offboard this rider?' : (action === 'suspended' ? 'Suspend this rider?' : 'Unsuspend rider?');
  if(!confirm(msg)) return;
  saveMember(id, { status: action });
}

function renderOffboarding() {
  const el = document.getElementById('offboarding-panel');
  if (!el) return;
  if (role!=='admin'&&role!=='mod') { el.innerHTML = ''; return; }   // staff only: members never see who has left or what is still to tidy up
  const pendingOffboard = [...riders, ...wpOnly].filter(r => r.status === 'left');
  if (pendingOffboard.length === 0) { el.innerHTML = ''; return; }
  const incomplete = pendingOffboard.filter(r => !(r.ob_discord && r.ob_fb && r.ob_zp));
  if (incomplete.length === 0) { el.innerHTML = ''; return; }
  el.innerHTML = `
    <div class="card" style="margin-bottom:20px; border-color:rgba(239,68,68,0.3);">
      <div style="padding:12px 16px; background:rgba(239,68,68,0.1); border-bottom:1px solid rgba(239,68,68,0.2); border-radius:12px 12px 0 0; display:flex; align-items:center; gap:8px;">
        <span style="font-size:16px;">⚠️</span>
        <span style="font-size:12px; font-weight:700; color:#f87171; text-transform:uppercase; letter-spacing:0.05em;">Pending Manual Off-boarding (${incomplete.length})</span>
      </div>
      <div style="padding:16px;">
        <table style="width:100%; text-align:left; font-size:13px;">
          <thead>
            <tr style="color:#8b95a5; font-size:11px; text-transform:uppercase;">
              <th style="padding-bottom:8px;">Rider</th>
              <th style="padding-bottom:8px; text-align:center;">Discord</th>
              <th style="padding-bottom:8px; text-align:center;">Facebook</th>
              <th style="padding-bottom:8px; text-align:center;">ZwiftPower</th>
            </tr>
          </thead>
          <tbody>
            ${incomplete.map(r => {
              const state = r;
              return `
              <tr style="border-top:1px solid rgba(255,255,255,0.05);">
                <td style="padding:10px 0; font-weight:600;">${esc(r.name)}</td>
                <td style="padding:10px 0; text-align:center;">
                  <input type="checkbox" aria-label="Discord removed for ${esc(r.name)}" ${state.ob_discord ? 'checked' : ''} onchange="toggleOffboard(${r.id}, 'ob_discord', this.checked)" style="width:16px;height:16px;cursor:pointer;">
                </td>
                <td style="padding:10px 0; text-align:center;">
                  <input type="checkbox" aria-label="Facebook removed for ${esc(r.name)}" ${state.ob_fb ? 'checked' : ''} onchange="toggleOffboard(${r.id}, 'ob_fb', this.checked)" style="width:16px;height:16px;cursor:pointer;">
                </td>
                <td style="padding:10px 0; text-align:center;">
                  <input type="checkbox" aria-label="ZwiftPower removed for ${esc(r.name)}" ${state.ob_zp ? 'checked' : ''} onchange="toggleOffboard(${r.id}, 'ob_zp', this.checked)" style="width:16px;height:16px;cursor:pointer;">
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>`;
}

async function toggleOffboard(id, platform, isChecked) {
  // platform is ob_discord / ob_fb / ob_zp; WordPress calls the same fields offboard_*.
  if (!await saveMember(id, { [platform.replace('ob_', 'offboard_')]: isChecked ? '1' : '0' })) renderOffboarding();
}

// ── Sort helpers ───────────────────────────────────────────
function sortData(data,sort){
  const col=sort.col, dir=sort.dir;
  return [...data].sort((a,b)=>{
    let av=a[col], bv=b[col];
    if(col==='cat') { av=CAT_RANK[av]||99; bv=CAT_RANK[bv]||99; }
    if(col==='zraCat') { av=ZRA_RANK[av]||99; bv=ZRA_RANK[bv]||99; }
    if(typeof av==='string') { av=av.toLowerCase(); bv=bv.toLowerCase(); }
    if(av<bv) return dir==='asc'?-1:1;
    if(av>bv) return dir==='asc'?1:-1;
    return 0;
  });
}
function updateSortArrows(prefix,sort){
  ['name','cc','cat','zraCat','ftp','wkg','velo','ph','rank'].forEach(c=>{
    const el=document.getElementById(prefix+'sa-'+c);
    if(!el) return;
    if(c===sort.col){ el.textContent=sort.dir==='asc'?'↑':'↓'; el.classList.add('active'); }
    else { el.textContent=''; el.classList.remove('active'); }
  });
}
function mSortBy(col){
  if(mSort.col===col) mSort.dir=mSort.dir==='asc'?'desc':'asc';
  else { mSort.col=col; mSort.dir=['name','ph','cc','zraCat'].includes(col)?'asc':'desc'; }
  mPage=1; renderMembers();
}
function rSortBy(col){
  if(col==='rank') { rSort={col:'velo',dir:'desc'}; renderRacing(); return; }
  if(rSort.col===col) rSort.dir=rSort.dir==='asc'?'desc':'asc';
  else { rSort.col=col; rSort.dir=['name','ph'].includes(col)?'asc':'desc'; }
  renderRacing();
}

// ── Rider profile links ────────────────────────────────────

// ── Staff rider profile: every stat the club has on one rider, their teams, and staff notes ──
let rpId='', rpKey='', rpOpen=false, rpData=null, rpMsg='';
function profCatName(c){ return typeof c==='string'?c:(c&&c.name)||''; }
function openRider(id,key){
  rpHoverHide(); rpId=String(id||''); rpKey=String(key||''); rpOpen=true; rpData=null; rpMsg='';
  let m=document.getElementById('riderModal');
  if(!m){ m=document.createElement('div'); m.id='riderModal'; m.className='modal-bg'; m.onclick=e=>{ if(e.target===m) closeRider(); }; document.body.appendChild(m); }
  m.style.display='flex'; renderRider();
  fetch('/api/profile?'+[rpId?'zwid='+encodeURIComponent(rpId):'',rpKey?'key='+encodeURIComponent(rpKey):''].filter(Boolean).join('&'),{headers:tttHeaders()}).then(r=>r.json().then(d=>({ok:r.ok,d}))).then(({ok,d})=>{ rpData=ok?d:{error:d.error||'Could not load.'}; renderRider(); }).catch(()=>{ rpData={error:'Could not reach the server.'}; renderRider(); });
}
function closeRider(){ const m=document.getElementById('riderModal'); if(m) m.style.display='none'; rpOpen=false; rpId=''; rpKey=''; }
document.addEventListener('keydown',e=>{ if(e.key==='Escape'&&rpOpen) closeRider(); });
function renderRider(){
  const m=document.getElementById('riderModal'); if(!m||!rpOpen) return;
  const r=(typeof riders!=='undefined'?riders:[]).find(x=>String(x.id)===rpId), raw=(r&&r.raw)||{}, p=raw.power||{}, race=raw.race||{}, cur=race.current||{};
  const tile=(label,val,sub)=>`<div style="padding:10px 12px;border-radius:10px;background:rgba(255,255,255,0.04);min-width:96px;flex:1"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5">${label}</div><div style="font-size:18px;font-weight:800;margin-top:2px">${val}</div>${sub?`<div style="font-size:11px;color:#8b95a5">${sub}</div>`:''}</div>`;
  const h=t=>`<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:16px 0 6px">${t}</div>`;
  const bar=(label,val,max,txt)=>`<div style="display:flex;gap:8px;align-items:center;font-size:12px;margin:3px 0"><span style="width:62px;color:#9ca3af">${label}</span><div style="flex:1;height:8px;background:rgba(255,255,255,0.07);border-radius:4px"><div style="height:8px;width:${max?Math.max(2,Math.round(val/max*100)):0}%;background:var(--accent);border-radius:4px"></div></div><span style="width:74px;text-align:right;color:#e5e7eb">${txt}</span></div>`;
  const wk=[['5s','wkg5'],['15s','wkg15'],['30s','wkg30'],['1m','wkg60'],['2m','wkg120'],['5m','wkg300'],['20m','wkg1200']].filter(([,k])=>p[k]);
  const wmax=Math.max(0,...wk.map(([,k])=>p[k]));
  const ftpKg=p.wkg1200?(p.wkg1200*0.95).toFixed(2):'', zmap=p.wkg300?Number(p.wkg300).toFixed(2):'';
  const sc=(raw.phenotype&&raw.phenotype.scores)||{}, scE=Object.entries(sc).filter(([,v])=>typeof v==='number').sort((a,b)=>b[1]-a[1]), smax=Math.max(0,...scE.map(([,v])=>v));
  const hp=(raw.handicaps&&raw.handicaps.profile)||{}, hpE=Object.entries(hp).filter(([,v])=>typeof v==='number');
  const fin=race.finishes||0, dnf=race.dnfs||0, pct=(n,d)=>d?Math.round(n/d*100)+'%':'—';
  const d=rpData&&!rpData.error?rpData:null, det=(d&&d.details)||{};
  const inp='background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.12);border-radius:8px;padding:7px 10px;color:white;font-size:13px;width:100%;box-sizing:border-box';
  const su=d&&d.teams&&d.teams.zrl&&d.teams.zrl.signup;
  const nameOf=(r&&r.name)||(su&&su.name)||('Rider '+rpId);
  let teams='<div style="font-size:12px;color:#8b95a5">Loading…</div>';
  if(rpData&&rpData.error) teams=`<div style="font-size:12px;color:#f87171">${esc(rpData.error)}</div>`;
  else if(d){
    const t=d.teams||{}, line=(label,arr)=>`<div style="font-size:13px;margin:2px 0"><span style="color:#9ca3af;display:inline-block;width:92px">${label}</span>${arr&&arr.length?arr.map(x=>`<span style="display:inline-block;padding:1px 8px;margin:0 4px 2px 0;border-radius:99px;background:rgba(var(--accent-rgb),0.1);color:var(--accent);font-size:12px">${esc(x)}</span>`).join(''):'<span style="color:#9aa3b2">—</span>'}</div>`;
    const z=t.zrl||{};
    teams=line('ZRL',z.teams)+`<div style="font-size:12px;color:#8b95a5;margin:0 0 4px 92px">${z.signedUp?(z.racing?'Signed up':'Signed up, not racing')+(z.cat?' · said '+esc(z.cat):'')+(z.commit==='reserve'?' · reserve':'')+(z.devOk?' · dev eligible':''):'Not signed up this round'}</div>`+line('Ladder',t.ladder)+line('DIRT Series',t.drs)+`<div style="font-size:13px;margin:2px 0"><span style="color:#9ca3af;display:inline-block;width:92px">Discord</span>${d.discord&&d.discord.linked?'<span style="color:#10B981">Linked</span>':'<span style="color:#9aa3b2">Not linked</span>'}</div>`;
  }
  if(d&&d.career){ const c=d.career, bits=[c.zrl.rounds?`${c.zrl.rounds} ZRL round${c.zrl.rounds===1?'':'s'}`:'', c.ttt.weeks?`${c.ttt.weeks} TTT week${c.ttt.weeks===1?'':'s'}`:'', c.ladder.races?`Ladder: ${c.ladder.races} race${c.ladder.races===1?'':'s'}, ${c.ladder.wins} won, ${c.ladder.points} pts, best ${ordinal(c.ladder.best)}`:'', c.drs.stages?`DIRT: ${c.drs.stages} stage${c.drs.stages===1?'':'s'}, scored in ${c.drs.scored}, ${c.drs.points} pts${c.drs.best?', best P'+c.drs.best:''}`:''].filter(Boolean);
    teams+=`<div style="font-size:13px;margin:8px 0 2px"><span style="color:#9ca3af;display:inline-block;width:92px">Career</span>${bits.length?esc(bits.join(' · ')):'<span style="color:#9aa3b2">nothing on record yet</span>'}</div>`; }
  const detForm=d&&rpId?`<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
      <div><label class="lbl">Time zone / when they ride</label><input id="pf-tz" style="${inp}" maxlength="40" value="${esc(det.tz||'')}" placeholder="e.g. UK evenings"/></div>
      <div><label class="lbl">Preferred team</label><input id="pf-pref" style="${inp}" maxlength="80" value="${esc(det.prefTeam||'')}"/></div>
      <div><label class="lbl">Trainer</label><input id="pf-trainer" style="${inp}" maxlength="60" value="${esc(det.trainer||'')}" placeholder="e.g. Wahoo Kickr"/></div>
      <div><label class="lbl">Bike</label><input id="pf-bike" style="${inp}" maxlength="60" value="${esc(det.bike||'')}"/></div></div>
    <label class="lbl" style="margin-top:8px">Staff note</label><textarea id="pf-note" style="${inp};min-height:70px" maxlength="800">${esc(det.note||'')}</textarea>
    <div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap"><button class="btn-cyan" style="width:auto;padding:8px 18px" onclick="riderSave()">Save details</button><span style="font-size:11px;color:#8b95a5">${det.at?'Last edited '+esc(new Date(det.at).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}))+(det.by?' by '+esc(det.by):''):'Staff only: riders never see these.'}</span>${rpMsg?`<span style="font-size:12px;color:${rpMsg.startsWith('✓')?'#10B981':'#f87171'}">${esc(rpMsg)}</span>`:''}</div>`:'';
  m.innerHTML=`<div class="modal" style="max-width:640px"><div class="modal-head"><span>${r?toFlag(r.cc)+' ':''}${esc(nameOf)}${r&&r.tier==='associate'?' <span class="badge" style="background:rgba(168,85,247,0.15);color:#c084fc;font-size:9px">Associate</span>':''}</span><button onclick="closeRider()" aria-label="Close" style="background:none;border:none;color:#9ca3af;font-size:22px;padding:0 4px;cursor:pointer">×</button></div>
    <div class="modal-body">${r?`<div style="margin-bottom:10px;font-size:12px;color:#9ca3af">${riderLinks(r)}<span style="margin-left:8px">${esc(r.status||'')}${r.tier?' · '+esc(r.tier):''}${raw.club&&raw.club.name?' · '+esc(raw.club.name):''}</span></div>`:`<div style="font-size:12px;color:#9ca3af;margin-bottom:10px">${rpId?'Not in the Zwift club roster, so there are no Zwift stats. Zwift ID '+esc(rpId)+'.':'No Zwift ID yet, so there are no Zwift stats.'}</div>`}
    ${r?`<div style="display:flex;gap:8px;flex-wrap:wrap">${tile('Category',esc(r.cat||'—'),r.zraCat?esc(profCatName(r.zraCat))+' tier':'')}${tile('vELO',r.velo||'—',(race.max30&&race.max30.rating?'30d max '+Math.round(race.max30.rating):'')+(race.max90&&race.max90.rating?(race.max30&&race.max30.rating?' · ':'')+'90d max '+Math.round(race.max90.rating):''))}${tile('FTP',r.ftp?r.ftp+' W':'—',ftpKg?ftpKg+' w/kg (est.)':'')}${tile('zMAP',zmap?zmap+' w/kg':'—','5-minute power')}</div>
    ${wk.length?h('Power curve (w/kg)')+wk.map(([l,k])=>bar(l,p[k],wmax,Number(p[k]).toFixed(2))).join(''):''}
    ${scE.length?h('Rider type'+(raw.phenotype&&raw.phenotype.value?' · '+esc(raw.phenotype.value):''))+scE.slice(0,5).map(([k,v])=>bar(esc(k),v,smax,Math.round(v*10)/10)).join(''):''}
    ${hpE.length?h('Courses')+`<div style="font-size:13px;color:#d1d5db">${hpE.map(([k,v])=>esc(k)+' '+Math.round(v*10)/10).join(' · ')}</div>`:''}
    ${fin||race.wins||race.podiums?h('Race record')+`<div style="display:flex;gap:8px;flex-wrap:wrap">${tile('Races',fin,dnf?dnf+' DNF ('+pct(dnf,fin+dnf)+')':'')}${tile('Wins',race.wins||0,pct(race.wins||0,fin))}${tile('Podiums',race.podiums||0,pct(race.podiums||0,fin))}</div>`:''}`:''}
    ${h('Teams and links')}${teams}
    ${d&&!rpId?h('Staff notes and details')+'<div style="font-size:12px;color:#9ca3af">Add a Zwift ID below to keep notes and see Zwift stats for this rider.</div>':''}${d&&rpId?h('Staff notes and details')+detForm:''}
    ${d&&su?h('Edit sign-up details')+riderEditor(su,d.teams.zrl.regionList||[]):''}
    ${d&&r&&r.status?h('Club membership (WordPress)')+riderMemberEditor(r):''}</div></div>`;
}
// Sign-up details for a rider in the ZRL round: name, Zwift ID, racing, category, commitment, time zones, captain, dev eligible. Saved through the same route as the ZRL editor.
function riderEditor(su,regions){
  const lbl=t=>`<label class="lbl">${t}</label>`, inp='background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.12);border-radius:8px;padding:7px 10px;color:white;font-size:13px;width:100%;box-sizing:border-box';
  const opt=(list,cur)=>list.map(([v,t])=>`<option value="${esc(v)}" ${cur===v?'selected':''}>${esc(t)}</option>`).join('');
  return `<div style="display:grid;grid-template-columns:2fr 1fr;gap:8px"><div>${lbl('Name')}<input id="pe-name" style="${inp}" maxlength="60" value="${esc(su.name)}"/></div>
      <div>${lbl('Zwift ID')}<input id="pe-zwid" style="${inp}" inputmode="numeric" value="${esc(su.zwid||'')}" placeholder="numbers only"/></div></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><div>${lbl('Racing?')}<select id="pe-in" class="inp" style="width:auto">${opt([['1','Yes'],['0','Not racing']],su.in?'1':'0')}</select></div>
      <div>${lbl('Category')}<select id="pe-cat" class="inp" style="width:auto">${opt([['','—'],...['A','B','C','D','E'].map(c=>[c,c])],su.cat||'')}</select></div>
      <div>${lbl('Commitment')}<select id="pe-commit" class="inp" style="width:auto">${opt([['full','Full season'],['reserve','Reserve']],su.commit)}</select></div></div>
    <div style="margin-top:8px">${lbl('Time zones')}${regions.map(z=>`<label style="margin-right:14px;font-size:13px"><input type="checkbox" class="pe-region" value="${esc(z.id)}" ${(su.regions||[]).includes(z.id)?'checked':''}/> ${esc(z.name)}</label>`).join('')}</div>
    <div style="margin-top:6px"><label style="font-size:13px;margin-right:14px"><input type="checkbox" id="pe-captain" ${su.captain?'checked':''}/> ⭐ happy to captain</label><label style="font-size:13px"><input type="checkbox" id="pe-dev" ${su.devOk?'checked':''}/> Dev eligible</label></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><div>${lbl('Declared zFTP (w/kg)')}<input id="pe-zftp" style="${inp};width:130px" inputmode="decimal" value="${esc(su.zftp||'')}" placeholder="e.g. 3.10"/></div>
      <div>${lbl('Declared zMAP (w/kg)')}<input id="pe-zmap" style="${inp};width:130px" inputmode="decimal" value="${esc(su.zmap||'')}" placeholder="e.g. 3.90"/></div>
      <div style="font-size:11px;color:#8b95a5;align-self:flex-end;max-width:260px">Only used for the WTRL division-limit check when Zwift Link is not connected. From zwift.com → Power.</div></div>
    <div style="margin-top:10px"><button class="btn-cyan" style="width:auto;padding:8px 18px" onclick="riderEditSave('${esc(su.key)}')">Save sign-up details</button> <span style="font-size:11px;color:#8b95a5">Changing the Zwift ID or name keeps their team place.</span></div>`;
}
async function riderEditSave(key){
  const g=id=>document.getElementById(id), regions=[...document.querySelectorAll('.pe-region:checked')].map(c=>c.value), racing=g('pe-in').value==='1';
  if(!g('pe-name').value.trim()){ rpMsg='Enter a name.'; renderRider(); return; }
  if(racing&&!regions.length){ rpMsg='Tick at least one time zone for a rider who is racing.'; renderRider(); return; }
  const zwid=g('pe-zwid').value.trim();
  try{
    const res=await fetch('/api/zrl/signup-edit',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ key, name:g('pe-name').value, zwid, in:racing, regions, cat:g('pe-cat').value, commit:g('pe-commit').value, captain:g('pe-captain').checked, devOk:g('pe-dev').checked, zftp:g('pe-zftp').value.trim(), zmap:g('pe-zmap').value.trim() })});
    const d=await res.json(); if(!res.ok) throw new Error(d.error||('Request failed ('+res.status+')'));
    rpMsg='✓ Sign-up saved.'; rpId=zwid||''; rpKey=zwid||g('pe-name').value.trim().toLowerCase();
    if(typeof zrlReady!=='undefined'&&document.getElementById('zrl-root')){ zrlReady=null; try{ loadZrl(); }catch(e){} }
    const r2=await fetch('/api/profile?'+[rpId?'zwid='+encodeURIComponent(rpId):'','key='+encodeURIComponent(rpKey)].filter(Boolean).join('&'),{headers:tttHeaders()}); rpData=r2.ok?await r2.json():rpData;
  }catch(e){ rpMsg=e.message; }
  renderRider();
}
// Tier and status of the WordPress member record (the same save as the Members table).
function riderMemberEditor(r){
  const sel=(id,list,cur)=>`<select id="${id}" class="inp" style="width:auto">${list.map(([v,t])=>`<option value="${v}" ${cur===v?'selected':''}>${t}</option>`).join('')}</select>`;
  return `<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end"><div><label class="lbl">Tier</label>${sel('pm-tier',[['full','Full'],['associate','Associate']],r.tier==='associate'?'associate':'full')}</div>
    <div><label class="lbl">Status</label>${sel('pm-status',[['active','Active'],['suspended','Suspended'],['left','Left']],r.status)}</div>
    <button class="btn-cyan" style="width:auto;padding:8px 18px" onclick="riderMemberSave('${esc(String(r.id))}')">Save membership</button></div>
    <div style="font-size:11px;color:#8b95a5;margin-top:6px">Name and Zwift ID of a WordPress record are set on cryogen.team: the record is found by its Zwift ID.</div>`;
}
async function riderMemberSave(id){
  const ok=await saveMember(Number(id),{ tier:document.getElementById('pm-tier').value, status:document.getElementById('pm-status').value });
  rpMsg=ok?'✓ Membership saved.':''; renderRider();
}
// A quick look when the pointer rests on a 👤 button: the numbers that matter, without opening the profile.
let rpHoverEl=null, rpHoverTimer=null;
function rpHoverHide(){ clearTimeout(rpHoverTimer); if(rpHoverEl){ rpHoverEl.remove(); rpHoverEl=null; } }
function rpHover(btn,id,key){
  clearTimeout(rpHoverTimer);
  rpHoverTimer=setTimeout(()=>{
    rpHoverHide();
    const r=(typeof riders!=='undefined'?riders:[]).find(x=>String(x.id)===String(id||'')); const raw=(r&&r.raw)||{}, p=raw.power||{};
    let su=null, teams=[];
    if(typeof zrlData!=='undefined'&&zrlData&&zrlData.signups){ su=zrlData.signups.find(x=>x.key===(key||id)); if(su) teams=(((zrlData.placements||{})[su.key])||[]).map(t=>((zrlData.round.teams.find(q=>q.id===t)||{}).name||'').replace(/^CRYO-GEN\s+/,'')).filter(Boolean); }
    const name=(r&&r.name)||(su&&su.name)||'Rider';
    const row=(a,b)=>b?`<div style="display:flex;justify-content:space-between;gap:14px;font-size:12px"><span style="color:#9ca3af">${a}</span><span style="font-weight:700">${b}</span></div>`:'';
    const ftpKg=p.wkg1200?(p.wkg1200*0.95).toFixed(2):'';
    const html=`<div style="font-weight:800;font-size:13px;margin-bottom:6px">${esc(name)}</div>${r?row('Category',esc(r.cat||'—'))+row('vELO',r.velo||'')+row('FTP',r.ftp?r.ftp+' W'+(ftpKg?' · '+ftpKg+' w/kg':''):'')+row('zMAP',p.wkg300?Number(p.wkg300).toFixed(2)+' w/kg':'')+row('Type',esc(r.ph||'')):'<div style="font-size:12px;color:#9ca3af">No Zwift stats yet'+(id?'':': no Zwift ID')+'</div>'}${su?row('ZRL',teams.length?esc(teams.join(', ')):(su.in?'no team yet':'not racing')):''}<div style="font-size:10px;color:#8b95a5;margin-top:6px">Click for the full profile and edits</div>`;
    const box=document.createElement('div'); box.innerHTML=html;
    box.style.cssText='position:fixed;z-index:200;min-width:210px;max-width:280px;padding:10px 12px;background:#0d1322;border:1px solid rgba(var(--accent-rgb),0.4);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,0.5);pointer-events:none';
    document.body.appendChild(box); rpHoverEl=box;
    const b=btn.getBoundingClientRect(), w=box.offsetWidth, hgt=box.offsetHeight;
    box.style.left=Math.max(8,Math.min(window.innerWidth-w-8,b.left))+'px';
    box.style.top=(b.bottom+hgt+12>window.innerHeight?Math.max(8,b.top-hgt-8):b.bottom+6)+'px';
  },180);
}
// Staff see a quick look at a rider when the pointer rests on their name anywhere in the app, and a click opens the profile (as on Members).
// rn(name, zwid, key, hoverOnly): hoverOnly leaves clicks alone (names inside a label, a draggable chip or a summary). rnName looks the id up by name.
const isStaffUI=()=>role==='admin'||role==='mod';
function rn(name,id,key,hoverOnly){
  const n=esc(name==null?'':String(name));
  if(!isStaffUI()||(!id&&!key)||!name) return n;
  return `<span class="rname" data-rid="${esc(String(id||''))}" data-rkey="${esc(String(key||''))}" ${hoverOnly?'data-h="1"':'title="Hover for a quick look, click for the profile"'}>${n}</span>`;
}
function rnName(name,hoverOnly){
  if(!isStaffUI()||!name) return esc(name==null?'':String(name));
  const low=String(name).toLowerCase(), r=(typeof riders!=='undefined'?riders:[]).find(x=>String(x.name||'').toLowerCase()===low);
  return r?rn(name,r.id,'',hoverOnly):esc(String(name));
}
(function(){
  const st=document.createElement('style'); st.textContent='.rname{cursor:help;border-bottom:1px dotted rgba(var(--accent-rgb),0.45)}.rname:not([data-h]){cursor:pointer}'; document.head.appendChild(st);
  document.addEventListener('mouseover',e=>{ const t=e.target.closest&&e.target.closest('.rname'); if(t) rpHover(t,t.dataset.rid,t.dataset.rkey); });
  document.addEventListener('mouseout',e=>{ if(e.target.closest&&e.target.closest('.rname')) rpHoverHide(); });
  document.addEventListener('click',e=>{ const t=e.target.closest&&e.target.closest('.rname'); if(t&&!t.dataset.h){ e.preventDefault(); openRider(t.dataset.rid,t.dataset.rkey); } });
})();
async function riderSave(){
  const g=id=>document.getElementById(id).value.trim(); let by=''; try{ by=localStorage.getItem('cgStaffName')||''; }catch(e){}
  rpMsg='';
  try{
    const res=await fetch('/api/profile',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ zwid:rpId, tz:g('pf-tz'), prefTeam:g('pf-pref'), trainer:g('pf-trainer'), bike:g('pf-bike'), note:g('pf-note'), by })});
    const d=await res.json(); if(!res.ok) throw new Error(d.error||('Request failed ('+res.status+')'));
    rpData={ ...rpData, details:d.details }; rpMsg='✓ Saved.';
  }catch(e){ rpMsg=e.message; }
  renderRider();
}
function riderLinks(m){
  if(!m.id||m.id<1) return m.name;
  const zra = `https://www.zwiftracing.app/riders/${encodeURIComponent(m.id)}`;
  const zp  = `https://zwiftpower.com/profile.php?z=${encodeURIComponent(m.id)}`;
  return `<span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap">
    <a href="${zra}" target="_blank" title="View on ZwiftRacing.app" style="color:inherit;text-decoration:none;border-bottom:1px dashed rgba(255,255,255,0.2)" onmouseover="this.style.color='var(--accent)';this.style.borderBottomColor='var(--accent)'" onmouseout="this.style.color='inherit';this.style.borderBottomColor='rgba(255,255,255,0.2)'">${esc(m.name)}</a>
    <span style="display:inline-flex;gap:3px;flex-shrink:0">
      <a href="${zra}" target="_blank" title="ZwiftRacing.app profile" style="font-size:9px;font-weight:700;padding:1px 5px;border-radius:3px;background:rgba(var(--accent-rgb),0.12);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.25);text-decoration:none;white-space:nowrap" onmouseover="this.style.background='rgba(var(--accent-rgb),0.25)'" onmouseout="this.style.background='rgba(var(--accent-rgb),0.12)'">ZRA</a>
      <a href="${zp}" target="_blank" title="ZwiftPower profile" style="font-size:9px;font-weight:700;padding:1px 5px;border-radius:3px;background:rgba(251,191,36,0.12);color:#FBBF24;border:1px solid rgba(251,191,36,0.25);text-decoration:none;white-space:nowrap" onmouseover="this.style.background='rgba(251,191,36,0.25)'" onmouseout="this.style.background='rgba(251,191,36,0.12)'">ZP</a>
    </span>
  </span>`;
}

// ── Render All ─────────────────────────────────────────────
function renderAll(){
  const data=riders;
  const active=data.filter(m=>m.active);
  const avg=active.length?Math.round(active.reduce((s,m)=>s+m.velo,0)/active.length):0;
  document.getElementById('s-riders').textContent=active.length;
  document.getElementById('s-riders-s').textContent=riders.length?`${riders.length} in roster${rosterMeta?.stale?' · stale':''}`:(rosterError?'Live roster unavailable':'Loading roster…');
  document.getElementById('s-velo').textContent=avg||'—';
  document.getElementById('s-velo-s').textContent=riders.length?(rosterMeta?.stale?'Cached':'Live'):'No live data';
  if(tttData&&tttData.week){
    const avail=tttData.signups.filter(s=>s.available).length;
    const spots=tttData.week.teams.reduce((n,t)=>n+t.max,0);
    document.getElementById('s-ttt').textContent=`${avail}/${spots}`;
    document.getElementById('s-ttt-s').textContent=new Date(tttData.week.date+'T00:00:00').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'});
  }
  document.getElementById('s-rides').textContent=rides.length;

  const top=[...active].sort((a,b)=>b.velo-a.velo).slice(0,10);
  document.getElementById('top10').innerHTML=top.map((m,i)=>`
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:7px">
      <div style="display:flex;align-items:center;gap:7px">
        <span style="font-size:10px;color:#9aa3b2;width:16px;text-align:right">${i+1}</span>
        ${window.uiAvatar?uiAvatar(m.name,m.cat,m.id):''}<span style="font-size:13px">${esc(m.name.split(' ')[0])}</span>
        ${catB(m.cat)}
        ${m.zraCat?`<span style="font-size:10px;color:${ZRA_COLOR[m.zraCat]||'#9ca3af'};font-weight:700">${m.zraCat}</span>`:''}
      </div>
      <span style="font-size:12px;font-family:monospace;color:var(--accent);font-weight:700">${m.velo}</span>
    </div>`).join('');

  const cats={};active.forEach(m=>{cats[m.cat]=(cats[m.cat]||0)+1;});
  const catArr=["A+","A","B","C","D"].filter(k=>cats[k]).map(k=>({cat:k,n:cats[k]}));
  const maxN=Math.max(...catArr.map(x=>x.n),1);
  document.getElementById('catdist').innerHTML=`<div style="display:flex;gap:10px;align-items:flex-end;height:90px">${
    catArr.map(e=>`<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:5px">
      <span style="font-size:11px;color:#9ca3af">${e.n}</span>
      <div style="width:100%;height:${Math.round(e.n/maxN*64)+8}px;background:${CAT_COLOR[e.cat]};border-radius:4px 4px 0 0;opacity:.85"></div>
      <span style="font-size:10px;color:#8b95a5">${e.cat}</span>
    </div>`).join('')}</div>`;

  renderRacing();
  renderMembers();
  renderRides();
  if(window.uiCharts) uiCharts();
}

// ── Racing ─────────────────────────────────────────────────
function renderRacing(){
  const data=riders;
  const search=(document.getElementById('r-search')||{value:''}).value.toLowerCase();
  const cat=(document.getElementById('r-cat')||{value:'All'}).value;
  const zra=(document.getElementById('r-zra')||{value:''}).value;
  const ph=(document.getElementById('r-ph')||{value:''}).value;
  let filtered=data.filter(m=>m.active&&
    personMatches(m,search)&&
    (cat==='All'||m.cat===cat)&&
    (!zra||m.zraCat===zra)&&
    (!ph||m.ph===ph)
  );
  const sorted=sortData(filtered,rSort);
  document.getElementById('r-badge').textContent=riders.length?`${filtered.length} of ${riders.length}${rosterMeta?.stale?' · cached':' · live ✓'}`:(rosterError?'Live roster unavailable':'Loading roster…');
  document.getElementById('r-badge').style.color=riders.length?(rosterMeta?.stale?'#FBBF24':'#10B981'):'#F87171';
  updateSortArrows('r',rSort);
  // The # is the rider's place in the club by vELO (equal ratings share a place), so it stays put when the table is sorted or filtered.
  const place=new Map(); { const all=riders.filter(m=>m.active).sort((x,y)=>y.velo-x.velo); let pos=0,last=null; all.forEach((m,i)=>{ if(m.velo!==last){ pos=i+1; last=m.velo; } place.set(m.id,pos); }); }
  document.getElementById('racing-body').innerHTML=sorted.map((m,i)=>{
    const barW=Math.min(m.velo/3500*100,100);
    return`<tr>
      <td style="color:#9aa3b2;font-family:monospace;font-size:11px">${place.get(m.id)||"–"}</td>
      <td style="white-space:nowrap">${toFlag(m.cc)} ${role==='member'&&memberRider&&m.id===memberRider.id?`<strong style="color:var(--accent)">${riderLinks(m)} ★</strong>`:riderLinks(m)}</td>
      <td>${catB(m.cat)} ${m.zraCat?`<span style="font-size:10px;color:${ZRA_COLOR[m.zraCat]||'#9ca3af'};font-weight:700;margin-left:4px">${m.zraCat}</span>`:''}</td>
      <td style="font-family:monospace;font-size:12px;color:#8b95a5">${m.ftp}w</td>
      <td style="font-family:monospace;font-size:12px;color:var(--accent);font-weight:700">${m.wkg}</td>
      <td><div style="display:flex;align-items:center;gap:8px">
        <div style="width:56px;height:4px;background:rgba(255,255,255,0.08);border-radius:2px"><div style="width:${barW}%;height:100%;background:var(--accent);border-radius:2px"></div></div>
        <span style="font-family:monospace;font-size:12px;color:#9ca3af">${m.velo}</span>
      </div></td>
      <td style="font-size:12px;color:#8b95a5">${m.ph?(PH_EMOJI[m.ph]||'⭐')+' '+m.ph:'—'}</td>
    </tr>`;
  }).join('');
}

// ── Members ────────────────────────────────────────────────
// Search by any of: name, Zwift ID, category, ZwiftRacing tier, phenotype, membership level, status, country. Every word typed must match something, so
// "ann b" finds Ann in category B and "1002" finds that Zwift ID.
function personMatches(m,q){
  const words=String(q||'').toLowerCase().split(/\s+/).filter(Boolean); if(!words.length) return true;
  const hay=[m.name,m.id,m.cat,m.zraCat,m.ph,(m.tier==='half'||m.tier==='associate')?'associate':'full',m.status,m.cc].join(' ').toLowerCase();
  return words.every(w=>hay.includes(w));
}
// Staff: everyone matching the current search and filters (not just the page on screen) as a spreadsheet file.
function exportMembersCsv(){
  const rows=window.mFilteredRows||[], yes=v=>v?'yes':'no';
  const head=['Name','Zwift ID','Level','Status','Category','ZwiftRacing tier','FTP (W)','W/kg','vELO','Phenotype','Country','On the club roster','Off-boarded: Discord','Off-boarded: Facebook','Off-boarded: ZwiftPower'];
  const body=rows.map(m=>[m.name,m.id,(m.tier==='half'||m.tier==='associate')?'associate':'full',m.status,m.cat||'',m.zraCat||'',m.ftp||'',m.wkg||'',m.velo||'',m.ph||'',(m.cc||'').toUpperCase(),yes(!m.noZwift),yes(m.ob_discord),yes(m.ob_fb),yes(m.ob_zp)]);
  if(window.TableFilter) TableFilter.downloadCsv(`cryogen-members-${new Date().toISOString().slice(0,10)}.csv`,[head,...body]);
}
let mQuick='';
const isAssocTier=m=>m.tier==='half'||m.tier==='associate';
const QUICK_VIEWS={
  assoc:{label:'Associates',test:isAssocTier},
  full:{label:'Full members',test:m=>!isAssocTier(m)},
  nozp:{label:'Not on ZwiftPower',test:m=>!m.ob_zp},
  nodisc:{label:'Not on Discord',test:m=>!m.ob_discord},
  nofb:{label:'Not on Facebook',test:m=>!m.ob_fb},
  notclub:{label:'Not on the Zwift roster',test:m=>!!m.noZwift},
  inactive:{label:'Not active',test:m=>!m.active}
};
function setQuick(k){ mQuick=(mQuick===k?'':k); mPage=1; renderMembers(); }
function renderQuickViews(){
  const el=document.getElementById('m-quick'); if(!el) return;
  const stf=(role==='admin'||role==='mod'); if(!stf&&mQuick&&['nozp','nodisc','nofb','notclub'].includes(mQuick)) mQuick='';
  el.innerHTML=Object.keys(QUICK_VIEWS).filter(k=>stf||!['nozp','nodisc','nofb','notclub'].includes(k)).map(k=>`<button type="button" class="chip${mQuick===k?' on':''}" aria-pressed="${mQuick===k}" onclick="setQuick('${k}')" style="padding:5px 10px;border-radius:14px;border:1px solid ${mQuick===k?'var(--accent)':'rgba(255,255,255,.12)'};background:${mQuick===k?'rgba(0,200,255,.15)':'rgba(255,255,255,.04)'};color:${mQuick===k?'var(--accent)':'#9ca3af'};font-size:12px;cursor:pointer">${QUICK_VIEWS[k].label}</button>`).join('');
}
function renderMembers(){
  renderOffboarding(); if(assocList||assocErr) renderAssocPanel();
  const data=[...riders,...wpOnly];
  const search=(document.getElementById('m-search')||{value:''}).value.toLowerCase();
  const cat=(document.getElementById('m-cat')||{value:'All'}).value;
  const ph=(document.getElementById('m-ph')||{value:''}).value;
  const zra=(document.getElementById('m-zra')||{value:''}).value;
  const tier=(document.getElementById('m-tier')||{value:''}).value;
  let filtered=data.filter(m=>
    personMatches(m,search)&&
    (cat==='All'||m.cat===cat)&&
    (!ph||m.ph===ph)&&
    (!zra||m.zraCat===zra)&&
    (!tier||m.tier===tier)&&
    (!mActive||m.active)&&
    (!mQuick||(QUICK_VIEWS[mQuick]&&QUICK_VIEWS[mQuick].test(m)))
  );
  renderQuickViews();
  mFilteredIds=filtered.map(m=>String(m.id)); window.mFilteredRows=filtered;
  { const eb=document.getElementById('m-export'); if(eb) eb.style.display=(role==='admin'||role==='mod')?'':'none'; }
  const sorted=sortData(filtered,mSort);
  const PER=15, total=Math.ceil(sorted.length/PER)||1;
  if(mPage>total)mPage=1;
  const page=sorted.slice((mPage-1)*PER,mPage*PER);
  document.getElementById('members-sub').textContent=`Showing ${filtered.length}${riders.length||wpOnly.length?' of '+(riders.length+wpOnly.length)+' members'+(wpOnly.length?` (${wpOnly.length} in WordPress but not in the Zwift club)`:''):' · live roster unavailable'}`;
  document.getElementById('m-page-info').textContent=`Page ${mPage} of ${total}`;
  updateSortArrows('m',mSort);
  renderBulkBar();
  renderBulkBar();
  
  const staffM=(role === 'admin' || role === 'mod');
  const tb=document.getElementById('tidy-open'); if(tb) tb.style.display=staffM?'':'none';
  document.getElementById('members-table-head').innerHTML = `
      ${staffM?`<th style="width:28px"><input type="checkbox" title="Select everyone who matches the filters" ${mFilteredIds.length&&mFilteredIds.every(id=>mSel.has(id))?'checked':''} onchange="mSelectAll(this.checked)"/></th>`:''}
      <th onclick="mSortBy('name')">Rider<span class="sortarrow" id="msa-name"></span></th>
      <th onclick="mSortBy('cc')" title="Country">🌍<span class="sortarrow" id="msa-cc"></span></th>
      <th onclick="mSortBy('cat')" title="Race category: A+ is strongest, D is entry level">Cat<span class="sortarrow" id="msa-cat"></span></th>
      <th onclick="mSortBy('zraCat')" title="Rating tier: the named band your vELO rating falls in">Rating tier<span class="sortarrow" id="msa-zraCat"></span></th>
      <th onclick="mSortBy('ftp')" title="FTP: about the most power you can hold for an hour, in watts">FTP<span class="sortarrow" id="msa-ftp"></span></th>
      <th onclick="mSortBy('wkg')" title="Watts per kilogram: power divided by weight">W/kg<span class="sortarrow" id="msa-wkg"></span></th>
      <th onclick="mSortBy('velo')" title="vELO: the ZwiftRacing.app rating, which rises when you beat higher-rated riders">vELO<span class="sortarrow active" id="msa-velo">↓</span></th>
      <th onclick="mSortBy('ph')" title="Phenotype: the kind of rider the numbers say you are">Phenotype<span class="sortarrow" id="msa-ph"></span></th>
      <th>ZRA Club</th>
      <th>Status</th>
      ${(role === 'admin' || role === 'mod') ? '<th>Actions</th>' : ''}
  `;
  
  document.getElementById('members-body').innerHTML=page.map(m=>{
    const isMe=role==='member'&&memberRider&&m.id===memberRider.id;
    const zraC=ZRA_COLOR[m.zraCat]||'#9ca3af';
    let statusBadgeColor = m.active ? 'rgba(16,185,129,0.12)' : 'rgba(255,255,255,0.04)';
    let statusTextColor = m.active ? '#10B981' : '#9aa3b2';
    let statusText = m.status.charAt(0).toUpperCase() + m.status.slice(1);
    
    if(m.status === 'suspended') { statusBadgeColor = 'rgba(245,158,11,0.12)'; statusTextColor = '#F59E0B'; }
    if(m.status === 'left') { statusBadgeColor = 'rgba(239,68,68,0.12)'; statusTextColor = '#F87171'; }
    
    return`<tr style="${isMe?'background:rgba(var(--accent-rgb),0.05)':''}">
      ${staffM?`<td style="width:28px"><input type="checkbox" ${mSel.has(String(m.id))?'checked':''} onchange="mSelect('${esc(String(m.id))}',this.checked)"/></td>`:''}
      <td style="min-width:230px">${toFlag(m.cc)} ${isMe?`<strong style="color:var(--accent)">${riderLinks(m)} ★</strong>`:riderLinks(m)}${staffM?` <button title="Open this rider's profile" onclick="openRider('${esc(String(m.id))}')" onmouseenter="rpHover(this,'${esc(String(m.id))}')" onmouseleave="rpHoverHide()" onfocus="rpHover(this,'${esc(String(m.id))}')" onblur="rpHoverHide()" style="padding:0 6px;font-size:12px;background:none;border:1px solid rgba(255,255,255,0.15);border-radius:5px;color:#9ca3af;cursor:pointer">👤</button>`:''}${m.tier==='associate'?' <span class="badge" style="background:rgba(168,85,247,0.15);color:#c084fc;font-size:9px">Associate</span>':''}</td>
      <td style="color:#8b95a5;font-size:12px">${m.cc.toUpperCase()}</td>
      <td>${catB(m.cat)}</td>
      <td>${m.zraCat?`<span style="font-size:11px;color:${zraC};font-weight:700">${m.zraCat}</span>`:'-'}</td>
      <td style="font-family:monospace;font-size:12px;color:#8b95a5">${m.noZwift?'—':m.ftp+'w'}</td>
      <td style="font-family:monospace;font-size:12px;color:var(--accent);font-weight:700">${m.noZwift?'—':m.wkg}</td>
      <td style="font-family:monospace;font-size:12px;color:#9ca3af">${m.noZwift?'—':m.velo}</td>
      <td style="font-size:12px;color:#8b95a5">${m.noZwift||!m.ph?'—':(PH_EMOJI[m.ph]||'⭐')+' '+m.ph}</td>
      <td style="font-size:11px;max-width:160px">${m.noZwift?'<div style="color:#FBBF24;font-weight:600">Not in the Zwift club</div><div style="color:#9aa3b2;font-size:10px;margin-top:2px">Member record in WordPress</div>':(()=>{
        const log = affiliationLog['r'+m.id];
        const club = m.raw?.club?.name || log?.club || 'CRYO-GEN';
        const firstSeen = log?.firstSeen ? new Date(log.firstSeen).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}) : '—';
        const changed = log?.changed ? new Date(log.changed).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}) : null;
        const isCryo = club.toLowerCase().includes('cryo');
        return `<div style="color:${isCryo?'#10B981':'#FBBF24'};font-weight:600">${club}</div>
          <div style="color:#9aa3b2;font-size:10px;margin-top:2px">${changed?'Changed: '+changed:'Since: '+firstSeen}</div>
          ${changed?`<div style="font-size:9px;color:#F87171">⚠️ Recently changed</div>`:''}`;
      })()}</td>
      <td><span class="badge" style="background:${statusBadgeColor};color:${statusTextColor}">${statusText}</span></td>
      
      ${(role === 'admin' || role === 'mod') ? `
        <td>
          <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center">
            <select onchange="changeTier(${m.id}, this.value)" style="width:auto;padding:2px 4px;font-size:11px;background:#0f1623;color:white;border:1px solid rgba(255,255,255,0.1);border-radius:4px">
              <option value="associate" ${m.tier==='associate'?'selected':''}>Associate</option>
              <option value="full" ${m.tier==='full'?'selected':''}>Full</option>
            </select>
            ${m.status === 'active' ? `<button onclick="updateStatus(${m.id}, 'suspended', 7)" style="padding:4px 8px;font-size:10px;background:rgba(245,158,11,0.1);color:#f59e0b;border:1px solid rgba(245,158,11,0.2);border-radius:4px">Suspend</button>` : ''}
            ${m.status === 'suspended' ? `<button onclick="updateStatus(${m.id}, 'active', 0)" style="padding:4px 8px;font-size:10px;background:rgba(16,185,129,0.1);color:#10B981;border:1px solid rgba(16,185,129,0.2);border-radius:4px">Unsuspend</button>` : ''}
            ${m.status !== 'left' ? `<button onclick="updateStatus(${m.id}, 'left', 0)" style="padding:4px 8px;font-size:10px;background:rgba(239,68,68,0.1);color:#f87171;border:1px solid rgba(239,68,68,0.2);border-radius:4px">Offboard</button>` : ''}
          </div>
        </td>` : ''}
    </tr>`;
  }).join('');
}
function changeMPage(d){const data=[...riders,...wpOnly];const PER=15;const total=Math.ceil(data.length/PER)||1;mPage=Math.max(1,Math.min(total,mPage+d));renderMembers();}

function trackAffiliations(rArr) {
  let changed = false;
  rArr.forEach(r => {
    const key = 'r' + r.id;
    const club = r.raw?.club?.name || 'Team CRYO-GEN';
    const zpCat = r.cat || '';
    if (!affiliationLog[key]) {
      affiliationLog[key] = { club, zpCat, firstSeen: new Date().toISOString(), history: [] };
      changed = true;
    } else if (affiliationLog[key].club !== club) {
      affiliationLog[key].history = affiliationLog[key].history || [];
      affiliationLog[key].history.push({ club: affiliationLog[key].club, until: new Date().toISOString() });
      affiliationLog[key].club = club;
      affiliationLog[key].changed = new Date().toISOString();
      changed = true;
    }
  });
  if (changed) localStorage.setItem('cg_aff', JSON.stringify(affiliationLog));
}

// ── Events & Sign-Up ───────────────────────────────────────
// Riders sign up for ZRL, TTT, Ladder and DIRT in one place (the Home card); this page keeps only what that card does not cover. Staff still see every series.
const HUB_SERIES=['ladder','zrl','dirt'];
function eventSeries(){ return role==='member'?SERIES.filter(s=>!HUB_SERIES.includes(s.id)):SERIES; }
function renderEvents(){
  const rider=role==='member', list=eventSeries();
  if(!list.some(s=>s.id===activeSeries)&&list.length) activeSeries=list[0].id;
  const note=document.getElementById('events-signup-note'), moved=document.getElementById('events-ttt-moved');
  if(note) note.style.display=rider?'flex':'none'; if(moved) moved.style.display=rider?'none':'flex';
  document.getElementById('series-tabs').innerHTML=list.map(s=>`
    <button class="tab${activeSeries===s.id?' active':''}" onclick="activeSeries='${s.id}';renderEvents()">${s.emoji} ${esc(s.name)}</button>
  `).join('');

  if(role==='admin'){
    const locked=lockedSeries[activeSeries];
    document.getElementById('event-admin-btns').innerHTML=`
      <button onclick="toggleSeriesLock('${activeSeries}')" style="display:flex;align-items:center;gap:6px;padding:7px 14px;background:${locked?'rgba(239,68,68,0.12)':'rgba(255,255,255,0.05)'};border:1px solid ${locked?'rgba(239,68,68,0.3)':'rgba(255,255,255,0.1)'};border-radius:8px;color:${locked?'#f87171':'#9ca3af'};font-size:12px">${locked?'🔒 Locked':'🔓 Lock'}</button>
      <button onclick="exportSeriesCsv('${activeSeries}')" style="display:flex;align-items:center;gap:6px;padding:7px 14px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:#9ca3af;font-size:12px">⬇️ Export CSV</button>
    `;
  }

  const s=SERIES.find(x=>x.id===activeSeries);
  if(!s){ document.getElementById('series-content').innerHTML=''; return; }   // a rider with no other series: the sign-up card above covers everything
  const sups=allSignups[activeSeries]||[];
  const locked=lockedSeries[activeSeries];
  const pct=Math.min(sups.length/s.max*100,100);

  let html=sharedError?`<div class="card" style="padding:12px 16px;margin-bottom:16px;border-color:rgba(251,191,36,0.3);color:#FBBF24;font-size:13px">⚠️ ${esc(sharedError)}</div>`:'';
  html+=`
    <div style="background:rgba(0,80,120,0.2);border:1px solid rgba(var(--accent-rgb),0.15);border-radius:12px;padding:20px;margin-bottom:20px">
      <div style="font-size:10px;font-weight:700;color:var(--accent);text-transform:uppercase;letter-spacing:.1em;margin-bottom:4px">Active Event</div>
      <div style="font-size:18px;font-weight:900;margin-bottom:4px">${s.emoji} ${esc(s.name)}</div>
      <div style="font-size:13px;color:#9ca3af;margin-bottom:16px">${esc(s.desc)}</div>
      <div style="display:flex;justify-content:space-between;font-size:11px;color:#8b95a5;margin-bottom:6px">
        <span>${sups.length} signed up</span><span>${s.max-sups.length} spots left</span>
      </div>
      <div style="height:6px;background:rgba(255,255,255,0.08);border-radius:3px">
        <div style="width:${pct}%;height:100%;background:var(--accent);border-radius:3px;transition:width .3s"></div>
      </div>
    </div>`;

  if(!locked){
    html+=`<div class="card" style="padding:16px;margin-bottom:20px">
      <label class="lbl">Sign Up for ${esc(s.name)}</label>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <input id="sup-zwid" class="inp" placeholder="Zwift ID (number)" style="width:140px" oninput="lookupZwid()" onkeydown="if(event.key==='Enter')doSignup()"/>
        <input id="sup-name" class="inp" placeholder="Your Zwift display name" style="flex:1;min-width:160px" onkeydown="if(event.key==='Enter')doSignup()"/>
        <select id="sup-cat" aria-label="Category" class="inp" style="width:65px"><option>A+</option><option>A</option><option selected>B</option><option>C</option><option>D</option></select>
        <button onclick="doSignup()" style="padding:9px 20px;background:#06b6d4;color:#000;font-weight:700;border-radius:8px;border:none;font-size:13px">Sign Up</button>
      </div>
      <div id="zwid-hint" style="font-size:11px;color:#10B981;margin-top:6px"></div>
    </div>`;
  } else {
    html+=`<div class="card" style="padding:14px 16px;margin-bottom:20px;display:flex;align-items:center;gap:10px;border-color:rgba(239,68,68,0.25)"><span style="color:#f87171;font-size:18px">🔒</span><span style="font-size:13px;color:#f87171">Sign-ups are locked for this event</span></div>`;
  }

  const byCat=["A+","A","B","C","D"].reduce((a,cat)=>{const r=sups.filter(s=>s.cat===cat);if(r.length)a.push({cat,r});return a;},[]);
  if(sups.length===0){
    html+=`<div class="card" style="padding:40px;text-align:center;color:#9aa3b2;font-size:14px">No sign-ups yet — be the first! 🚴</div>`;
  } else {
    html+=byCat.map(({cat,r})=>`
      <div class="card" style="margin-bottom:12px">
        <div style="padding:10px 16px;border-bottom:1px solid rgba(255,255,255,0.07);display:flex;align-items:center;gap:8px">${catB(cat)}<span style="font-size:11px;color:#8b95a5">${r.length} rider${r.length!==1?'s':''}</span></div>
        <div data-filterable>${r.map(s=>`<div style="padding:10px 16px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid rgba(255,255,255,0.04)">
          <div style="display:flex;align-items:center;gap:10px">
            <span style="color:#10B981">✓</span>
            <span>${esc(s.name)}</span>
            ${s.zwid?`<span style="font-size:10px;color:#9aa3b2;font-family:monospace">ID:${esc(s.zwid)}</span>`:''}
          </div>
          <div style="display:flex;align-items:center;gap:12px">
            <span style="font-size:11px;color:#9aa3b2">${new Date(s.ts).toLocaleDateString('en-GB',{day:'numeric',month:'short'})}</span>
            ${(role==='admin'||role==='mod')?`<button data-name="${esc(s.name)}" onclick="rmSignup('${activeSeries}',this.dataset.name)" style="background:none;border:none;color:#9aa3b2;font-size:16px;padding:0">×</button>`:''}
          </div>
        </div>`).join('')}</div>
      </div>`).join('');
  }
  document.getElementById('series-content').innerHTML=html;
}

function lookupZwid(){
  const id=document.getElementById('sup-zwid').value.trim();
  if(!id) { document.getElementById('zwid-hint').textContent=''; return; }
  const rider=riders.find(r=>r.id.toString()===id);
  if(rider){
    document.getElementById('sup-name').value=rider.name;
    document.getElementById('sup-cat').value=rider.cat;
    document.getElementById('zwid-hint').textContent=`✓ Found: ${rider.name} · ${rider.cat} · vELO ${rider.velo}`;
  } else {
    document.getElementById('zwid-hint').textContent='ID not found in live roster — enter name manually';
    document.getElementById('zwid-hint').style.color='#FBBF24';
  }
}
function doSignup(){
  const name=document.getElementById('sup-name').value.trim();
  const cat=document.getElementById('sup-cat').value;
  const zwid=document.getElementById('sup-zwid').value.trim();
  const s=SERIES.find(x=>x.id===activeSeries);
  if(!name){alert('Please enter your display name.');return;}
  if(lockedSeries[activeSeries]){alert('Sign-ups are locked.');return;}
  const sups=allSignups[activeSeries]||[];
  if(sups.find(x=>x.name.toLowerCase()===name.toLowerCase())){alert('Already signed up!');return;}
  if(sups.length>=s.max){alert('Event is full.');return;}
  sharedWrite('/api/signups',{series:activeSeries,name,cat,zwid}).then(ok=>{
    if(!ok)return;
    document.getElementById('sup-name').value='';
    document.getElementById('sup-zwid').value='';
    document.getElementById('zwid-hint').textContent='';
  });
}
function rmSignup(series,name){sharedWrite('/api/signups/remove',{series,name});}
function toggleSeriesLock(series){sharedWrite('/api/locks',{series,locked:!lockedSeries[series]});}
function exportSeriesCsv(series){
  const sups=allSignups[series]||[];
  const rows=[['Name','Category','Zwift ID','Signed Up'],...sups.map(s=>[s.name,s.cat,s.zwid||'',new Date(s.ts).toLocaleString()])];
  const csv=v=>{v=String(v);if(/^[=+\-@]/.test(v))v="'"+v;return /[",\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;};
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([rows.map(r=>r.map(csv).join(',')).join('\n')],{type:'text/csv'}));
  a.download=`cryogen_${series}.csv`; a.click();
}

// ── TTT Week ───────────────────────────────────────────────
let tttData=null, tttArchiveView=null, tttEditingTeams=false, tttSummary=null, tttEditingResults=false;
const TTT_STYLE_LABEL={race:'Competitive (captain decides)',casual:'Not bothered / social'};
const tttStaff=()=>role==='admin'||role==='mod';
const tttKey=n=>String(n||'').toLowerCase();
function tttRider(s){
  const data=riders;
  return data.find(r=>s.zwid&&String(r.id)===String(s.zwid))||data.find(r=>r.name.toLowerCase()===tttKey(s.name))||null;
}
// When the club database is over its limit the server answers with the last saved copy (header X-Stale); say so, and clear the note once it is live again.
(function(){ const f=window.fetch; window.fetch=async function(...a){ const r=await f.apply(this,a); try{ if(String(a[0]).startsWith('/api/')){ let b=document.getElementById('stale-banner');
  if(r.headers.get('X-Stale')==='1'){ window._staleAt=Date.now(); if(!b){ b=document.createElement('div'); b.id='stale-banner'; b.setAttribute('role','status'); b.style.cssText='position:fixed;bottom:12px;left:50%;transform:translateX(-50%);z-index:9999;background:#78350f;color:#fde68a;padding:8px 14px;border-radius:8px;font-size:13px;max-width:90vw;text-align:center'; document.body.appendChild(b); } b.textContent='Showing saved data: the club database is busy, so this may be a few minutes old.'; }
  else if(b && Date.now()-(window._staleAt||0)>60000) b.remove(); } }catch(e){} return r; }; })();   // cleared only after a minute with no saved copy, so one live reply does not hide it while others are still saved
function tttHeaders(){
  const h={'Content-Type':'application/json'};
  const t=sessionStorage.getItem('token'); if(t)h['Authorization']='Bearer '+t;
  try{ const n=localStorage.getItem('cgStaffName'); if(n) h['X-Staff-Name']=encodeURIComponent(n).slice(0,120); }catch(e){}
  return h;
}
async function loadTtt(){
  tttArchiveView=null;
  const el=document.getElementById('ttt-root');
  try{
    const res=await fetch('/api/ttt',{headers:tttHeaders()});
    const d=await res.json();
    if(!res.ok)throw new Error(d.error||('HTTP '+res.status));
    tttData=d;
  }catch(e){ el.innerHTML=`<div class="card" style="padding:16px;color:#FBBF24;font-size:13px">⚠️ TTT data could not be loaded: ${esc(e.message)}</div>`; return; }
  renderTtt();
}
async function loadTttSummary(){
  try{ const res=await fetch('/api/ttt',{headers:tttHeaders()}); if(res.ok){ tttData=await res.json(); renderAll(); } }catch(e){}
  if(role==='member'&&sessionStorage.getItem('sso')) loadTttMine();
}
// What "Run it back" would do for this rider (their last available sign-up), so the button can say it.
async function loadTttMine(){
  try{ const res=await fetch('/api/ttt/mine',{headers:tttHeaders()}); if(res.ok){ tttMineData=await res.json(); if(tttData&&!tttArchiveView) renderTtt(); } }catch(e){}
}
function tttRunItBack(){
  tttWrite('/api/ttt/repeat').then(ok=>{ if(ok){ loadTttMine(); if(document.getElementById('my-ttt')) loadMyTtt(); } });
}
function tttRepeatText(r){
  return [TTT_STYLE_LABEL[r.style]||'',r.doubleUp?'happy to double up':'',r.captain?'⭐ captain':'',r.preferred.length?'teams: '+r.preferred.join(', '):'no team preference'].filter(Boolean).join(' · ');
}
function tttRepeatCard(d){
  const m=tttMineData; if(!m||!m.repeat||!d.week.open) return '';
  const r=m.repeat;
  if(m.signup&&m.signup.available&&r.same) return `<div class="card" style="padding:12px 16px;margin-bottom:16px;font-size:13px;color:#10B981">✅ You're signed up this week with the same settings as last time.</div>`;
  return `<div class="card" style="padding:14px 16px;margin-bottom:16px;border-color:rgba(var(--accent-rgb),0.35);display:flex;gap:14px;align-items:center;flex-wrap:wrap">
    <button class="btn-cyan" style="width:auto;padding:10px 20px;font-size:14px" onclick="tttRunItBack()">🔁 Run it back</button>
    <div style="flex:1;min-width:200px"><div style="font-size:13px;font-weight:700">${m.signup&&m.signup.available?'Switch back to last time\'s settings':'Same as last time, one tap'}</div>
      <div style="font-size:12px;color:#9ca3af">Signs you up as available with: ${esc(tttRepeatText(r))}. You can still change anything below.</div></div></div>`;
}
async function tttWrite(path,payload){
  let res,d;
  try{ res=await fetch(path,{method:'POST',headers:tttHeaders(),body:JSON.stringify(payload||{})}); d=await res.json(); }
  catch(e){ alert('Could not reach the server. Please try again.'); return false; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return false; }
  tttSummary=d.summary||null;
  tttData=d; tttArchiveView=null; renderTtt();
  if(role==='member'&&sessionStorage.getItem('sso')&&/\/api\/ttt\/(signup|withdraw)/.test(path)) loadTttMine();
  return true;
}
async function tttShowArchive(id){
  if(!id){ tttArchiveView=null; renderTtt(); return; }
  try{
    const res=await fetch('/api/ttt/archive?id='+encodeURIComponent(id),{headers:tttHeaders()});
    const d=await res.json(); if(!res.ok)throw new Error(d.error);
    tttArchiveView=d; renderTtt();
  }catch(e){ alert('Could not load that week: '+e.message); }
}
function tttLineups(d,opts){
  const teams=d.week.teams;
  const byTeam=Object.fromEntries(teams.map(t=>[t.id,[]]));
  for(const s of d.signups){ for(const id of (d.assign[tttKey(s.name)]||[])) if(byTeam[id])byTeam[id].push(s); }
  const mine=memberRider?tttKey(memberRider.name):'';
  return `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px">${teams.map(t=>{
    const list=byTeam[t.id]; const velos=list.map(s=>(tttRider(s)||{}).velo).filter(Boolean);
    const avg=velos.length?Math.round(velos.reduce((a,b)=>a+b,0)/velos.length):0;
    const full=list.length>=t.max;
    return `<div class="card" style="padding:14px">
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:2px"><span style="font-weight:800">${esc(t.name)}</span><span style="font-size:11px;color:${full?'#f87171':'#8b95a5'}">${list.length}/${t.max}</span></div>
      <div style="font-size:11px;color:#8b95a5;margin-bottom:8px">${esc([t.level,t.zone].filter(Boolean).join(' · '))}${avg?` · avg vELO ${avg}`:''}</div>
      ${(d.week.results||{})[t.id]?`<div style="font-size:12px;font-weight:700;color:#FBBF24;margin:-4px 0 8px">🏁 ${esc(tttResultText(d.week.results[t.id]))}</div>`:''}
      ${list.length?list.map(s=>{const r=tttRider(s);const cat=s.cat||(r&&r.cat)||'';const cap=(d.captains||{})[t.id]===tttKey(s.name);return `<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;font-size:13px;${tttKey(s.name)===mine?'color:var(--accent);font-weight:700':''}"><span>${cap?'<span title="Captain">⭐</span> ':''}${cat?catB(esc(cat))+' ':''}${esc(s.name)}${cap?' <span style="font-size:10px;color:#FBBF24">captain</span>':''}</span><span style="font-size:11px;color:#8b95a5">${r&&r.velo?r.velo:''}</span></div>`;}).join(''):`<div style="font-size:12px;color:#9aa3b2">No riders yet</div>`}
      ${tttStaff()&&!tttArchiveView&&list.length?`<select class="inp" style="margin-top:8px;padding:4px 6px;font-size:12px" data-team="${esc(t.id)}" onchange="tttWrite('/api/ttt/captain',{team:this.dataset.team,name:this.value})"><option value="">⭐ Captain: none</option>${list.map(s=>`<option value="${esc(s.name)}" ${(d.captains||{})[t.id]===tttKey(s.name)?'selected':''}>⭐ ${esc(s.name)}${s.captain?' (volunteer)':''}</option>`).join('')}</select>`:''}
    </div>`;}).join('')}</div>`;
}
const ordinal=n=>n+(['th','st','nd','rd'][(n%100-20)%10]||['th','st','nd','rd'][n%100]||'th');
function tttResultText(r){
  if(!r)return '';
  if(r.dnf)return 'DNF';
  return [r.position?`${ordinal(r.position)}${r.of?` of ${r.of}`:''}`:'',r.time].filter(Boolean).join(' · ');
}
function tttResults(d){
  const res=d.week.results||{}; const w=d.week;
  const rows=w.teams.filter(t=>res[t.id]).map(t=>({t,r:res[t.id]}))
    .sort((a,b)=>(a.r.dnf-b.r.dnf)||((a.r.position||9999)-(b.r.position||9999))||String(a.r.time).localeCompare(String(b.r.time)));
  const editBtn=tttStaff()?`<button class="tab" onclick="tttEditingResults=!tttEditingResults;renderTtt()">🏆 ${rows.length?'Edit':'Enter'} results</button>`:'';
  if(!rows.length&&!tttStaff())return '';
  return `<div class="card" style="padding:16px;margin-bottom:20px">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:${rows.length||tttEditingResults?'10px':'0'}"><label class="lbl" style="margin:0">🏆 Results</label>${editBtn}</div>
    ${tttEditingResults&&tttStaff()?tttResultsEditor(d):''}
    ${rows.length?`<table style="width:100%;font-size:13px;border-collapse:collapse"><thead><tr style="color:#8b95a5;font-size:10px;text-transform:uppercase;text-align:left"><th style="padding:4px 6px">Team</th><th style="padding:4px 6px">Placing</th><th style="padding:4px 6px">Time</th><th></th></tr></thead><tbody>
      ${rows.map(({t,r},i)=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:6px;font-weight:700">${i===0&&r.position===1?'🥇 ':''}${esc(t.name)} <span style="font-weight:400;font-size:11px;color:#8b95a5">${esc([t.level,t.zone].filter(Boolean).join(' · '))}</span></td>
        <td style="padding:6px">${r.dnf?'<span style="color:#f87171">DNF</span>':r.position?`${ordinal(r.position)}${r.of?` <span style="color:#8b95a5">of ${r.of}</span>`:''}`:'—'}</td>
        <td style="padding:6px;font-family:monospace">${esc(r.time||'—')}</td>
        <td style="padding:6px;text-align:right">${safeUrl(r.link)?`<a href="${safeUrl(r.link)}" target="_blank" rel="noopener" style="color:var(--accent);font-size:12px">Results →</a>`:''}</td></tr>`).join('')}
    </tbody></table>`:tttEditingResults?'':'<div style="font-size:12px;color:#8b95a5;margin-top:6px">No results yet — add them after the race.</div>'}
  </div>`;
}
function tttResultsEditor(d){
  const w=d.week; const res=w.results||{};
  const raced=new Set(Object.values(d.assign).flat());
  const teams=w.teams.filter(t=>raced.has(t.id)||res[t.id]);
  const list=teams.length?teams:w.teams;
  return `<div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:10px;padding:12px;margin-bottom:12px;overflow-x:auto">
    <table style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr style="color:#8b95a5;font-size:10px;text-transform:uppercase;text-align:left"><th style="padding:4px">Team</th><th style="padding:4px">Time</th><th style="padding:4px">Position</th><th style="padding:4px">of</th><th style="padding:4px">Results link</th><th style="padding:4px">DNF</th></tr></thead><tbody>
    ${list.map(t=>{const r=res[t.id]||{};return `<tr data-result-team="${esc(t.id)}"><td style="padding:4px;font-weight:600;white-space:nowrap">${esc(t.name)}</td>
      <td style="padding:4px"><input class="inp" data-f="time" placeholder="24:31" value="${esc(r.time||'')}" style="width:80px;padding:5px 7px"/></td>
      <td style="padding:4px"><input class="inp" data-f="position" inputmode="numeric" placeholder="12" value="${r.position??''}" style="width:60px;padding:5px 7px"/></td>
      <td style="padding:4px"><input class="inp" data-f="of" inputmode="numeric" placeholder="45" value="${r.of??''}" style="width:60px;padding:5px 7px"/></td>
      <td style="padding:4px"><input class="inp" data-f="link" placeholder="https://…" value="${esc(r.link||'')}" style="min-width:160px;padding:5px 7px"/></td>
      <td style="padding:4px;text-align:center"><input type="checkbox" data-f="dnf" ${r.dnf?'checked':''}/></td></tr>`;}).join('')}
    </tbody></table>
    <div style="display:flex;gap:8px;margin-top:10px"><button class="btn-cyan" style="width:auto;padding:8px 16px" onclick="tttSaveResults('${esc(w.id)}')">Save results</button><span style="font-size:11px;color:#8b95a5;align-self:center">Leave a team blank if it didn't race. New results are posted to the club Discord once; later corrections are not.</span></div>
  </div>`;
}
async function tttSaveResults(weekId){
  const results={};
  document.querySelectorAll('tr[data-result-team]').forEach(tr=>{
    const g=f=>tr.querySelector(`[data-f="${f}"]`);
    results[tr.dataset.resultTeam]={time:g('time').value.trim(),position:g('position').value.trim(),of:g('of').value.trim(),link:g('link').value.trim(),dnf:g('dnf').checked};
  });
  let res,d;
  try{ res=await fetch('/api/ttt/results',{method:'POST',headers:tttHeaders(),body:JSON.stringify({weekId,results})}); d=await res.json(); }
  catch(e){ alert('Could not reach the server. Please try again.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  tttEditingResults=false;
  if(tttArchiveView){ tttArchiveView=d; } else { tttData=d; }
  renderTtt();
}
function tttMyStatus(d){
  if(role!=='member'||!memberRider||!d.week.published)return '';
  const k=tttKey(memberRider.name); const me=d.signups.find(s=>tttKey(s.name)===k);
  if(!me)return `<div class="card" style="padding:14px 16px;margin-bottom:16px;border-color:rgba(var(--accent-rgb),0.5);font-size:14px">🙋 <b>You are not on a TTT team yet.</b> Sign up for this week and you will be placed on one. <button type="button" class="btn" style="font-size:13px;padding:4px 12px;margin-left:6px" onclick="var e=document.getElementById('ttt-name');if(e){e.scrollIntoView({behavior:'smooth',block:'center'});e.focus();}">Join a team</button></div>`;
  const teams=(d.assign[k]||[]).map(id=>(d.week.teams.find(t=>t.id===id)||{name:id}).name);
  const pos=(d.waitlist||[]).findIndex(n=>tttKey(n)===k)+1;
  const box=(c,t)=>`<div class="card" style="padding:14px 16px;margin-bottom:16px;border-color:${c}55;font-size:14px">${t}</div>`;
  const capOf=d.week.teams.filter(t=>(d.captains||{})[t.id]===k).map(t=>t.name);
  const myRes=(d.assign[k]||[]).map(id=>(d.week.results||{})[id]?`${(d.week.teams.find(t=>t.id===id)||{name:id}).name}: ${tttResultText(d.week.results[id])}`:'').filter(Boolean);
  if(teams.length)return box('#10B981',`✅ You're riding for <b>${esc(teams.join(' and '))}</b> this week.${myRes.length?`<div style="margin-top:6px">🏁 ${esc(myRes.join(' · '))}</div>`:''}${capOf.length?`<div style="margin-top:6px">⭐ You're <b>captain</b> of ${esc(capOf.join(' and '))}.</div>`:''}`);
  if(pos)return box('#FBBF24',`⏳ You're <b>#${pos}</b> on the waitlist. If a place opens up you'll be moved in automatically.`);
  return '';
}
function tttSignupForm(d){
  const week=d.week; const me=memberRider||{};
  const existing=d.signups.find(s=>tttKey(s.name)===tttKey(me.name));
  const pref=new Set(existing?existing.preferred:[]);
  if(!week.open) return `<div class="card" style="padding:14px 16px;margin-bottom:20px;color:#f87171;font-size:13px">🔒 Sign-ups are closed for this week.</div>`;
  return `<div class="card" style="padding:16px;margin-bottom:20px">
    <label class="lbl">${existing?'Update your sign-up':'Sign up for this week'}</label>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
      <input id="ttt-name" class="inp" placeholder="Your Zwift display name" style="flex:1;min-width:180px" value="${esc(me.name||'')}"/>
      <input id="ttt-zwid" class="inp" placeholder="Zwift ID" style="width:120px" value="${esc(me.id||'')}"/>
      <select id="ttt-cat" aria-label="Category" class="inp" style="width:70px">${['','A+','A','B','C','D'].map(c=>`<option ${c===(existing?existing.cat:me.cat||'')?'selected':''}>${c}</option>`).join('')}</select>
    </div>
    <div style="display:flex;gap:16px;flex-wrap:wrap;font-size:13px;margin-bottom:10px">
      <label><input type="radio" name="ttt-avail" value="yes" ${!existing||existing.available?'checked':''}/> Available this week</label>
      <label><input type="radio" name="ttt-avail" value="no" ${existing&&!existing.available?'checked':''}/> Not available</label>
      <label><input type="checkbox" id="ttt-double" ${existing&&existing.doubleUp?'checked':''}/> Happy to double up</label>
      <label><input type="checkbox" id="ttt-captain" ${existing&&existing.captain?'checked':''}/> ⭐ Happy to captain</label>
    </div>
    <label class="lbl">Riding style</label>
    <select id="ttt-style" class="inp" style="margin-bottom:10px">${Object.entries(TTT_STYLE_LABEL).map(([k,v])=>`<option value="${k}" ${existing&&existing.style===k?'selected':''}>${v}</option>`).join('')}</select>
    <label class="lbl">Preferred teams</label>
    <div style="display:flex;flex-wrap:wrap;gap:6px 14px;font-size:13px;margin-bottom:10px">${week.teams.map(t=>`<label><input type="checkbox" class="ttt-pref" value="${esc(t.id)}" ${pref.has(t.id)?'checked':''}/> ${esc(t.name)} <span style="color:#8b95a5;font-size:11px">${esc([t.level,t.zone].filter(Boolean).join(' · '))}</span></label>`).join('')}</div>
    <textarea id="ttt-comments" class="inp" rows="2" placeholder="Comments for the TTT admins (only staff can see these)" style="margin-bottom:10px"></textarea>
    <div style="display:flex;gap:8px"><button class="btn-cyan" style="width:auto;padding:9px 20px" onclick="tttSubmit()">${existing?'Update':'Sign Up'}</button>
    ${existing?`<button onclick="tttWithdraw(${esc(JSON.stringify(existing.name))})" style="padding:9px 14px;background:rgba(239,68,68,0.1);color:#f87171;border:1px solid rgba(239,68,68,0.25);border-radius:8px;font-size:13px">Withdraw</button>`:''}</div>
  </div>`;
}
function tttSubmit(){
  const name=document.getElementById('ttt-name').value.trim();
  if(!name){alert('Please enter your name.');return;}
  tttWrite('/api/ttt/signup',{
    name, zwid:document.getElementById('ttt-zwid').value.trim(), cat:document.getElementById('ttt-cat').value,
    available:document.querySelector('input[name="ttt-avail"]:checked').value==='yes',
    doubleUp:document.getElementById('ttt-double').checked, style:document.getElementById('ttt-style').value,
    captain:document.getElementById('ttt-captain').checked,
    preferred:[...document.querySelectorAll('.ttt-pref:checked')].map(c=>c.value),
    comments:document.getElementById('ttt-comments').value,
  });
}
// In-page "Are you sure?" (the browser's confirm() is blocked in some browsers and cannot be tested). Resolves true/false.
function cgConfirm(msg, yes){ return new Promise(res=>{
  const o=document.createElement('div'); o.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:99999;display:flex;align-items:center;justify-content:center;padding:16px';
  const b=document.createElement('div'); b.style.cssText='background:#0f1724;border:1px solid rgba(255,255,255,.15);border-radius:14px;padding:20px;max-width:360px;width:100%;color:#e5e7eb;font-size:14px;line-height:1.5';
  const p=document.createElement('p'); p.style.margin='0 0 16px'; p.textContent=msg; b.appendChild(p);
  const row=document.createElement('div'); row.style.cssText='display:flex;gap:10px;justify-content:flex-end';
  const done=v=>{ o.remove(); res(v); };
  const no=document.createElement('button'); no.textContent='Cancel'; no.style.cssText='padding:9px 16px;border-radius:8px;border:1px solid rgba(255,255,255,.2);background:transparent;color:#e5e7eb;cursor:pointer'; no.onclick=()=>done(false);
  const ok=document.createElement('button'); ok.textContent=yes||'Yes, do it'; ok.style.cssText='padding:9px 16px;border-radius:8px;border:0;background:#ef4444;color:#fff;font-weight:700;cursor:pointer'; ok.onclick=()=>done(true);
  row.append(no,ok); b.appendChild(row); o.appendChild(b); o.onclick=e=>{ if(e.target===o) done(false); }; document.body.appendChild(o); ok.focus(); }); }
async function tttWithdraw(name){ if(await cgConfirm(`Withdraw ${name} from this week's TTT?`,'Withdraw')) tttWrite('/api/ttt/withdraw',{name}); }
let tttImport=null, tttPlan=null, tttMineData=null;
const tttTeamName=d=>Object.fromEntries(d.week.teams.map(t=>[t.id,t.name]));
// One rider as a chip: drag it to a team (or back to the unplaced pool), or use the small menu, which works on a phone. ⭐ sets the captain.
function tttChip(d,s,from){
  const k=tttKey(s.name), r=tttRider(s), cat=s.cat||(r&&r.cat)||'', tn=tttTeamName(d);
  const cap=from&&(d.captains||{})[from]===k;
  const wants=(s.preferred||[]).map(id=>tn[id]||id);
  const tip=[s.name,r&&r.velo?'vELO '+r.velo:'',TTT_STYLE_LABEL[s.style]||'',s.doubleUp?'happy to double up':'',wants.length?'wants: '+wants.join(', '):'no team preference',s.captain?'volunteered to captain':''].filter(Boolean).join(' · ');
  const opts=d.week.teams.filter(t=>t.id!==from).map(t=>`<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
  const star=from?`<button class="ttt-star" title="${cap?'Captain: tap to clear':'Make captain'}" data-team="${esc(from)}" data-name="${esc(s.name)}" onclick="tttCaptainToggle(this)" style="color:${cap?'#FBBF24':s.captain?'#9ca3af':'#374151'}">${cap?'★':'☆'}</button>`:'';
  return `<div class="ttt-chip" draggable="true" title="${esc(tip)}" data-k="${esc(k)}" data-from="${esc(from||'')}" ondragstart="tttDrag(event,this)">
    ${cat?catB(esc(cat)):''}<span class="ttt-chip-name">${rnName(s.name,true)}</span>${s.style==='race'?'<span title="Competitive">🏁</span>':''}${s.doubleUp?'<span class="ttt-tag" title="Happy to double up">×2</span>':''}${star}
    <select class="ttt-mv" data-k="${esc(k)}" data-from="${esc(from||'')}" onchange="tttMoveSel(this)" title="Move"><option value="">${from?'⇄':'Place in…'}</option>${opts}${from?'<option value="__out">↩ Unplace</option>':''}</select></div>`;
}
function tttBoard(d){
  const w=d.week, byTeam=Object.fromEntries(w.teams.map(t=>[t.id,[]]));
  for(const s of d.signups) for(const id of (d.assign[tttKey(s.name)]||[])) if(byTeam[id]) byTeam[id].push(s);
  const pool=d.signups.filter(s=>s.available&&!(d.assign[tttKey(s.name)]||[]).length).sort((a,b)=>a.name.localeCompare(b.name));
  const away=d.signups.filter(s=>!s.available).sort((a,b)=>a.name.localeCompare(b.name));
  const zone=(attrs,inner,extra)=>`<div class="ttt-zone" ${attrs} ondragover="event.preventDefault();this.classList.add('ttt-over')" ondragleave="this.classList.remove('ttt-over')" ondrop="tttDrop(event,this)" style="${extra||''}">${inner}</div>`;
  const cards=w.teams.map(t=>{
    const list=byTeam[t.id], velos=list.map(s=>(tttRider(s)||{}).velo).filter(Boolean), avg=velos.length?Math.round(velos.reduce((a,b)=>a+b,0)/velos.length):0;
    const over=list.length>t.max, full=list.length>=t.max, thin=list.length>0&&list.length<4;
    const col=over?'#f87171':full?'#10B981':thin?'#FBBF24':'#8b95a5';
    const capKey=(d.captains||{})[t.id], capName=capKey&&(d.signups.find(s=>tttKey(s.name)===capKey)||{}).name;
    return zone(`data-team="${esc(t.id)}"`,`<div style="display:flex;justify-content:space-between;align-items:baseline;gap:6px"><b style="font-size:14px">${esc(t.name)}</b><span style="font-size:12px;font-weight:700;color:${col}">${list.length}/${t.max}</span></div>
      <div style="font-size:11px;color:#8b95a5;margin-bottom:4px">${esc([t.level,t.zone].filter(Boolean).join(' · '))}${avg?` · avg vELO ${avg}`:''}</div>
      <div style="height:4px;border-radius:99px;background:rgba(255,255,255,0.08);margin-bottom:8px"><div style="height:4px;border-radius:99px;width:${Math.min(100,Math.round(list.length/t.max*100))}%;background:${col}"></div></div>
      ${list.length?`<div style="display:flex;flex-direction:column;gap:5px">${list.map(s=>tttChip(d,s,t.id)).join('')}</div>`:'<div style="font-size:12px;color:#9aa3b2;padding:10px 0;text-align:center">Drop riders here</div>'}
      ${list.length?`<div style="font-size:11px;margin-top:8px;color:${capName?'#FBBF24':'#8b95a5'}">${capName?'★ Captain: '+rnName(capName):thin?'⚠️ Needs 4 or more riders':'☆ No captain yet'}</div>`:''}`,`border-color:${over?'rgba(248,113,113,0.5)':'rgba(255,255,255,0.1)'}`);
  }).join('');
  return `<style>.ttt-zone{border:1px solid rgba(255,255,255,0.1);border-radius:12px;padding:10px 12px;background:rgba(255,255,255,0.025);min-height:90px}.ttt-over{outline:2px dashed var(--accent);background:rgba(var(--accent-rgb),0.06)}
    .ttt-chip{display:flex;align-items:center;gap:6px;padding:5px 8px;border:1px solid rgba(255,255,255,0.12);border-radius:8px;background:#0f1623;font-size:13px;cursor:grab}.ttt-chip:active{cursor:grabbing}
    .ttt-chip-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}.ttt-tag{font-size:10px;font-weight:700;padding:0 5px;border-radius:99px;background:rgba(var(--accent-rgb),0.12);color:var(--accent)}
    .ttt-star{background:none;border:none;font-size:15px;line-height:1;padding:0 2px;cursor:pointer}.ttt-mv{width:24px;max-width:78px;font-size:11px;padding:2px;background:#0f1623;color:#9ca3af;border:1px solid rgba(255,255,255,0.14);border-radius:5px}
    .ttt-pool .ttt-chip{display:inline-flex}</style>
    ${zone('data-team=""',`<div style="font-size:11px;font-weight:700;text-transform:uppercase;color:${pool.length?'#FBBF24':'#10B981'};margin-bottom:6px">Not in a team yet · ${pool.length}</div>
      <div class="ttt-pool" style="display:flex;flex-wrap:wrap;gap:6px">${pool.length?pool.map(s=>tttChip(d,s,'')).join(''):'<span style="font-size:12px;color:#10B981">✅ Everyone who is available has a team.</span>'}</div>
      <div style="font-size:11px;color:#8b95a5;margin-top:6px">Drag a rider onto a team, or use the small menu on each rider. Riders with ×2 are happy to be in two teams: drop them on a second team too.</div>`,'margin-bottom:12px')}
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px">${cards}</div>
    ${away.length?`<details style="margin-top:12px"><summary style="cursor:pointer;font-size:12px;color:#9ca3af">${away.length} rider${away.length===1?'':'s'} not available this week</summary><div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">${away.map(s=>`<span style="font-size:12px;padding:3px 9px;border-radius:99px;background:rgba(255,255,255,0.05);color:#8b95a5">${esc(s.name)}</span>`).join('')}</div></details>`:''}`;
}
function tttDrag(ev,el){ ev.dataTransfer.setData('text/plain',JSON.stringify({ k:el.dataset.k, from:el.dataset.from })); ev.dataTransfer.effectAllowed='move'; }
function tttDrop(ev,el){
  ev.preventDefault(); el.classList.remove('ttt-over');
  let p; try{ p=JSON.parse(ev.dataTransfer.getData('text/plain')); }catch(e){ return; }
  tttMove(p.k,p.from,el.dataset.team);
}
function tttMoveSel(el){ const v=el.value; el.value=''; if(!v) return; tttMove(el.dataset.k,el.dataset.from,v==='__out'?'':v); }
function tttMove(k,from,to){
  const d=tttData; if(!d||!d.week||from===to) return;
  const cur=[...(d.assign[k]||[])];
  let next;
  if(!to) next=cur.filter(id=>id!==from);
  else if(from) next=[...new Set(cur.map(id=>id===from?to:id))];
  else next=[...new Set([to,...cur])];
  if(next.length>2){ alert('A rider can be in at most 2 teams. Take them out of one first.'); return; }
  const team=to&&d.week.teams.find(t=>t.id===to);
  if(team){ const n=Object.values(d.assign).filter(ids=>ids.includes(to)).length; if(n>=team.max&&!confirm(team.name+' already has '+n+' of '+team.max+' riders. Add them anyway?')) return; }
  const s=d.signups.find(x=>tttKey(x.name)===k); if(!s) return;
  tttWrite('/api/ttt/assign',{ name:s.name, teams:next });
}
function tttCaptainToggle(el){
  const team=el.dataset.team, k=tttKey(el.dataset.name), cur=(tttData.captains||{})[team];
  tttWrite('/api/ttt/captain',{ team, name:cur===k?'':el.dataset.name });
}
// Sign-ups from the club's Google Form sheet: preview, then bring them in as real sign-ups.
async function tttImportRun(apply){
  if(!apply){ tttImport={ loading:true }; renderTtt(); }
  let res,d; try{ res=await fetch('/api/ttt/import-sheet',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ apply })}); d=await res.json(); }catch(e){ tttImport={ error:'Could not reach the server.' }; renderTtt(); return; }
  if(!res.ok){ tttImport={ error:d.error||('Request failed ('+res.status+')') }; renderTtt(); return; }
  if(apply){ tttData=d; tttSummary=null; tttImport={ done:d.imported }; } else tttImport={ preview:d.preview };
  renderTtt();
}

// The published teams on the TEAM LIST tab, compared with the teams here: which columns were read, who the app already agrees on, and who can be placed.
let tttBoardImp=null;
async function tttBoardRun(apply,overwrite){
  if(!apply){ tttBoardImp={ loading:true }; renderTtt(); }
  let res,d; try{ res=await fetch('/api/ttt/import-board',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ apply:!!apply, overwrite:!!overwrite })}); d=await res.json(); }catch(e){ tttBoardImp={ error:'Could not reach the server.' }; renderTtt(); return; }
  if(!res.ok){ tttBoardImp={ error:d.error||('Request failed ('+res.status+')') }; renderTtt(); return; }
  if(apply){ const b=d.board; tttData=d; tttSummary=null; tttBoardImp={ done:b }; } else tttBoardImp={ preview:d.preview };
  renderTtt();
}
function tttBoardCard(){
  const c=tttBoardImp; if(!c) return '';
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  let body;
  if(c.loading) body='<div style="font-size:13px;color:#9ca3af">Reading the TEAM LIST tab…</div>';
  else if(c.error) body=`<div style="font-size:13px;color:#FBBF24">${esc(c.error)}</div>`;
  else if(c.done) body=`<div style="font-size:13px;color:#10B981">✅ ${c.done.placed} rider${c.done.placed===1?'':'s'} placed${c.done.created?`, ${c.done.created} new sign-up${c.done.created===1?'':'s'} created`:''}.${c.done.skipped.length?` <span style="color:#FBBF24">${c.done.skipped.length} left out: ${esc(c.done.skipped.slice(0,4).map(x=>x.name+' ('+x.reason+')').join(', '))}</span>`:''}</div>`;
  else{
    const p=c.preview, n=p.counts, st={ same:['#10B981','agrees'], unplaced:['var(--accent)','can be placed'], new:['var(--accent)','new sign-up'], elsewhere:['#FBBF24','app has another team'], 'also-listed':['#8b95a5','also listed here — two-team limit or team full'], 'no-team':['#8b95a5','no team of that name here'] };
    const place=n.unplaced+n.new;
    body=`<div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Read from <b style="color:#e5e7eb">${esc(p.tab)}</b>: ${p.blocks.map(b=>`<span style="white-space:nowrap">${esc(b.cols)} ${b.label?'<b style="color:'+(b.team?'#10B981':'#FBBF24')+'">'+esc(b.label)+'</b>':'(no label)'} (${b.riders}${b.withId<b.riders?', '+(b.riders-b.withId)+' matched by name':''})</span>`).join(' · ')||'no blocks of names with Zwift IDs beside them were found'}.</div>
      <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">${n.same} already agree${n.unplaced?`, <b style="color:var(--accent)">${n.unplaced} can be placed</b>`:''}${n.new?`, <b style="color:var(--accent)">${n.new} are not signed up here yet</b>`:''}${n.elsewhere?`, <b style="color:#FBBF24">${n.elsewhere} are on a different team here</b>`:''}${n['also-listed']?`, ${n['also-listed']} also listed in another block (two-team limit or team full)`:''}${n['no-team']?`, ${n['no-team']} are in a block with no matching team here`:''}.</div>
      <div style="max-height:240px;overflow:auto;margin-bottom:8px"><table style="width:100%;font-size:12px;border-collapse:collapse">${p.plan.filter(x=>x.status!=='same').map(x=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:4px 6px">${rnName(x.name)}</td><td style="padding:4px 6px;color:#9ca3af">${esc(x.label)} <span style="color:#9aa3b2">${esc(x.block)}</span></td><td style="padding:4px 6px;color:${st[x.status][0]}">${st[x.status][1]}${x.appTeams.length?': '+esc(x.appTeams.join(', ')):''}</td></tr>`).join('')||'<tr><td style="padding:6px;color:#10B981">The app and the sheet agree.</td></tr>'}</table></div>
      ${place?`<button onclick="tttBoardRun(true,false)" style="${btn};background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)">Place ${place} rider${place===1?'':'s'} as the sheet has them</button> `:''}${n.elsewhere?`<button onclick="if(confirm('Move ${n.elsewhere} rider${n.elsewhere===1?'':'s'} to the team the sheet names? Their team here is replaced.'))tttBoardRun(true,true)" style="${btn};color:#FBBF24;border-color:rgba(251,191,36,0.4)">Also move ${n.elsewhere} to the sheet's team</button> `:''}`;
  }
  return `<div class="card" style="padding:14px 16px;margin-bottom:14px;border-color:rgba(167,139,250,0.4)"><div style="font-size:14px;font-weight:800;margin-bottom:6px">📋 Published teams on the TEAM LIST tab</div>${body}<button onclick="tttBoardImp=null;renderTtt()" style="${btn}">Close</button></div>`;
}
function tttImportCard(){
  const c=tttImport; if(!c) return '';
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  let body;
  if(c.loading) body='<div style="font-size:13px;color:#9ca3af">Reading the sheet…</div>';
  else if(c.error) body=`<div style="font-size:13px;color:#FBBF24">${esc(c.error)}</div>`;
  else if(c.done!==undefined) body=`<div style="font-size:13px;color:#10B981">✅ ${c.done} rider${c.done===1?'':'s'} imported. They are in the unplaced pool below: press <b>Auto-allocate</b> or drag them into teams.</div>`;
  else{
    const p=c.preview, n=p.counts;
    body=`<div style="font-size:12px;color:#9ca3af;margin-bottom:8px">${n.total} rider${n.total===1?'':'s'} on the sheet: <b style="color:#e5e7eb">${n.new} new</b>${n.exists?`, ${n.exists} already signed up here (left as they are)`:''}${n.unmatched?`, ${n.unmatched} not found in the club roster (imported without a Zwift ID)`:''}${n.unavailable?`, ${n.unavailable} not available this week`:''}.</div>
      <div style="max-height:260px;overflow:auto;margin-bottom:8px"><table style="width:100%;font-size:12px;border-collapse:collapse"><thead><tr style="color:#8b95a5;font-size:10px;text-transform:uppercase;text-align:left"><th style="padding:3px 6px">Rider</th><th style="padding:3px 6px">Cat</th><th style="padding:3px 6px">Status</th><th style="padding:3px 6px">This week</th><th style="padding:3px 6px">Style</th></tr></thead><tbody>${p.rows.map(r=>`<tr style="border-top:1px solid rgba(255,255,255,0.05);${r.status==='exists'?'opacity:.5':''}"><td style="padding:4px 6px;font-weight:600">${esc(r.name)}${r.zwid?'':' <span title="Not found in the club roster" style="color:#FBBF24">⚠️</span>'}</td><td style="padding:4px 6px">${esc(r.cat||'—')}</td><td style="padding:4px 6px">${r.status==='new'?'New':'Already in'}</td><td style="padding:4px 6px;color:${r.available?'#10B981':'#8b95a5'}">${r.available?'Available':'Not available'}</td><td style="padding:4px 6px;color:#9ca3af">${r.style==='race'?'Competitive':'Social'}${r.doubleUp?' · ×2':''}</td></tr>`).join('')}</tbody></table></div>
      ${n.new?`<button onclick="tttImportRun(true)" style="${btn};background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)">📥 Import ${n.new} new rider${n.new===1?'':'s'}</button> `:'<div style="font-size:12px;color:#10B981;margin-bottom:6px">Everyone on the sheet is already signed up here.</div>'}`;
  }
  return `<div class="card" style="padding:14px 16px;margin-bottom:14px;border-color:rgba(var(--accent-rgb),0.3)"><div style="font-size:14px;font-weight:800;margin-bottom:6px">📥 Sign-ups from the Google Form sheet</div>${body}<button onclick="tttImport=null;renderTtt()" style="${btn}">Close</button></div>`;
}
// Auto-allocation shows its plan first: who would go where. Nothing is placed until it is applied, and everything can be edited after.
async function tttPlanRun(){
  tttPlan={ loading:true }; renderTtt();
  let res,d; try{ res=await fetch('/api/ttt/auto-assign',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ preview:true })}); d=await res.json(); }catch(e){ tttPlan={ error:'Could not reach the server.' }; renderTtt(); return; }
  tttPlan=res.ok?d:{ error:d.error||('Request failed ('+res.status+')') }; renderTtt();
}
function tttPlanApply(){ tttPlan=null; tttWrite('/api/ttt/auto-assign'); }
function tttPlanCard(d){
  const c=tttPlan; if(!c) return '';
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  let body;
  if(c.loading) body='<div style="font-size:13px;color:#9ca3af">Working out the teams…</div>';
  else if(c.error) body=`<div style="font-size:13px;color:#FBBF24">${esc(c.error)}</div>`;
  else if(!c.plan.length) body=`<div style="font-size:13px;color:#9ca3af">Nobody to place: everyone who is available already has a team.${c.summary.unplaced.length?` Could not fit: ${esc(c.summary.unplaced.join(', '))}.`:''}</div>`;
  else{
    const tn=tttTeamName(d), by={};
    for(const x of c.plan) for(const id of x.teams) (by[id]=by[id]||[]).push(x.name);
    const sm=c.summary;
    body=`<div style="font-size:12px;color:#9ca3af;margin-bottom:8px">This would place <b style="color:#e5e7eb">${sm.placed}</b> rider${sm.placed===1?'':'s'}${sm.placed?` (${sm.preferred} in a team they asked for)`:''}, balancing the teams by vELO and keeping riders in the teams they chose where there is room. Nothing changes until you apply it, and you can move anyone afterwards.</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:8px;margin-bottom:8px">${d.week.teams.filter(t=>by[t.id]).map(t=>`<div style="border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:8px 10px"><div style="font-weight:700;font-size:13px">${esc(t.name)} <span style="color:#8b95a5;font-weight:400">+${by[t.id].length}</span></div><div style="font-size:12px;color:#9ca3af">${by[t.id].map(esc).join(', ')}</div></div>`).join('')}</div>
      ${sm.outside.length?`<div style="font-size:12px;color:#FBBF24;margin-bottom:6px">⚠️ Outside their choices (their teams were full): ${esc(sm.outside.join(', '))}</div>`:''}${sm.unplaced.length?`<div style="font-size:12px;color:#f87171;margin-bottom:6px">❌ Could not fit (all teams full): ${esc(sm.unplaced.join(', '))}</div>`:''}${sm.short.length?`<div style="font-size:12px;color:#FBBF24;margin-bottom:6px">Under 4 riders: ${esc(sm.short.join(', '))}</div>`:''}${sm.merged&&sm.merged.length?`<div style="font-size:12px;color:#9ca3af;margin-bottom:6px">↔️ Folded out of a team that would have been too small: ${esc(sm.merged.join(', '))}</div>`:''}${(c.captains||[]).length?`<div style="font-size:12px;color:#9ca3af;margin-bottom:6px">⭐ Captains (strongest volunteer): ${c.captains.map(x=>esc(tn[x.team]||x.team)+': '+esc(x.name)).join(', ')}</div>`:''}${sm.noCaptain&&sm.noCaptain.length?`<div style="font-size:12px;color:#FBBF24;margin-bottom:6px">⭐ No volunteer captain: ${esc(sm.noCaptain.join(', '))}</div>`:''}
      <button onclick="tttPlanApply()" style="${btn};background:rgba(16,185,129,0.14);color:#10B981;border-color:rgba(16,185,129,0.4)">✅ Apply this allocation</button> `;
  }
  return `<div class="card" style="padding:14px 16px;margin-bottom:14px;border-color:rgba(16,185,129,0.3)"><div style="font-size:14px;font-weight:800;margin-bottom:6px">✨ Proposed allocation</div>${body}<button onclick="tttPlan=null;renderTtt()" style="${btn}">${c.plan&&c.plan.length?'Cancel':'Close'}</button></div>`;
}
function tttStaffPanel(d){
  const w=d.week;
  const unplaced=d.signups.filter(s=>s.available&&!(d.assign[tttKey(s.name)]||[]).length).length;
  const placed=d.signups.filter(s=>(d.assign[tttKey(s.name)]||[]).length).length;
  const prim='padding:9px 16px;font-size:13px;font-weight:700;border-radius:8px;cursor:pointer';
  return `<div class="card" style="padding:16px;margin-bottom:20px">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px">
      <div><div style="font-size:15px;font-weight:800">Team builder</div><div style="font-size:12px;color:#9ca3af">${d.signups.length} signed up · ${placed} in a team · <span style="color:${unplaced?'#FBBF24':'#10B981'}">${unplaced} waiting</span></div></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button onclick="tttImportRun(false)" style="${prim};background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.18)">📥 Import from the sheet</button>
        <button onclick="tttBoardRun(false)" style="${prim};background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.18)" title="Compare the published teams on the TEAM LIST tab with the teams here">📋 Compare with TEAM LIST</button>
        <button onclick="tttPlanRun()" style="${prim};background:rgba(16,185,129,0.14);color:#10B981;border:1px solid rgba(16,185,129,0.4)" ${unplaced?'':'disabled'}>✨ Auto-allocate${unplaced?` (${unplaced})`:''}</button>
        <button onclick="tttWrite('/api/ttt/status',{published:${!w.published}})" style="${prim};background:${w.published?'rgba(255,255,255,0.05)':'rgba(var(--accent-rgb),0.12)'};color:${w.published?'#e5e7eb':'var(--accent)'};border:1px solid ${w.published?'rgba(255,255,255,0.18)':'rgba(var(--accent-rgb),0.4)'}">${w.published?'🙈 Unpublish line-ups':'📢 Publish line-ups'}</button>
      </div>
    </div>
    <label style="display:block;font-size:12px;color:#9ca3af;margin-bottom:10px"><input type="checkbox" ${w.autoAllocate!==false?'checked':''} onchange="tttWrite('/api/ttt/auto-settings',{allocate:this.checked})"> <b>Automatic:</b> suggest the teams (and volunteer captains) the moment sign-ups close, then tell the admin channel what is left. You check and publish.</label>
    ${tttImportCard()}${tttBoardCard()}${tttPlanCard(d)}${tttSummaryBox()}
    ${tttEditingTeams?tttTeamsEditor(w):''}
    ${d.signups.length?tttBoard(d):`<div style="font-size:13px;color:#9ca3af;padding:14px 0">No sign-ups yet. Riders sign up on this page, or press <b>Import from the sheet</b> to bring in the Google Form responses.</div>`}
    <details style="margin-top:14px"><summary style="cursor:pointer;font-size:12px;font-weight:700;color:#9ca3af">More tools</summary>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <button onclick="recognitionPost('/api/ttt')" class="tab" title="Preview and post the season thank-you">🎉 Season recognition</button>
        <button onclick="tttWrite('/api/ttt/status',{open:${!w.open}})" class="tab">${w.open?'🔒 Close sign-ups':'🔓 Reopen sign-ups'}</button>
        <button onclick="if(confirm('Remove every rider from every team? You can then auto-allocate again from scratch.'))tttWrite('/api/ttt/clear-assign')" class="tab">🧹 Clear all teams</button>
        <button onclick="tttEditingTeams=!tttEditingTeams;renderTtt()" class="tab">✏️ Edit teams</button>
        ${w.open?`<button onclick="tttRecruit()" class="tab">📣 Ask for riders</button>`:''}
        <button onclick="tttExport('lineups')" class="tab">⬇ Line-ups (CSV)</button>
        ${waBtn('ttt-teams',waTttText(d,false),'Share teams')}${w.open?waBtn('ttt-open',waTttText(d,true),'Share sign-up call'):''}
        <button onclick="tttNewWeek()" class="tab">➕ Start next week</button>
      </div></details>
  </div>`;
}
function tttSummaryBox(){
  const m=tttSummary; if(!m)return '';
  const line=(icon,label,list)=>list.length?`<div style="margin-top:4px">${icon} ${label}: ${esc(list.join(', '))}</div>`:'';
  return `<div style="background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);border-radius:10px;padding:10px 12px;margin-bottom:14px;font-size:12px;color:#d1d5db">
    <div style="display:flex;justify-content:space-between;gap:8px"><b style="color:#10B981">✨ Auto-assign: placed ${m.placed} rider${m.placed===1?'':'s'}${m.placed?` (${m.preferred} in a team they picked)`:''}</b><button onclick="tttSummary=null;renderTtt()" style="background:none;border:none;color:#8b95a5">×</button></div>
    ${line('⚠️','Outside their choices',m.outside)}${line('⭐','No captain volunteer',m.noCaptain||[])}${line('❌','Couldn\'t fit (all teams full)',m.unplaced)}${m.placed||m.unplaced.length?'':'<div style="margin-top:4px;color:#9ca3af">Nobody was waiting to be placed.</div>'}
  </div>`;
}
function tttTeamsEditor(w){
  return `<div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:10px;padding:12px;margin-bottom:14px">
    <label class="lbl">Teams — one per line: Name | Level | Zone | Max riders</label>
    <textarea id="ttt-teams" class="inp" rows="${Math.max(4,w.teams.length+1)}" style="font-family:monospace;font-size:12px">${esc(w.teams.map(t=>[t.name,t.level,t.zone,t.max].join(' | ')).join('\n'))}</textarea>
    <div style="display:flex;gap:8px;margin-top:8px"><button class="btn-cyan" style="width:auto;padding:8px 16px" onclick="tttSaveTeams()">Save teams</button><span style="font-size:11px;color:#8b95a5;align-self:center">Removing a team un-assigns its riders.</span></div>
  </div>`;
}
function tttSaveTeams(){
  const teams=document.getElementById('ttt-teams').value.split('\n').map(l=>l.trim()).filter(Boolean).map(l=>{const [name,level,zone,max]=l.split('|').map(x=>(x||'').trim());return{name,level,zone,max};});
  tttWrite('/api/ttt/teams',{teams}).then(ok=>{if(ok){tttEditingTeams=false;renderTtt();}});
}
async function tttRecruit(){
  if(!confirm('Post a message to the club channel asking for more riders?')) return;
  let res,d; try{ res=await fetch('/api/ttt/recruit',{method:'POST',headers:tttHeaders(),body:'{}'}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  alert(res.ok?'Posted to the club channel.':(d.error||('Request failed ('+res.status+')')));
}
async function tttExport(kind,season){
  let res,d; try{ res=await fetch('/api/ttt/export?kind='+kind+(season?'&season='+encodeURIComponent(season):''),{headers:tttHeaders()}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob(['\ufeff'+d.csv],{type:'text/csv;charset=utf-8'})); a.download=d.filename; document.body.appendChild(a); a.click(); a.remove();
}
function tttMoveWeek(date){ tttWrite('/api/ttt/move-week',{date}); }
function tttNewWeek(){
  const next=new Date(); next.setDate(next.getDate()+((4-next.getDay()+7)%7||7)); // the next Thursday: the TTT is every Thursday
  const date=prompt('Date of the next TTT (YYYY-MM-DD). The current week will be archived with its line-ups.',next.toISOString().slice(0,10));
  if(!date)return;
  const title=prompt('Title for the week',`Weekly TTT · ${new Date(date+'T00:00:00').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'})}`);
  if(title===null)return;
  tttWrite('/api/ttt/new-week',{date,title});
}
function renderTtt(){
  const el=document.getElementById('ttt-root'); const d=tttArchiveView||tttData;
  if(!d)return;
  const history=tttData&&tttData.archive.length?`<select class="inp" style="width:auto;padding:5px 8px;font-size:12px" onchange="tttShowArchive(this.value)"><option value="">Current week</option>${tttData.archive.map(id=>`<option value="${esc(id)}" ${tttArchiveView&&tttArchiveView.week.id===id?'selected':''}>${esc(id)}</option>`).join('')}</select>`:'';
  if(!d.week){
    el.innerHTML=`<div style="display:flex;justify-content:flex-end;margin-bottom:12px">${history}</div><div class="card" style="padding:30px;text-align:center;color:#8b95a5;font-size:14px">No TTT week is running yet.${tttStaff()?`<div style="margin-top:14px"><button class="btn-cyan" style="width:auto;padding:9px 20px" onclick="tttNewWeek()">➕ Start the first week</button></div>`:''}</div>`;
    return;
  }
  const w=d.week; const archived=!!tttArchiveView;
  const avail=d.signups.filter(s=>s.available).length;
  const badge=(on,txtOn,txtOff,col)=>`<span class="badge" style="background:${on?col+'22':'rgba(255,255,255,0.05)'};color:${on?col:'#8b95a5'};border:1px solid ${on?col+'44':'rgba(255,255,255,0.1)'}">${on?txtOn:txtOff}</span>`;
  // The TTT is every Thursday. If this week was set up on another day, staff get a one-tap fix (sign-ups and line-ups are kept).
  const wd=new Date(w.date+'T00:00:00Z').getUTCDay(), thu=(()=>{ const dt=new Date(w.date+'T00:00:00Z'); dt.setUTCDate(dt.getUTCDate()+(4-(wd||7))); return dt.toISOString().slice(0,10); })();
  const moveBar=(!archived&&(role==='admin'||role==='mod')&&wd!==4)?`<div role="status" style="margin-bottom:12px;padding:10px 14px;border-radius:10px;background:rgba(251,191,36,0.1);border:1px solid rgba(251,191,36,0.35);font-size:13px">📅 This week is set for <b>${esc(new Date(w.date+'T00:00:00Z').toLocaleDateString('en-GB',{timeZone:'UTC',weekday:'long',day:'numeric',month:'short'}))}</b>, but the TTT is every <b>Thursday</b>. <button type="button" onclick="tttMoveWeek('${thu}')" style="margin-left:8px;padding:5px 12px;border-radius:8px;border:1px solid rgba(251,191,36,0.6);background:rgba(251,191,36,0.15);color:#fbbf24;font-weight:700;cursor:pointer">Move to ${esc(new Date(thu+'T00:00:00Z').toLocaleDateString('en-GB',{timeZone:'UTC',weekday:'short',day:'numeric',month:'short'}))}</button></div>`:'';
  el.innerHTML=moveBar+`
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:16px">
      <div><div style="font-size:18px;font-weight:900">${esc(w.title)}</div>
        <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">${archived?badge(true,'Archived','', '#9ca3af'):badge(w.open,'Sign-ups open','Sign-ups closed','#10B981')+badge(w.published,'Line-ups published','Line-ups not published yet','var(--accent)')}<span style="font-size:12px;color:#8b95a5;align-self:center">${avail} available · ${d.signups.length} signed up</span></div>
        ${!archived&&w.open&&w.closesAt?`<div style="font-size:12px;color:#9ca3af;margin-top:6px">⏱️ Sign-ups close ${esc(new Date(w.closesAt).toLocaleString('en-GB',{timeZone:tzZone(),weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))} UK</div>`:''}</div>
      ${history}
    </div>
    ${!archived?tttHelpCard():''}
    ${!archived?tttMyStatus(d):''}
    ${tttResults(d)}
    ${!archived&&role==='member'?tttRepeatCard(d)+tttSignupForm(d):''}
    ${!archived&&tttStaff()?tttStaffPanel(d):''}
    ${!archived&&tttStaff()?changeLogCard('ttt'):''}
    ${(w.published||tttStaff())?`<label class="lbl">${w.published?'Team line-ups':'Line-ups (preview — only staff can see this until published)'}</label>${tttLineups(d)}${(w.published&&(d.waitlist||[]).length)?`<div class="card" style="padding:14px 16px;margin-top:12px"><label class="lbl">⏳ Waitlist — moves up automatically when someone withdraws</label><div style="display:flex;flex-wrap:wrap;gap:6px">${d.waitlist.map((n,i)=>`<span style="font-size:12px;background:rgba(251,191,36,0.08);color:#FBBF24;border:1px solid rgba(251,191,36,0.25);padding:2px 10px;border-radius:99px">#${i+1} ${esc(n)}</span>`).join('')}</div></div>`:''}`:`<div class="card" style="padding:20px;text-align:center;color:#8b95a5;font-size:13px">Team line-ups will appear here once the TTT admins publish them.</div>`}
    ${!archived&&!w.published&&d.signups.length?`<div style="margin-top:20px"><label class="lbl">Signed up so far</label><div style="display:flex;flex-wrap:wrap;gap:6px">${d.signups.filter(s=>s.available).map(s=>`<span style="font-size:12px;background:rgba(255,255,255,0.05);color:#9ca3af;border:1px solid rgba(255,255,255,0.08);padding:2px 10px;border-radius:99px">${esc(s.name)}</span>`).join('')}</div></div>`:''}
  `;
}

// ── Zwift Club Ladder (5v5 head-to-head, 1.20 w/kg zMAP spread since 23 Dec 2026) ───────────────────────────
let ladderTeam='', ladder=null, ladderErr='', ladderForm=null, ladderBuild=null, ladderResult=null, ladderOpen=new Set();
async function loadLadder(){
  try{
    const r=await fetch('/api/ladder'+(ladderTeam?'?team='+encodeURIComponent(ladderTeam):''),{headers:tttHeaders()});
    if(r.status===401){ ladder=null; ladderErr='signin'; }
    else if(r.status===404&&ladderTeam){ ladderTeam=''; return loadLadder(); }   // the team was removed
    else if(!r.ok){ ladder=null; ladderErr='Could not load the ladder.'; }
    else { ladder=await r.json(); ladderTeam=ladder.team.id; ladderErr=''; }
  }catch(e){ ladder=null; ladderErr='Could not reach the server.'; }
  renderLadder();
}
async function ladderPost(path,body){
  let res,d; try{ res=await fetch('/api/ladder/'+path,{method:'POST',headers:tttHeaders(),body:JSON.stringify({ team:ladderTeam, ...(body||{}) })}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return false; }
  if(!res.ok){
    if(res.status===409&&/one race a team a day/.test(d.error||'')&&!(body&&body.force)&&confirm(d.error+'\n\nSave it anyway?')) return ladderPost(path,{ ...(body||{}), force:true });
    alert(d.error||('Request failed ('+res.status+')')); return false;
  }
  if(d.matches){ ladder=d; ladderTeam=d.team.id; }
  renderLadder(); return d;
}

// ── Teams inside the Ladder and the DIRT Series (several teams each; staff manage them all) ──────────────
function teamBar(kind){
  const v=kind==='ladder'?ladder:drs; if(!v||!v.teams) return '';
  const staff=v.staff, cur=v.team.id, max=v.limits.teams;
  if(v.teams.length<2&&!staff) return '';
  const small=t=>kind==='ladder'?`${t.riders} rider${t.riders===1?'':'s'}${t.played?` · ${t.won}-${t.lost}`:''}`:`${t.riders} rider${t.riders===1?'':'s'}${t.division?' · '+t.division:''}${t.played?` · ${t.teamPoints} pts`:''}`;
  const chip=t=>`<button onclick="teamPick('${kind}','${esc(t.id)}')" style="padding:6px 12px;font-size:12px;border-radius:99px;cursor:pointer;text-align:left;border:1px solid ${t.id===cur?'rgba(var(--accent-rgb),0.6)':'rgba(255,255,255,0.14)'};background:${t.id===cur?'rgba(var(--accent-rgb),0.14)':'rgba(255,255,255,0.04)'};color:${t.id===cur?'var(--accent)':'#e5e7eb'}"><b>${esc(t.name)}</b> <span style="color:#8b95a5;font-size:11px">${esc(small(t))}</span></button>`;
  const ctl='padding:5px 10px;font-size:12px;border-radius:6px;cursor:pointer;background:rgba(255,255,255,0.05);color:#9ca3af;border:1px solid rgba(255,255,255,0.14)';
  return `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:14px">${v.teams.map(chip).join('')}
    ${staff?`${v.teams.length<max?`<button onclick="teamAdd('${kind}')" style="${ctl}">＋ Add a team</button>`:''}<button onclick="teamRename('${kind}')" style="${ctl}" title="Rename this team">✏️ Rename</button>${v.teams.length>1?`<button onclick="teamRemove('${kind}')" style="${ctl}" title="Remove this team">🗑 Remove</button>`:''}`:''}</div>`;
}
function teamPick(kind,id){ if(kind==='ladder'){ ladderTeam=id; ladderOpen.clear(); loadLadder(); } else { drsTeam=id; drsOpen.clear(); loadDrs(); } }
async function teamAdd(kind){
  const name=prompt(kind==='ladder'?'Name of the new ladder team:':'Name of the new DIRT team:'); if(!name||!name.trim()) return;
  if(kind==='ladder') await ladderPost('team',{ id:undefined, name:name.trim() }); else await drsPost('team',{ id:undefined, name:name.trim() });
}
async function teamRename(kind){
  const v=kind==='ladder'?ladder:drs, name=prompt('New name for '+v.team.name+':',v.team.name); if(!name||!name.trim()||name.trim()===v.team.name) return;
  if(kind==='ladder') await ladderPost('team',{ id:v.team.id, name:name.trim() }); else await drsPost('team',{ id:v.team.id, name:name.trim() });
}
async function teamRemove(kind){
  const v=kind==='ladder'?ladder:drs;
  if(kind==='ladder'){ if(confirm('Remove '+v.team.name+' with its roster, matches and results? This cannot be undone.')) await ladderPost('team-remove',{ id:v.team.id, force:true }); }
  else { const t=prompt('Remove '+v.team.name+' with its season, squad and calendar? The season is archived first.\n\nType REMOVE to confirm.'); if(t==='REMOVE') await drsPost('team-remove',{ id:v.team.id, confirm:'REMOVE' }); }
}
const ladderStaff=()=>!!(ladder&&ladder.staff);
const ladderRank=c=>ladder.ranks.indexOf(c);
function ladderCatBadge(c){ const col=ZRA_COLOR[c]||'#8b95a5'; return c?`<span style="font-size:10px;font-weight:700;padding:1px 7px;border-radius:99px;color:${col};background:${col}1f;border:1px solid ${col}55">${esc(c)}</span>`:`<span style="font-size:10px;color:#8b95a5">no category</span>`; }
const ladderWhen=ms=>new Date(ms).toLocaleString(undefined,{timeZone:tzZone(),weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit',timeZoneName:'short'})+tzUtcSuffix(ms);
const ladderEta=ms=>{ const left=ms-Date.now(); if(left<0) return 'started'; const h=left/3600000; return h<20?'in '+Math.max(1,Math.round(h))+' hour'+(Math.round(h)===1?'':'s'):'in '+Math.ceil(h/24)+' day'+(Math.ceil(h/24)===1?'':'s'); };
function ladderLegal(ids){
  const vals=ids.map(z=>ladder.roster.find(r=>r.zwid===z)).filter(Boolean).map(r=>r.zmap||0);
  if(!vals.length||vals.some(v=>!v)) return { ok:false, window:'', spread:null };
  const lo=Math.min(...vals), hi=Math.max(...vals);
  return { ok:hi-lo<=ladder.limits.spread+1e-9, window:'zMAP '+lo.toFixed(2)+' to '+hi.toFixed(2)+' w/kg', spread:Math.round((hi-lo)*100)/100 };
}
const ladderZmapBadge=r=>r&&r.zmap?`<span title="zMAP${r.source?' ('+esc(r.source)+')':''}" style="font-size:10px;font-weight:700;padding:1px 7px;border-radius:99px;color:#22d3ee;background:rgba(34,211,238,0.12);border:1px solid rgba(34,211,238,0.45)">zMAP ${Number(r.zmap).toFixed(2)}</span>`:'<span style="font-size:10px;color:#FBBF24">no zMAP</span>';
function ladderMatchCard(m,open){
  const staff=ladderStaff(), L=ladder.limits, chk=m.lineupCheck;
  const status={challenge:['Challenge open','#FBBF24'],scheduled:['Scheduled','#10B981'],played:[m.result&&m.result.won?'Won':'Lost',m.result&&m.result.won?'#10B981':'#f87171'],cancelled:['Cancelled','#8b95a5']}[m.status]||['','#8b95a5'];
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  const prim=btn+';background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)';
  const link=m.eventLink&&m.eventLink!=='hidden'&&/^https:\/\//i.test(m.eventLink)?`<a href="${esc(m.eventLink)}" target="_blank" rel="noopener" style="color:var(--accent);font-size:13px">Open the private Zwift event →</a>`:m.eventLink==='hidden'?'<span style="font-size:12px;color:#8b95a5">The private event link is shown to riders on the ladder roster.</span>':'<span style="font-size:12px;color:#8b95a5">Private event link: still to come</span>';
  const route=m.route&&(m.route.name||m.route.km||m.route.minutes)?[m.route.name,m.route.km?m.route.km+' km':'',m.route.minutes?'about '+m.route.minutes+' min':''].filter(Boolean).join(' · '):'';
  const mine=m.onRoster?['yes','maybe','no'].map(v=>`<button onclick="ladderPost('availability',{match:'${esc(m.id)}',status:'${m.myAvailability===v?'':v}'})" style="padding:7px 16px;font-size:13px;font-weight:700;border-radius:8px;cursor:pointer;border:1px solid ${m.myAvailability===v?'rgba(var(--accent-rgb),0.7)':'rgba(255,255,255,0.18)'};background:${m.myAvailability===v?'rgba(var(--accent-rgb),0.18)':'transparent'};color:${m.myAvailability===v?'var(--accent)':'#d1d5db'}">${{yes:'✅ I can ride',maybe:'🤔 Maybe',no:'❌ I can\'t'}[v]}</button>`).join(''):'';
  const lineup=m.lineupInfo.length?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0">${m.lineupInfo.map(r=>`<div style="display:flex;gap:6px;align-items:center;padding:5px 10px;border:1px solid rgba(255,255,255,0.12);border-radius:8px;font-size:13px;font-weight:600">${ladderZmapBadge(r)} ${rn(r.name,r.zwid)}${r.why?` <span title="${esc(r.why)}" style="font-size:11px;color:#8b95a5;cursor:help">ⓘ</span>`:''}${m.result&&m.result.positions?` <span style="color:var(--accent)">${ordinal(m.result.positions[r.zwid])}</span>`:''}</div>`).join('')}</div>
    <div style="font-size:12px;color:${chk.ok&&chk.complete?'#10B981':'#FBBF24'}">${chk.ok&&chk.complete?`✅ Legal line-up: ${esc(chk.window.from)}${chk.window.from!==chk.window.to?' to '+esc(chk.window.to):''} (${chk.window.ranks} rank${chk.window.ranks===1?'':'s'}, three allowed)`:chk.ok?`${m.lineupInfo.length} of ${L.lineup} riders picked`:esc(chk.issues.join(' '))}</div>`:'<div style="font-size:13px;color:#9ca3af;margin:6px 0">The line-up has not been picked yet.</div>';
  const result=m.result?`<div style="margin-top:8px;padding:8px 12px;border-radius:8px;background:${m.result.won?'rgba(16,185,129,0.1)':'rgba(248,113,113,0.1)'};font-size:14px;font-weight:800">${m.result.won?'🏆 Won':'Lost'} ${m.result.ourPoints}–${m.result.theirPoints}</div>`:'';
  return `<details class="card" ${open?'open':''} ontoggle="ladderToggle('${esc(m.id)}',this.open)" style="padding:0;margin-bottom:10px">
    <summary style="cursor:pointer;padding:12px 14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;list-style:none">
      <span style="font-size:15px;font-weight:800;flex:1;min-width:160px">${esc(m.teamName||'CRYO-GEN')} v ${esc(m.opponent)}</span>
      ${m.at?`<span style="font-size:12px;color:#9ca3af">${esc(new Date(m.at).toLocaleDateString(undefined,{timeZone:tzZone(),weekday:'short',day:'numeric',month:'short'}))}${m.upcoming?' · '+esc(ladderEta(m.at)):''}</span>`:''}
      <span style="font-size:11px;font-weight:700;color:${status[1]}">${status[0]}</span><span style="color:#8b95a5;font-size:11px">▾</span></summary>
    <div style="padding:0 14px 14px">
      <div style="font-size:12px;color:#9ca3af">${m.challenger==='us'?'We challenged, so we choose the route.':'They challenged us: they choose the route.'}${m.at?` · <b style="color:#e5e7eb">${esc(ladderWhen(m.at))}</b>`:' · date and time still to agree on Discord with their captain'}</div>
      ${route?`<div style="font-size:13px;margin-top:4px">🗺️ ${esc(route)}${m.powerUps?' · ⚡ '+esc(m.powerUps):''}</div>`:''}
      ${staff&&(m.routeWarnings||[]).length?`<div style="font-size:12px;color:#FBBF24;margin-top:2px">⚠️ ${m.routeWarnings.map(esc).join(' ')}</div>`:''}${staff&&(m.sameDay||[]).length?`<div style="font-size:12px;color:#FBBF24;margin-top:2px">⚠️ Another match the same day (v ${m.sameDay.map(esc).join(', ')}): the ladder allows one race a team a day.</div>`:''}
      <div style="margin-top:4px">${link}</div>
      ${m.notes?`<div style="font-size:12px;color:#9ca3af;margin-top:4px">${esc(m.notes)}</div>`:''}
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:12px 0 2px">Our five</div>${lineup}${m.reserveInfo?`<div style="font-size:12px;color:#9ca3af;margin:2px 0">Reserve: <b style="color:#e5e7eb">${rn(m.reserveInfo.name,m.reserveInfo.zwid)}</b> ${ladderZmapBadge(m.reserveInfo)}</div>`:''}${(m.clashes||[]).length?`<div style="font-size:12px;color:#FBBF24;margin:4px 0">⚠️ At the same time as another team: ${m.clashes.map(c=>esc(c.name)+' ('+esc(c.team)+' v '+esc(c.opponent)+')').join(', ')}</div>`:''}${result}
      ${m.upcoming?`<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:12px 0 6px">Can you ride? <span style="font-weight:400;text-transform:none;color:#9ca3af">${m.counts.yes} yes · ${m.counts.maybe} maybe · ${m.counts.no} no</span></div>${mine?`<div style="display:flex;gap:6px;flex-wrap:wrap">${mine}</div>`:'<div style="font-size:12px;color:#8b95a5">Only riders on the ladder roster answer. Ask the captains to add you.</div>'}`:''}
      ${!staff&&ladder.captain&&m.upcoming?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:14px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.06)"><span style="font-size:11px;color:#9ca3af;align-self:center">👑 Captain tools</span>
        ${m.status!=='challenge'?`<button onclick="ladderAuto('${esc(m.id)}')" style="${prim};background:rgba(16,185,129,0.15);color:#34d399;border-color:rgba(16,185,129,0.45)">⚡ Pick it for me</button>`:''}<button onclick="ladderBuildOpen('${esc(m.id)}')" style="${prim}">🧩 Pick the line-up</button><button onclick="ladderPost('post',{match:'${esc(m.id)}',kind:'lineup'}).then(r=>r&&alert('Posted: line-up and private link.'))" style="${btn}">🏁 Post line-up and link</button>
        ${m.status==='scheduled'&&m.at&&m.at<Date.now()?`<button onclick="ladderImport('${esc(m.id)}')" style="${btn}">📥 Read result from Zwift</button>`:''}</div>
        ${ladderBuild&&ladderBuild.match===m.id?ladderBuilder(m):''}`:''}
      ${staff?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:14px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.06)">
        ${waBtn('ladder-'+m.id,waLadderText(m),'Share')}
        ${m.upcoming&&m.status!=='challenge'?`<button onclick="ladderAuto('${esc(m.id)}')" title="Picks the strongest legal five from the riders' answers, plus a reserve, and saves it" style="${prim};background:rgba(16,185,129,0.15);color:#34d399;border-color:rgba(16,185,129,0.45)">⚡ Pick it for me</button>`:''}${m.upcoming?`<button onclick="ladderBuildOpen('${esc(m.id)}')" style="${prim}">🧩 Pick the line-up</button><button onclick="ladderPost('post',{match:'${esc(m.id)}',kind:'callout'}).then(r=>r&&alert('Posted: call for riders.'))" style="${btn}">📣 Call for riders</button><button onclick="ladderPost('post',{match:'${esc(m.id)}',kind:'lineup'}).then(r=>r&&alert('Posted: line-up and private link.'))" style="${btn}">🏁 Post line-up and link</button>`:''}
        ${m.status==='scheduled'&&m.at&&m.at<Date.now()?`<button onclick="ladderImport('${esc(m.id)}')" title="Reads the finishing places from ZwiftRacing.app" style="${prim};background:rgba(16,185,129,0.15);color:#34d399;border-color:rgba(16,185,129,0.45)">📥 Read result from Zwift</button>`:''}
        ${m.lineup&&m.lineup.length===L.lineup&&m.status!=='cancelled'?`<button onclick="ladderResultOpen('${esc(m.id)}')" style="${btn}">🏆 ${m.result?'Edit':'Enter'} result</button>`:''}
        ${m.result?`<button onclick="ladderPost('post',{match:'${esc(m.id)}',kind:'result'}).then(r=>r&&alert('Result posted to Discord.'))" style="${btn}">📣 Post result</button>${waBtn('ladder-res-'+m.id,waLadderResultText(m),'Share result')}`:''}
        <button onclick="ladderFormOpen('${esc(m.id)}')" style="${btn}">✏️ Edit</button>
        ${m.status!=='cancelled'&&m.status!=='played'?`<button onclick="if(confirm('Cancel this challenge?'))ladderPost('status',{id:'${esc(m.id)}',status:'cancelled'})" style="${btn}">Cancel</button>`:''}
        <button onclick="if(confirm('Delete this match and its answers for good?'))ladderPost('match-remove',{id:'${esc(m.id)}'})" style="${btn}">Delete</button></div>
      ${ladderBuild&&ladderBuild.match===m.id?ladderBuilder(m):''}${ladderResult&&ladderResult.match===m.id?ladderResultForm(m):''}`:''}
    </div></details>`;
}
function ladderToggle(id,open){ if(open) ladderOpen.add(id); else ladderOpen.delete(id); }
// The line-up builder: tick five riders; riders who would break the three-rank rule are greyed out as you go.
function ladderBuildOpen(id){
  const m=ladder.matches.find(x=>x.id===id);
  ladderBuild={ match:id, picked:new Set((m.lineup||[])), msg:'' }; ladderResult=null; ladderOpen.add(id); renderLadder();
}
function ladderBuilder(m){
  const b=ladderBuild, L=ladder.limits, picked=[...b.picked], legal=ladderLegal(picked);
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  const rows=ladder.roster.map(r=>{
    const on=b.picked.has(r.zwid), ans=(m.availability||{})[r.zwid]||'';
    const test=ladderLegal(on?picked:[...picked,r.zwid]);
    const blocked=!on&&(!r.zmap||!test.ok||picked.length>=L.lineup);
    const why=!r.zmap?'no zMAP yet':!on&&!test.ok?'outside the 1.20 spread':!on&&picked.length>=L.lineup?'five already picked':'';
    return `<label style="display:flex;gap:8px;align-items:center;padding:5px 8px;border-radius:8px;${blocked?'opacity:.4':''};${on?'background:rgba(var(--accent-rgb),0.08)':''}"><input type="checkbox" ${on?'checked':''} ${blocked?'disabled':''} onchange="ladderBuildTick('${esc(r.zwid)}',this.checked)"/>
      ${ladderZmapBadge(r)}<span style="flex:1;font-size:13px;font-weight:600">${capMark(r.zwid,(ladder.meta||{}).captains)}${rn(r.name,r.zwid,'',true)}</span><span title="Their answer" style="font-size:12px">${{yes:'✅',maybe:'🤔',no:'❌','':'·'}[ans]}</span>${why?`<span style="font-size:10px;color:#8b95a5">${why}</span>`:''}</label>`;
  }).join('');
  return `<div style="margin-top:12px;padding:12px;border:1px solid rgba(var(--accent-rgb),0.3);border-radius:10px">
    <div style="font-size:13px;font-weight:800;margin-bottom:4px">Pick the line-up <span style="font-weight:400;color:#9ca3af">${picked.length} of ${L.lineup}${legal.window?' · '+esc(legal.window):''}</span></div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Five riders inside a 1.20 w/kg zMAP spread. As you pick, riders who would break that rule are greyed out. ✅ yes · 🤔 maybe · ❌ no is what each rider said.</div>
    <div style="max-height:340px;overflow:auto;margin-bottom:8px">${rows||'<div style="font-size:12px;color:#8b95a5">Add riders to the roster first.</div>'}</div>
    ${b.msg?`<div style="font-size:12px;color:#FBBF24;margin-bottom:6px">${esc(b.msg)}</div>`:''}
    <div style="display:flex;gap:6px;flex-wrap:wrap"><button onclick="ladderSuggest('${esc(m.id)}')" style="${btn}">✨ Suggest the strongest legal five</button><button onclick="ladderBuildSave('${esc(m.id)}')" style="${btn};background:rgba(16,185,129,0.14);color:#10B981;border-color:rgba(16,185,129,0.4)" ${picked.length&&legal.ok?'':'disabled'}>Save line-up</button><button onclick="ladderBuild=null;renderLadder()" style="${btn}">Close</button></div></div>`;
}
function ladderBuildTick(z,on){ if(on) ladderBuild.picked.add(z); else ladderBuild.picked.delete(z); ladderBuild.msg=''; renderLadder(); }
async function ladderSuggest(id){
  let res,d; try{ res=await fetch('/api/ladder/suggest?match='+encodeURIComponent(id),{headers:tttHeaders()}); d=await res.json(); }catch(e){ alert('Could not reach the server.'); return; }
  if(!res.ok){ ladderBuild.msg=d.error||'No suggestion.'; renderLadder(); return; }
  ladderBuild.picked=new Set(d.zwids); ladderBuild.msg='Suggested: the strongest legal five by zMAP, leaving out anyone who said no. Change anyone you like, then save.'; renderLadder();
}
async function ladderAuto(id){
  const d=await ladderPost('auto-lineup',{ match:id }); if(!d) return;
  const m=d.matches.find(x=>x.id===id); ladderOpen.add(id); renderLadder();
  if(m&&m.reserveInfo) { /* the card now shows the five and the reserve */ }
}
async function ladderImport(id){
  const m=ladder.matches.find(x=>x.id===id); let event;
  if(!/events\/view\/\d+/.test(m.eventLink||'')){ event=prompt('Zwift event id (the number at the end of the event link):'); if(!event) return; }
  const d=await ladderPost('result-import',{ match:id, event }); if(!d||!d.preview) return;
  const p=d.preview, lines=Object.entries(p.positions).sort((a,b)=>a[1]-b[1]).map(([z,pos])=>ordinal(pos)+' '+p.names[z]).join(', ');
  if(confirm('Result from Zwift: '+(p.won?'we win':'they win')+' '+p.ourPoints+'–'+p.theirPoints+'.\n'+lines+(p.lineupChanged?'\n(The five who raced differ from the line-up; it will be updated.)':'')+'\n\nSave it?')) await ladderPost('result-import',{ match:id, event, apply:true });
}
// Results from a pasted table (ZRL team results, DIRT stage points): shows what was understood first, and saves only when asked.
let tableCfg=null;
function tableImportOpen(cfg){
  tableCfg=cfg;
  let m=document.getElementById('tableModal');
  if(!m){ m=document.createElement('div'); m.id='tableModal'; m.className='modal-bg'; m.onclick=e=>{ if(e.target===m) tableImportClose(); }; document.body.appendChild(m); }
  m.style.display='flex'; tableImportRender('');
}
function tableImportClose(){ const m=document.getElementById('tableModal'); if(m) m.style.display='none'; tableCfg=null; }
function tableImportRender(body){
  const m=document.getElementById('tableModal'); if(!m||!tableCfg) return;
  const btn='padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  m.innerHTML=`<div class="card" style="max-width:640px;width:94%;max-height:90vh;overflow:auto;padding:18px 20px"><div style="font-size:16px;font-weight:800;margin-bottom:6px">${esc(tableCfg.title)}</div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">${esc(tableCfg.hint)}${tableCfg.loose?'':' The first row should name the columns.'} Nothing is saved until you press Save.</div>
    <textarea id="table-text" class="inp" style="width:100%;min-height:150px;font-family:monospace;font-size:12px" placeholder="Paste the table here">${esc((document.getElementById('table-text')||{}).value||'')}</textarea>
    <div style="margin:8px 0;display:flex;gap:8px"><button onclick="tableImportRun(false)" style="${btn}">Preview</button><button onclick="tableImportClose()" style="${btn}">Close</button></div>${body}</div>`;
}
async function tableImportRun(apply){
  const csv=(document.getElementById('table-text')||{}).value||''; if(!csv.trim()){ alert('Paste the table first.'); return; }
  let res,d; try{ res=await fetch(tableCfg.path,{method:'POST',headers:tttHeaders(),body:JSON.stringify({ ...tableCfg.extra, csv, apply })}); d=await res.json(); }catch(e){ alert('Could not reach the server.'); return; }
  if(!res.ok){ tableImportRender(`<div style="font-size:12px;color:#f87171">${esc(d.error||'Could not read that.')}</div>`); return; }
  if(apply){ const cb=tableCfg.done; tableImportClose(); if(cb) cb(); alert('Saved.'); return; }
  const p=d.preview, rows=(p.rows||p.riders||(p.top||[]).map(r=>({ name:r.rank+'. '+r.team })));
  tableImportRender(`<div style="font-size:12px;margin-top:6px"><b>${rows.length}</b> row${rows.length===1?'':'s'} understood:</div>
    <table style="width:100%;font-size:12px;border-collapse:collapse;margin-top:4px">${rows.map(r=>`<tr style="border-top:1px solid rgba(255,255,255,0.06)"><td style="padding:3px 6px">${esc(r.name)}</td><td style="padding:3px 6px;color:#9ca3af">${r.pos?'P'+esc(r.pos):''}</td><td style="padding:3px 6px;color:#9ca3af">${(r.points??r.pts)!=null&&(r.points??r.pts)!==''?esc(r.points??r.pts)+' pts':''}</td></tr>`).join('')}</table>
    ${p.teams!=null?`<div style="font-size:12px;margin-top:6px">${p.teams} teams in the table. ${p.ours?'Your team is rung <b>'+esc(p.ours.rank)+'</b>.':'<span style="color:#FBBF24">Your team was not found by name, so the rung stays as it is.</span>'}</div>`:''}${p.teamPoints!=null?`<div style="font-size:12px;margin-top:6px">Team points would be <b>${esc(p.teamPoints)}</b>${(p.scorers||[]).length?' from '+p.scorers.map(esc).join(', '):''}.</div>`:''}
    ${(p.skipped||[]).length?`<div style="font-size:12px;color:#9ca3af;margin-top:6px">Not ours, left out: ${p.skipped.map(esc).join(', ')}</div>`:''}${(p.missing||[]).length?`<div style="font-size:12px;color:#FBBF24;margin-top:6px">Not in the table: ${p.missing.map(esc).join(', ')}</div>`:''}
    <button class="btn-cyan" style="width:auto;padding:6px 16px;font-size:12px;margin-top:10px" onclick="tableImportRun(true)">Save these</button>`);
}
// The end-of-season thank-you for a series: shows what would be posted, and posts it when staff confirm.
async function recognitionPost(base,team){
  let d;
  try{ const r=await fetch(base+'/recognition'+(team?'?team='+encodeURIComponent(team):''),{headers:tttHeaders()}); d=await r.json(); if(!r.ok) throw new Error(d.error||'Could not build it.'); }catch(e){ alert(e.message); return; }
  if(!confirm('This would be posted to the club channel:\n\n'+d.messages.join('\n\n').replace(/\*\*/g,'')+'\n\nPost it?')) return;
  try{ const r=await fetch(base+'/post-recognition',{method:'POST',headers:tttHeaders(),body:JSON.stringify(team?{ team }:{})}); const x=await r.json(); if(!r.ok) throw new Error(x.error||'Could not post.'); alert('Posted.'); }catch(e){ alert(e.message); }
}
let ladderPlanData=null;
async function ladderPlan(){
  try{ const r=await fetch('/api/ladder/planner?team='+encodeURIComponent(ladderTeam||''),{headers:tttHeaders()}); const d=await r.json(); if(!r.ok) throw new Error(d.error||'Could not plan.'); ladderPlanData=d; }catch(e){ alert(e.message); return; }
  renderLadder();
}
function ladderPlanCard(){
  const p=ladderPlanData; if(!p) return '';
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  return `<div class="card" style="padding:14px 16px;margin-bottom:14px;border-color:rgba(var(--accent-rgb),0.3)"><div style="font-size:14px;font-weight:800;margin-bottom:6px">🎯 Fielding a five — ${esc(p.team)}</div>
    <div style="font-size:13px;margin-bottom:4px">${p.range?`You may challenge rungs <b>${p.range.from}${p.range.to>p.range.from?' to '+p.range.to:''}</b> (up to seven above you; zombie teams do not count towards the seven).`:'Set the rung to see the range.'}</div>
    <div style="font-size:13px;margin-bottom:4px;color:${p.canField?'#10B981':'#f87171'}">${p.canField?'✅ A legal five exists ('+esc(p.window)+').':'❌ No legal five yet.'}${p.activity&&p.activity.days!=null&&p.activity.state!=='active'?` Last raced ${p.activity.days} days ago.`:''}${p.bestDay?` Riders say yes most on <b>${esc(p.bestDay.weekday)}s</b> (${p.bestDay.yesRate}%).`:''}</div>
    ${(p.issues||[]).map(i=>`<div style="font-size:12px;color:#FBBF24">⚠️ ${esc(i)}</div>`).join('')}
    ${(p.targets||[]).length?`<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:10px 0 4px">Opponents in range <span style="font-weight:400;text-transform:none">(from the table pasted ${esc(new Date(p.standings.at).toLocaleDateString(undefined,{day:'numeric',month:'short'}))})</span></div>${p.targets.slice(0,5).map(t=>`<div style="font-size:13px;padding:2px 0"><b>${t.rank}</b> ${esc(t.team)} <span style="color:#8b95a5;font-size:12px">${esc(t.note)}</span></div>`).join('')}`:''}
    <div style="margin-top:8px"><button onclick="tableImportOpen({ title:'The ladder table', hint:'Paste the Club Ladder standings for your region (rank and team, and when each team last raced if you have it). Your own team is found by name and sets your rung.', path:'/api/ladder/standings', extra:{ team:ladderTeam }, done:()=>{ ladderPlan(); } })" style="${btn}">📋 Paste the ladder table</button></div>
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:10px 0 4px">Dates to propose (UK time)</div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:4px">${p.proposalsSaved?'Saved by the captain — edit and save to change them.':'Suggested from free days at your usual race time — edit any of them and save, and they stay set for this team.'}</div>
    ${[0,1,2].map(i=>{const s=p.slots[i]||{};return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:13px;padding:3px 0">${ukDateField('lp-date-'+i, s.date||'', 'padding:5px 8px;font-size:12px;width:110px', 'ladderPlanDraft()')}<input id="lp-time-${i}" class="inp" style="padding:5px 8px;font-size:12px;width:80px" maxlength="5" placeholder="19:30" value="${esc(s.time||'')}" oninput="ladderPlanDraft()"/><span id="lp-label-${i}" style="flex:1;min-width:120px;color:#cbd5e1">${esc(s.label||'')}</span>${s.date?`<button onclick="ladderPlanUse('${esc(s.date)}','${esc(s.time)}')" style="${btn}">Use this date</button>`:''}</div>`}).join('')}
    <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap"><button onclick="ladderPlanSave()" style="${btn};background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)">Save these dates</button>${p.proposalsSaved?`<button onclick="ladderPlanClear()" style="${btn}">Back to suggested dates</button>`:''}</div>
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:10px 0 4px">Draft message for their captain (send it on the Ladder site / Discord)</div>
    <textarea id="lp-draft" readonly style="width:100%;min-height:80px;font-size:12px;background:#0f1623;color:#e5e7eb;border:1px solid rgba(255,255,255,0.12);border-radius:8px;padding:8px">${esc(p.draft)}</textarea>
    <div style="margin-top:8px;display:flex;gap:6px"><button onclick="navigator.clipboard&&navigator.clipboard.writeText(ladderPlanData.draft).then(()=>alert('Copied.'))" style="${btn}">Copy the message</button><button onclick="ladderPlanData=null;renderLadder()" style="${btn}">Close</button></div></div>`;
}
// Dates are shown and typed UK style (dd/mm/yyyy) whatever the device locale says: a native date input
// renders m/d/yyyy on a US-locale phone, which is how match dates get entered a month out. The text field
// is the source of truth; the calendar button opens a hidden native picker that writes back in UK order.
function isoToUk(iso){ const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(iso||''); return m?`${m[3]}/${m[2]}/${m[1]}`:''; }
function ukDateToIso(v){ v=String(v||'').trim(); if(!v) return ''; if(/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const m=/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v); if(!m) return null;
  const d=+m[1], mo=+m[2], y=+m[3], dt=new Date(Date.UTC(y,mo-1,d));
  if(dt.getUTCFullYear()!==y||dt.getUTCMonth()!==mo-1||dt.getUTCDate()!==d) return null;
  return `${y}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`; }
function ukDateField(id, iso, style, oninput){
  return `<span style="display:inline-flex;gap:4px;align-items:center"><input id="${id}" class="inp" style="${style}" inputmode="numeric" maxlength="10" placeholder="dd/mm/yyyy" value="${esc(isoToUk(iso))}" oninput="${oninput}"/><input id="${id}-pick" type="date" lang="en-GB" tabindex="-1" aria-hidden="true" style="position:absolute;opacity:0;pointer-events:none;width:1px;height:1px" value="${esc(iso||'')}" onchange="ukDatePicked('${id}')"/><button type="button" title="Pick from a calendar" onclick="ukDatePick('${id}')" style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.18);color:#e5e7eb;border-radius:8px;padding:5px 8px;cursor:pointer">📅</button></span>`;
}
function ukDatePick(id){ const el=document.getElementById(id+'-pick'); if(!el) return;
  const iso=ukDateToIso(document.getElementById(id).value); if(iso) el.value=iso;
  try{ el.showPicker(); }catch(e){ el.focus(); el.click(); } }
function ukDatePicked(id){ const pick=document.getElementById(id+'-pick'), el=document.getElementById(id);
  if(!pick||!el||!pick.value) return; el.value=isoToUk(pick.value); el.dispatchEvent(new Event('input',{bubbles:true})); }
function ladderPlanUse(date,time){ ladderFormOpen('new'); ladderForm.date=date; ladderForm.time=time; ladderPlanData=null; renderLadder(); }
function ladderPlanSlots(){ return [0,1,2].map(i=>{ const raw=(document.getElementById('lp-date-'+i)||{}).value||''; return { date:ukDateToIso(raw)??raw, time:(document.getElementById('lp-time-'+i)||{}).value.trim() }; }).filter(x=>x.date||x.time); }
function ladderPlanLabel(x){ if(!/^\d{4}-\d{2}-\d{2}$/.test(x.date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(x.time)) return ''; const d=new Date(x.date+'T12:00:00Z'); return d.toLocaleDateString('en-GB',{timeZone:'UTC',weekday:'short',day:'numeric',month:'short'})+', '+x.time+' UK'; }
function ladderPlanDraft(){ const p=ladderPlanData; if(!p) return; const slots=ladderPlanSlots(); [0,1,2].forEach(i=>{ const el=document.getElementById('lp-label-'+i); if(el) el.textContent=ladderPlanLabel(slots[i]||{}); });
  const labels=slots.map(ladderPlanLabel).filter(Boolean), team=(p.targets&&p.targets[0])?p.targets[0].team:'[your team]';
  p.draft='Hi, CRYO-GEN would like to challenge '+team+' to a Club Ladder match. Could you do '+labels.join(', or ')+'? As challengers we would like [route, 15 to 25 km] with [one or two power-ups]. Could you confirm which suits and send the private event link? Thanks!';
  const ta=document.getElementById('lp-draft'); if(ta) ta.value=p.draft; }
async function ladderPlanSave(){ const slots=ladderPlanSlots(); if(slots.some(x=>!ladderPlanLabel(x))){ alert('Each date needs a day as dd/mm/yyyy and a UK time like 19:30.'); return; }
  try{ const r=await fetch('/api/ladder/proposals',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ team:ladderTeam, slots })}); const d=await r.json(); if(!r.ok) throw new Error(d.error||'Could not save.'); }catch(e){ alert(e.message); return; }
  await ladderPlan(); alert('Dates saved — the draft below now uses them.'); }
async function ladderPlanClear(){ try{ const r=await fetch('/api/ladder/proposals',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ team:ladderTeam, slots:[] })}); const d=await r.json(); if(!r.ok) throw new Error(d.error||'Could not clear.'); }catch(e){ alert(e.message); return; } await ladderPlan(); }
let ladderArc=null;
async function ladderArchiveLoad(){ if(ladderArc) return; try{ const r=await fetch('/api/ladder/archive',{headers:tttHeaders()}); ladderArc=r.ok?(await r.json()).seasons:[]; }catch(e){ ladderArc=[]; } renderLadder(); }
function ladderArchiveCard(){
  return `<details class="card" ${ladderArc?'open':''} ontoggle="if(this.open)ladderArchiveLoad()" style="padding:12px 16px;margin-top:10px"><summary style="cursor:pointer;font-size:13px;font-weight:800">📚 Past seasons</summary>${ladderArc===null?'<div style="font-size:12px;color:#9ca3af;margin-top:8px">Loading…</div>':ladderArc.length?`<table style="width:100%;font-size:12px;border-collapse:collapse;margin-top:8px"><thead><tr style="color:#8b95a5;font-size:10px;text-transform:uppercase;text-align:left"><th style="padding:3px 6px">Season</th><th>Team</th><th>Played</th><th>Won–lost</th><th>Points</th></tr></thead><tbody>${ladderArc.map(a=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:4px 6px;font-weight:600">${esc(a.name)}</td><td>${esc(a.team)}</td><td>${a.played}</td><td>${a.won}–${a.lost}</td><td>${a.pointsFor}–${a.pointsAgainst}</td></tr>`).join('')}</tbody></table>`:'<div style="font-size:12px;color:#9ca3af;margin-top:8px">No season has been closed yet.</div>'}</details>`;
}
async function ladderCloseSeason(){
  const name=prompt('Name this season (for example Autumn 2026). Its record and roster are kept in the archive.'); if(!name) return;
  const clear=confirm('Clear this team\'s matches now so the next season starts clean?\n\nOK = archive and clear. Cancel = archive only (keep the matches on the page).');
  if(await ladderPost('season-close',{ name:name.trim(), clear })){ ladderArc=null; ladderArchiveLoad(); }
}
const capMark=(z,ids)=>(ids||[]).map(String).includes(String(z))?'<span title="Captain">👑</span> ':'';
function capNames(ids,list){ const n=(ids||[]).map(z=>((list||[]).find(r=>String(r.zwid)===String(z))||{}).name).filter(Boolean).map(x=>String(x).split(' ')[0]); return n.length?': '+esc(n.join(', ')):''; }
async function ladderSetCaptains(){
  captainPick({ title:'Captains of this team', riders:(ladder.roster||[]).map(r=>({zwid:r.zwid,name:r.name})), current:(ladder.meta&&ladder.meta.captains)||[], save:async z=>!!(await ladderPost('captains',{ zwids:z })) });
}
async function ladderAutoSet(on){ await ladderPost('meta',{ auto:on }); }
async function ladderBuildSave(id){ if(await ladderPost('lineup',{ match:id, zwids:[...ladderBuild.picked] })) ladderBuild=null, renderLadder(); }
function ladderResultOpen(id){ ladderResult={ match:id }; ladderBuild=null; ladderOpen.add(id); renderLadder(); }
function ladderResultForm(m){
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  return `<div style="margin-top:12px;padding:12px;border:1px solid rgba(var(--accent-rgb),0.3);border-radius:10px"><div style="font-size:13px;font-weight:800;margin-bottom:4px">Result</div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Where did each of our five finish in the race of ten? 1st scores 10 points down to 10th scoring 1; the team with the higher total wins.</div>
    ${m.lineupInfo.map(r=>`<div style="display:flex;gap:8px;align-items:center;padding:3px 0"><span style="flex:1;font-size:13px">${rn(r.name,r.zwid)}</span><input class="inp" data-pos="${esc(r.zwid)}" type="number" min="1" max="10" value="${esc((m.result&&m.result.positions&&m.result.positions[r.zwid])||'')}" placeholder="1-10" style="width:80px" oninput="ladderResultTotal()"/></div>`).join('')}
    <div id="ladder-total" style="font-size:13px;font-weight:700;margin:8px 0"></div>
    <div style="display:flex;gap:6px"><button onclick="ladderResultSave('${esc(m.id)}')" style="${btn};background:rgba(16,185,129,0.14);color:#10B981;border-color:rgba(16,185,129,0.4)">Save result</button><button onclick="ladderResult=null;renderLadder()" style="${btn}">Close</button></div></div>`;
}
function ladderResultTotal(){
  const el=document.getElementById('ladder-total'); if(!el) return;
  const ps=[...document.querySelectorAll('[data-pos]')].map(i=>parseInt(i.value,10));
  if(ps.some(p=>!(p>=1&&p<=10))){ el.textContent=''; return; }
  const ours=ps.reduce((n,p)=>n+11-p,0); el.textContent='Our '+ours+' – their '+(55-ours)+(ours>55-ours?' · we win':' · they win');
}
async function ladderResultSave(id){
  const positions={}; document.querySelectorAll('[data-pos]').forEach(i=>{ positions[i.dataset.pos]=parseInt(i.value,10); });
  if(await ladderPost('result',{ match:id, positions })){ ladderResult=null; renderLadder(); if(confirm('Result saved. Post it to Discord now?')) ladderPost('post',{ match:id, kind:'result' }).then(r=>r&&alert('Result posted to Discord.')); }
}
function ladderFormOpen(id){
  const m=id==='new'?null:ladder.matches.find(x=>x.id===id);
  const p=m&&m.at?new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).formatToParts(new Date(m.at)).reduce((o,x)=>(o[x.type]=x.value,o),{}):null;
  ladderForm={ id:m&&m.id, opponent:m?m.opponent:'', challenger:m?m.challenger:'us', routeName:m?m.route.name:'', routeKm:m&&m.route.km||'', routeMinutes:m&&m.route.minutes||45, powerUps:m?m.powerUps||'':'', date:p?`${p.year}-${p.month}-${p.day}`:'', time:p?`${p.hour}:${p.minute}`:'', eventLink:m&&m.eventLink!=='hidden'?m.eventLink:'', notes:m?m.notes:'' };
  renderLadder();
}
function ladderFormCard(){
  const f=ladderForm; if(!f) return '';
  const inp='class="inp" style="padding:6px 8px;font-size:12px;', btn='padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  return `<div class="card" style="padding:14px 16px;margin-bottom:14px;border-color:rgba(var(--accent-rgb),0.3)"><div style="font-size:14px;font-weight:800;margin-bottom:8px">${f.id?'Edit the match':'Record an accepted match'}</div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:6px">
      <input id="lf-opp" ${inp}width:200px" placeholder="Opposing team" maxlength="60" value="${esc(f.opponent)}"/>
      <select id="lf-ch" ${inp}width:auto"><option value="us" ${f.challenger==='us'?'selected':''}>We challenged (we pick the route)</option><option value="them" ${f.challenger==='them'?'selected':''}>They challenged us</option></select>
    </div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:6px">
      <input id="lf-route" ${inp}width:200px" placeholder="Route (15-25 km, about 45 min)" maxlength="80" value="${esc(f.routeName)}"/>
      <input id="lf-km" ${inp}width:80px" placeholder="km" inputmode="decimal" value="${esc(f.routeKm)}"/><input id="lf-min" ${inp}width:80px" placeholder="minutes" inputmode="numeric" value="${esc(f.routeMinutes)}"/>
      <input id="lf-pu" ${inp}width:200px" placeholder="1 or 2 power-ups (Feather…)" maxlength="80" value="${esc(f.powerUps||'')}"/>
    </div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:6px">
      ${ukDateField('lf-date', f.date, 'padding:5px 8px;font-size:12px;width:110px', 'ladderFormDateLabel()')}<span id="lf-label" style="font-size:11px;color:#cbd5e1"></span><input id="lf-time" ${inp}width:80px" placeholder="19:30" maxlength="5" value="${esc(f.time)}"/><span style="font-size:11px;color:#8b95a5">UK time</span>
      <input id="lf-link" ${inp}flex:1;min-width:220px" placeholder="Private Zwift event link (https://…)" value="${esc(f.eventLink)}"/>
    </div>
    <input id="lf-notes" ${inp}width:100%;margin-bottom:8px" placeholder="Notes (staff and riders can see)" maxlength="300" value="${esc(f.notes)}"/>
    <div style="font-size:11px;color:#8b95a5;margin-bottom:8px">Challenging and auctions happen on the Ladder site. Record the match here once a team accepts; the date, time and link can be added later, once the two captains have agreed them.</div>
    <div style="display:flex;gap:6px"><button onclick="ladderFormSave()" style="${btn};background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)">${f.id?'Save':'Record the match'}</button><button onclick="ladderForm=null;renderLadder()" style="${btn}">Cancel</button></div></div>`;
}
function ladderFormDateLabel(){ const el=document.getElementById('lf-label'); if(!el) return;
  const iso=ukDateToIso((document.getElementById('lf-date')||{}).value);
  el.textContent=iso?new Date(iso+'T12:00:00Z').toLocaleDateString('en-GB',{timeZone:'UTC',weekday:'short',day:'numeric',month:'short',year:'numeric'}):''; }
async function ladderFormSave(){
  const g=id=>document.getElementById(id).value.trim(), f=ladderForm;
  const lfIso=ukDateToIso(g('lf-date'));
  if(lfIso===null){ alert('The match date needs to be dd/mm/yyyy, like 05/01/2027.'); return; }
  const ok=await ladderPost('match',{ id:f.id, opponent:g('lf-opp'), challenger:g('lf-ch'), routeName:g('lf-route'), routeKm:g('lf-km'), routeMinutes:g('lf-min'), powerUps:g('lf-pu'), date:lfIso, time:g('lf-time'), eventLink:g('lf-link'), notes:g('lf-notes'), clearTime:!lfIso&&!g('lf-time') });
  if(ok){ ladderForm=null; renderLadder(); }
}
function ladderRosterCard(){
  const staff=ladderStaff(), L=ladder.limits, audit=ladder.spreadAudit||{};
  const btn='padding:3px 10px;font-size:11px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  const ids=new Set(ladder.roster.map(r=>r.zwid));
  const pool=(typeof riders!=='undefined'?riders:[]).filter(r=>!ids.has(String(r.id))&&r.name).slice(0,700);
  const breachIds=new Set((audit.breaches||[]).map(b=>b.zwid));
  const auditHtml=audit.spread!=null?`<div style="font-size:12px;margin-bottom:8px;color:${audit.ok?'#10B981':'#FBBF24'}">${audit.ok?'✅':'⚠️'} Team zMAP spread <b>${Number(audit.spread).toFixed(2)} w/kg</b> (${Number(audit.min).toFixed(2)} to ${Number(audit.max).toFixed(2)}; the ladder allows 1.20)${(audit.unknown||[]).length?' · no zMAP yet: '+audit.unknown.map(u=>esc(u.name)).join(', '):''}</div>${(audit.breaches||[]).map(b=>`<div style="font-size:12px;color:#FBBF24;margin-bottom:4px">⚠️ <b>${esc(b.name)}</b> (zMAP ${Number(b.zmap).toFixed(2)}) sits outside this team's 1.20 spread — ${esc(b.suggestion)}. Suggestion only: nobody is moved automatically.</div>`).join('')}`:'';
  return `<div class="card" style="padding:14px 16px;margin-top:16px"><div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;margin-bottom:8px"><div style="font-size:14px;font-weight:800">Ladder roster <span style="font-weight:400;color:${ladder.roster.length>=L.roster?'#FBBF24':'#9ca3af'}">${ladder.roster.length} of ${L.roster}</span></div><div style="font-size:11px;color:#8b95a5">The whole team, and any five picked from it, sit inside a 1.20 w/kg zMAP spread.</div></div>
    ${auditHtml}
    ${ladder.roster.length?`<div style="display:flex;gap:6px;flex-wrap:wrap">${ladder.roster.map(r=>`<span style="display:inline-flex;gap:6px;align-items:center;padding:3px 10px;border-radius:99px;background:rgba(255,255,255,0.06);font-size:13px;${breachIds.has(r.zwid)?'outline:1px solid rgba(251,191,36,0.6)':''}">${capMark(r.zwid,(ladder.meta||{}).captains)}${rn(r.name,r.zwid)} ${ladderZmapBadge(r)}${staff?`<button title="Take off the roster" onclick="if(confirm('Take ${esc(r.name).replace(/'/g,'')} off the ladder roster?'))ladderPost('roster',{zwid:'${esc(r.zwid)}',remove:true})" style="background:none;border:none;color:#8b95a5;cursor:pointer;padding:0">✕</button>`:''}</span>`).join('')}</div>`:'<div style="font-size:13px;color:#9ca3af">Nobody on the ladder roster yet.</div>'}
    ${staff?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px"><input id="lr-name" class="inp" list="lr-people" placeholder="Add a rider from the club roster" style="padding:6px 8px;font-size:12px;width:240px" oninput="ladderRosterPick(this)"/><datalist id="lr-people">${pool.map(r=>`<option value="${esc(r.name)}"></option>`).join('')}</datalist><input id="lr-id" class="inp" placeholder="Zwift ID" style="padding:6px 8px;font-size:12px;width:110px"/><input id="lr-zmap" class="inp" placeholder="zMAP w/kg (if known)" inputmode="decimal" style="padding:6px 8px;font-size:12px;width:150px"/><button onclick="ladderRosterAdd()" style="${btn}">Add</button></div>
    <div style="font-size:11px;color:#8b95a5;margin-top:6px">Rosters sync with the club's master Google Sheet — not with the Ladder site. zMAP comes from Zwift Link or 5-minute power where the app has it; otherwise ask the rider for the zMAP on their zwift.com profile (Power tab) and enter it here.</div>`:''}</div>`;
}
function ladderRosterPick(el){ const r=(typeof riders!=='undefined'?riders:[]).find(x=>x.name===el.value); if(r) document.getElementById('lr-id').value=r.id; }
async function ladderRosterAdd(){ const z=document.getElementById('lr-id').value.trim(); if(!z){ alert('Choose a rider from the list, or enter a Zwift ID.'); return; } const zm=document.getElementById('lr-zmap'); await ladderPost('roster',{ zwid:z, zmap:zm?zm.value.trim():'' }); }
function ladderHelpCard(){
  return `<details class="card" style="padding:12px 16px;margin-top:16px"><summary style="cursor:pointer;font-size:13px;font-weight:800">❓ How the ladder works</summary><ol style="font-size:13px;color:#d1d5db;margin:8px 0 0 18px;padding:0;line-height:1.7">
    <li><b>Roster:</b> up to 15 riders a team. Since 23 Dec 2026 vELO no longer decides teams: everyone on a team sits inside a <b>1.20 w/kg zMAP spread</b>, strongest to weakest. If someone falls outside it, this page flags them and suggests a team they would fit — captains decide, nobody is moved automatically.</li>
    <li><b>zMAP:</b> from Zwift Link if you connected it, else your 5-minute power, else the figure you declare at sign-up. Find yours on zwift.com → your profile → Power tab.</li>
    <li><b>Line-up:</b> five riders, also inside the 1.20 w/kg zMAP spread.</li>
    <li><b>Challenge:</b> challenging other teams and the auctions happen on the <b>Ladder site</b> — captains tag the challengeable captains there and take whoever accepts first, then agree the date, route (about 15 to 25 km, around 45 minutes) and private event link.</li>
    <li><b>Here:</b> record the accepted match (+ Record a match), call for riders, collect availability, pick the line-up (the page checks the 1.20 spread and can suggest the strongest legal five), then post the line-up to Discord. Rosters sync with the club's master Google Sheet, not with the Ladder site.</li>
    <li><b>Race:</b> 10 points for 1st down to 1 for 10th; the higher team total wins. Expect an all-out sprint from the start (the "Chilly"), and use steering.</li></ol></details>`;
}
function ladderJoinPrompt(){
  if(role!=='member'||typeof memberRider==='undefined'||!memberRider||!ladder||!Array.isArray(ladder.roster)) return '';
  if((ladder.teams||[]).length>1) return '';   // with several squads this page cannot tell which one they are on
  if(ladder.roster.some(r=>String(r.zwid)===String(memberRider.id))) return '';
  let asked=false; try{ asked=!!sessionStorage.getItem('cg:ladder:ask'); }catch(e){}
  return `<div class="card" style="padding:14px 16px;margin-bottom:14px;border-color:rgba(var(--accent-rgb),0.5);font-size:14px">🪜 <b>You are not on the Ladder squad yet.</b> ${asked?'We have told the staff. Someone will add you.':`Staff pick the squad. <button type="button" class="btn" style="font-size:13px;padding:4px 12px;margin-left:6px" onclick="ladderAskJoin(this)">Ask to join</button>`}</div>`;
}
async function ladderAskJoin(b){
  b.disabled=true;
  try{ const r=await fetch('/api/feedback',{method:'POST',headers:{...tttHeaders(),'Content-Type':'application/json'},body:JSON.stringify({text:'Please add me to the Ladder squad. '+memberRider.name+' (Zwift ID '+memberRider.id+')',page:'ladder'})}); const d=await r.json().catch(()=>({})); if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
    try{ sessionStorage.setItem('cg:ladder:ask','1'); }catch(e){} renderLadder(); }
  catch(e){ alert(e.message); b.disabled=false; }
}
function renderLadder(){
  const el=document.getElementById('ladder-root'); if(!el) return;
  if(ladderErr==='signin'){ el.innerHTML='<div class="card" style="padding:16px;font-size:13px;color:#9ca3af">Sign in with your cryogen.team account to see the ladder.</div>'; return; }
  if(ladderErr){ el.innerHTML=`<div class="card" style="padding:16px;font-size:13px;color:#FBBF24">${esc(ladderErr)}</div>`; return; }
  if(!ladder){ return; }
  const staff=ladderStaff(), rec=ladder.record, up=ladder.matches.filter(m=>m.upcoming).sort((a,b)=>(a.at||9e15)-(b.at||9e15)), past=ladder.matches.filter(m=>!m.upcoming);
  const btn='padding:8px 16px;font-size:13px;font-weight:700;border-radius:8px;cursor:pointer;background:rgba(var(--accent-rgb),0.12);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.4)';
  el.innerHTML=`${ladderJoinPrompt()}${teamBar('ladder')}<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:14px"><div><h2 style="font-size:20px;font-weight:900;margin-bottom:4px;border-left:5px solid ${window.uiTeamColor&&ladder.team?uiTeamColor(ladder.team.id):'transparent'};padding-left:10px">🪜 Zwift Club Ladder${ladder.teams.length>1?' · '+esc(ladder.team.name):''}</h2>
      <p style="font-size:13px;color:#8b95a5">5v5 head-to-head on ZwiftRacing.app · ${rec.played?`${rec.won} won, ${rec.lost} lost · points ${rec.pointsFor}–${rec.pointsAgainst}`:'no matches played yet'}${ladder.meta&&ladder.meta.rung?` · rung ${ladder.meta.rung}`:''}${staff?` <a href="#" onclick="event.preventDefault();ladderSetRung()" style="color:var(--accent);font-size:12px">set rung</a>`:''}</p></div>
    ${!staff&&ladder.captain?`<div style="display:flex;gap:8px;flex-wrap:wrap"><button onclick="ladderPlan()" title="Whether a legal five exists, and the dates to propose" style="${btn};background:rgba(255,255,255,0.05);color:#e5e7eb;border-color:rgba(255,255,255,0.18)">🎯 Can we field a five?</button></div>`:''}
      ${staff?`<div style="display:flex;gap:8px;flex-wrap:wrap"> <button onclick="ladderSetCaptains()" title="Riders who manage this team's line-ups" style="${btn};background:rgba(255,255,255,0.05);color:#e5e7eb;border-color:rgba(255,255,255,0.18)">👑 Captains${capNames((ladder.meta&&ladder.meta.captains)||[],ladder.roster)}</button><button onclick="ladderPlan()" title="Whether a legal five exists under the 1.20 zMAP spread, and dates to propose on the Ladder site" style="${btn};background:rgba(255,255,255,0.05);color:#e5e7eb;border-color:rgba(255,255,255,0.18)">🎯 Can we field a five?</button><button onclick="ladderCloseSeason()" title="Keeps this team's record and roster in the archive" style="${btn};background:rgba(255,255,255,0.05);color:#e5e7eb;border-color:rgba(255,255,255,0.18)">🏁 Close season</button><button onclick="ladderFormOpen('new')" style="${btn}">+ Record a match</button></div>`:''}</div>
    ${ladder.challengeRange?`<div style="font-size:12px;color:#9ca3af;margin:-6px 0 10px">🎯 You can challenge rungs <b style="color:#e5e7eb">${ladder.challengeRange.from}${ladder.challengeRange.to>ladder.challengeRange.from?' to '+ladder.challengeRange.to:''}</b> (up to seven above you). ${esc(ladder.challengeRange.note)}</div>`:''}
    ${staff&&ladder.activity&&['warn','zombie','removed'].includes(ladder.activity.state)?`<div class="card" style="padding:10px 14px;margin-bottom:10px;font-size:13px;border-color:rgba(251,191,36,0.4);color:#FBBF24">🧟 ${ladder.activity.state==='warn'?`No race for ${ladder.activity.days} days. At 21 the team counts as a zombie and at 35 it is removed: get a challenge out.`:ladder.activity.state==='zombie'?`No race for ${ladder.activity.days} days: a zombie team. At 35 days the ladder removes it.`:`No race for ${ladder.activity.days} days: the ladder may already have removed this team.`}</div>`:''}
    ${staff&&(ladder.shared||[]).length?`<div style="font-size:12px;color:#FBBF24;margin:-4px 0 10px">⚠️ On more than one ladder roster (the league locks a rider to one team a season): ${ladder.shared.map(x=>esc(x.name)+' (also '+x.teams.map(esc).join(', ')+')').join('; ')}.</div>`:''}
    ${staff?`<label style="display:block;font-size:12px;color:#9ca3af;margin-bottom:10px"><input type="checkbox" ${ladder.meta&&ladder.meta.auto===false?'':'checked'} onchange="ladderAutoSet(this.checked)"> <b>Automatic:</b> pick the line-up and a reserve three days before a match, and replace a starter who says they can't ride. The admin channel is told each time.</label>`:''}
    ${ladderPlanCard()}${ladderFormCard()}
    ${up.length?up.map((m,i)=>ladderMatchCard(m,ladderOpen.has(m.id)||(i===0&&!ladderOpen.size&&!past.some(p=>ladderOpen.has(p.id))))).join(''):'<div class="card" style="padding:14px 16px;font-size:13px;color:#9ca3af">No challenge is open.'+(staff?' Challenging happens on the Ladder site; press <b>+ Record a match</b> once a team accepts.':'')+'</div>'}
    ${past.length?`<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:16px 0 8px">Past matches</div>${past.map(m=>ladderMatchCard(m,ladderOpen.has(m.id))).join('')}`:''}
    ${staff?ladderArchiveCard():''}
    ${rec.riders.length?`<details class="card" style="padding:12px 16px;margin-top:10px"><summary style="cursor:pointer;font-size:13px;font-weight:800">📊 Rider points</summary><table style="width:100%;font-size:12px;border-collapse:collapse;margin-top:8px"><thead><tr style="color:#8b95a5;font-size:10px;text-transform:uppercase;text-align:left"><th style="padding:3px 6px">Rider</th><th>Races</th><th>Points</th><th>Average</th><th>Best</th></tr></thead><tbody>${rec.riders.map(r=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:4px 6px;font-weight:600">${rn(r.name,r.zwid)}</td><td>${r.races}</td><td>${r.points}</td><td>${r.avg}</td><td>${r.best?ordinal(r.best):'—'}</td></tr>`).join('')}</tbody></table></details>`:''}
    ${ladderRosterCard()}${ladderHelpCard()}`;
}
async function ladderSetRung(){ const v=prompt('Which rung of the ladder is the club on? (leave empty to clear)',(ladder.meta&&ladder.meta.rung)||''); if(v===null) return; await ladderPost('meta',{ rung:v.trim() }); }

// ── DIRT Racing Series (DRS): squad of eight, fixed calendar, best four score, vELO buffer ─────────
let drsTeam='', drs=null, drsErr='', drsOpen=new Set(), drsSetup=false, drsStageForm=null, drsRoles=null, drsResult=null;
async function loadDrs(){
  try{
    const r=await fetch('/api/drs'+(drsTeam?'?team='+encodeURIComponent(drsTeam):''),{headers:tttHeaders()});
    if(r.status===401){ drs=null; drsErr='signin'; }
    else if(r.status===404&&drsTeam){ drsTeam=''; return loadDrs(); }   // the team was removed
    else if(!r.ok){ drs=null; drsErr='Could not load the series.'; }
    else { drs=await r.json(); drsTeam=drs.team.id; drsErr=''; }
  }catch(e){ drs=null; drsErr='Could not reach the server.'; }
  renderDrs();
}
async function drsPost(path,body){
  let res,d; try{ res=await fetch('/api/drs/'+path,{method:'POST',headers:tttHeaders(),body:JSON.stringify({ team:drsTeam, ...(body||{}) })}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return false; }
  if(!res.ok){
    if(res.status===409&&/locked/.test(d.error||'')&&!(body&&body.force)&&confirm(d.error+'\n\nGo ahead anyway?')) return drsPost(path,{ ...(body||{}), force:true });
    alert(d.error||('Request failed ('+res.status+')')); return false;
  }
  if(d.staff!==undefined){ drs=d; drsTeam=d.team.id; }
  renderDrs(); return d;
}
const drsStaff=()=>!!(drs&&drs.staff);
const DRS_STATE={ok:['Within the threshold','#10B981'],buffer:['In the buffer','#38bdf8'],danger:['Danger zone','#FBBF24'],breach:['Past the cap','#f87171'],'entry-over':['Above the threshold','#f87171'],unknown:['No rating','#8b95a5']};
const DRS_ICON={scratch:'🏁',points:'🎯',itt:'⏱️',ttt:'🚂'};
const drsWhen=(ms,tz)=>new Date(ms).toLocaleString(undefined,{timeZone:tzZone(),weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZoneName:'short'})+tzUtcSuffix(ms);
const drsEta=ms=>{ const left=ms-Date.now(); if(left<0) return 'passed'; const h=left/3600000; return h<20?'in '+Math.max(1,Math.round(h))+' h':'in '+Math.ceil(h/24)+' day'+(Math.ceil(h/24)===1?'':'s'); };
function drsBar(r,s){
  const lo=s.threshold-200, hi=s.cap+40, pc=v=>Math.max(0,Math.min(100,(v-lo)/(hi-lo)*100));
  const col=(DRS_STATE[r.state]||DRS_STATE.ok)[1];
  return `<div title="${esc(String(s.threshold))} threshold, ${esc(String(s.cap))} cap" style="position:relative;height:8px;border-radius:99px;background:linear-gradient(90deg,rgba(16,185,129,0.25) ${pc(s.threshold)}%,rgba(56,189,248,0.25) ${pc(s.threshold)}%,rgba(56,189,248,0.25) ${pc(s.cap)}%,rgba(248,113,113,0.3) ${pc(s.cap)}%)">
    ${r.rating?`<div style="position:absolute;left:${pc(r.rating)}%;top:-3px;width:4px;height:14px;border-radius:2px;background:${col};transform:translateX(-2px)"></div>`:''}</div>`;
}
function drsSquadCard(){
  const s=drs.season, staff=drsStaff();
  const btn='padding:3px 10px;font-size:11px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  const ids=new Set(drs.squad.map(r=>r.zwid));
  const pool=(typeof riders!=='undefined'?riders:[]).filter(r=>!ids.has(String(r.id))&&r.name).slice(0,700);
  const rows=drs.squad.map(r=>{ const st=DRS_STATE[r.state]||DRS_STATE.ok;
    return `<div style="display:grid;grid-template-columns:minmax(120px,1.2fr) 70px minmax(110px,1fr) auto;gap:10px;align-items:center;padding:7px 0;border-top:1px solid rgba(255,255,255,0.05)">
      <div style="font-size:13px;font-weight:700">${capMark(r.zwid,(drs.season||{}).captains)}${rn(r.name,r.zwid)}${r.spike?` <span title="Jumped ${r.change} points" style="font-size:11px;color:#f87171">▲${r.change}</span>`:r.change?` <span style="font-size:11px;color:#8b95a5">${r.change>0?'+':''}${r.change}</span>`:''}</div>
      <div style="font-size:14px;font-weight:800">${r.rating||'—'}</div>
      <div>${drsBar(r,s)}<div style="font-size:11px;margin-top:3px;color:${st[1]}">${st[0]}${r.rating&&r.state!=='entry-over'?` · ${r.remaining>=0?r.remaining+' below the cap':(-r.remaining)+' over the cap'}`:r.state==='entry-over'?` · ${r.rating-s.threshold} over`:''}</div>${r.trend?`<div title="Points a week over the last 60 days; the projection is for the last stage still to come" style="font-size:11px;margin-top:1px;color:${r.forecast==='breach'?'#f87171':r.forecast==='danger'?'#FBBF24':'#8b95a5'}">${r.trend>0?'📈 +':'📉 '}${r.trend}/week${r.projected&&r.projected!==r.rating?' → about '+r.projected:''}${r.stagesToCap?' · cap in ~'+r.stagesToCap+' stage'+(r.stagesToCap===1?'':'s'):''}</div>`:''}</div>
      <div>${staff?`<button title="Take out of the squad" onclick="if(confirm('Take ${esc(r.name).replace(/'/g,'')} out of the squad?'))drsPost('squad',{zwid:'${esc(r.zwid)}',remove:true})" style="${btn}">✕</button>`:''}</div></div>`; }).join('');
  return `<div class="card" style="padding:14px 16px;margin-bottom:14px"><div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;margin-bottom:6px"><div style="font-size:14px;font-weight:800">Squad <span style="font-weight:400;color:${drs.squad.length>=s.squadMax?'#FBBF24':'#9ca3af'}">${drs.squad.length} of ${s.squadMax}</span></div>
    <div style="font-size:11px;color:#8b95a5">Threshold ${s.threshold} · cap ${s.cap} (${s.buffer} above) · all ${s.squadMax} can race, the best ${s.scorers} score</div></div>
    ${drs.squad.length?rows:'<div style="font-size:13px;color:#9ca3af;padding:8px 0">Nobody nominated yet.</div>'}
    ${drs.liveFeed?'':'<div style="font-size:11px;color:#FBBF24;margin-top:6px">⚠️ The club roster could not be read just now, so ratings may be missing.</div>'}
    <div style="font-size:11px;color:#8b95a5;margin-top:8px">Ratings are the raw vELO numbers from the club roster. A rider may sit up to ${s.buffer} above the threshold and stay; a rise of more than ${s.spikeLimit} in one race that breaks that buffer is a single-race DQ and an upgrade. You are alerted in Discord when someone is within ${s.alertWithin} points of the cap.</div>
    ${staff?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px"><input id="dr-name" class="inp" list="dr-people" placeholder="Nominate a rider from the club roster" style="padding:6px 8px;font-size:12px;width:250px" oninput="drsPick(this)"/><datalist id="dr-people">${pool.map(r=>`<option value="${esc(r.name)}"></option>`).join('')}</datalist><input id="dr-id" class="inp" placeholder="Zwift ID" style="padding:6px 8px;font-size:12px;width:110px"/><button onclick="drsAdd()" style="${btn}">Nominate</button></div>`:''}</div>`;
}
function drsPick(el){ const r=(typeof riders!=='undefined'?riders:[]).find(x=>x.name===el.value); if(r) document.getElementById('dr-id').value=r.id; }
async function drsAdd(){
  const z=document.getElementById('dr-id').value.trim(); if(!z){ alert('Choose a rider from the list, or enter a Zwift ID.'); return; }
  let res,d; try{ res=await fetch('/api/drs/squad',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ zwid:z })}); d=await res.json(); }catch(e){ alert('Could not reach the server.'); return; }
  if(res.status===400&&/above the/.test(d.error||'')){ if(confirm(d.error+'\n\nNominate them anyway?')) await drsPost('squad',{ zwid:z, force:true }); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  drs=d; renderDrs();
}
function drsStageCard(st,open){
  const s=drs.season, staff=drsStaff(), up=st.upcoming;
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  const prim=btn+';background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)';
  const link=st.eventLink&&st.eventLink!=='hidden'&&/^https:\/\//i.test(st.eventLink)?`<a href="${esc(st.eventLink)}" target="_blank" rel="noopener" style="color:var(--accent);font-size:13px">Open the private Zwift event →</a>`:st.eventLink==='hidden'?'<span style="font-size:12px;color:#8b95a5">The private event link is shown to riders in the squad.</span>':'<span style="font-size:12px;color:#8b95a5">Private event link: pull it from the DRS portal and add it here</span>';
  const roles=st.roles||{}, names=Object.fromEntries(drs.squad.map(r=>[r.zwid,r.name]));
  const sc=Object.keys(roles).filter(z=>roles[z]==='scorer'&&names[z]), sp=Object.keys(roles).filter(z=>roles[z]==='support'&&names[z]);
  const res=st.result?`<div style="margin-top:8px;padding:8px 12px;border-radius:8px;background:rgba(16,185,129,0.1);font-size:13px"><b style="font-size:15px">Team ${st.result.teamPoints} pts</b> from our best ${s.scorers}: ${st.result.scorers.map(z=>`${rn(names[z]||z,z)} (${ordinal(st.result.riders[z].pos)}, ${st.result.riders[z].pts})`).join(' · ')}</div>`:'';
  const lock=up?`<div style="font-size:12px;margin-top:6px;color:${st.lockMs<Date.now()?'#f87171':'#FBBF24'}">🔒 The squad must be final in the DRS portal by <b>${esc(drsWhen(st.lockMs))}</b> (${st.lockMs<Date.now()?'locked':drsEta(st.lockMs)}).</div>`:'';
  return `<details class="card" ${open?'open':''} ontoggle="drsToggle('${esc(st.id)}',this.open)" style="padding:0;margin-bottom:10px"><summary style="cursor:pointer;padding:12px 14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;list-style:none">
    <span style="font-size:20px">${DRS_ICON[st.type]||'🏁'}</span><span style="font-size:14px;font-weight:800;flex:1;min-width:150px">Stage ${st.n} · ${esc(drs.types[st.type]||st.type)}${st.route?` <span style="font-weight:400;color:#9ca3af">${esc(st.route)}${st.km?' · '+st.km+' km':''}</span>`:''}</span>
    <span style="font-size:12px;color:#9ca3af">${esc(new Date(st.startMs).toLocaleDateString(undefined,{timeZone:tzZone(),weekday:'short',day:'numeric',month:'short'}))}${up?' · '+esc(drsEta(st.startMs)):''}</span>
    <span style="font-size:11px;font-weight:700;color:${st.status==='played'?'#10B981':st.status==='cancelled'?'#8b95a5':'#FBBF24'}">${st.status==='played'?'Played':st.status==='cancelled'?'Cancelled':'Upcoming'}</span><span style="color:#8b95a5;font-size:11px">▾</span></summary>
    <div style="padding:0 14px 14px"><div style="font-size:13px"><b>${esc(drsWhen(st.startMs))}</b> <span style="color:#8b95a5">· ${esc(s.slot||'squad slot')}</span></div><div style="margin-top:4px">${link}</div>${lock}
      ${st.notes?`<div style="font-size:12px;color:#9ca3af;margin-top:4px">${esc(st.notes)}</div>`:''}
      <div style="font-size:12px;color:#d1d5db;margin-top:8px">💡 ${esc(st.tactics)} One power-up leaves the pen with you for the whole race: keep it for the finish or a key segment.</div>
      ${(st.clashes||[]).length?`<div style="font-size:12px;color:#FBBF24;margin-top:6px">⚠️ At the same time as another team's stage: ${st.clashes.map(c=>esc(c.name)+' ('+esc(c.team)+', stage '+esc(c.stage)+')').join(', ')}</div>`:''}
      ${up?drsAnswerBlock(st,staff):''}
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:12px 0 4px">The plan</div>
      ${sc.length?`<div style="font-size:13px">🎯 <b>Scoring ${s.scorers}:</b> ${sc.map(z=>rn(names[z],z)+(staff&&st.scorerWhy&&st.scorerWhy[z]?` <span title="Why: ${esc(st.scorerWhy[z])}" style="font-size:11px;color:#8b95a5;cursor:help">ⓘ</span>`:'')).join(', ')}</div><div style="font-size:13px;margin-top:2px">🛡️ <b>Support:</b> ${sp.length?sp.map(z=>rn(names[z],z)).join(', '):'—'}</div>`:`<div style="font-size:12px;color:#9ca3af">No plan yet. ${staff?'Pick the scoring four below: the rest ride in support.':''}</div>`}${res}
      ${!staff&&drs.captain&&up?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.06)"><span style="font-size:11px;color:#9ca3af;align-self:center">👑 Captain tools</span>
        <button onclick="drsAutoRoles('${esc(st.id)}')" style="${prim};background:rgba(16,185,129,0.15);color:#34d399;border-color:rgba(16,185,129,0.45)">⚡ Pick the four for me</button><button onclick="drsRolesOpen('${esc(st.id)}')" style="${prim}">🎯 Pick the scoring four</button><button onclick="drsPost('post',{stage:'${esc(st.id)}'}).then(r=>r&&alert('Posted to Discord.'))" style="${btn}">🏁 Post to Discord</button><button onclick="drsImport('${esc(st.id)}')" style="${btn}">📥 Read places from Zwift</button><button onclick="drsPoints('${esc(st.id)}')" style="${btn}">📋 Paste a points table</button></div>
        ${drsRoles&&drsRoles.stage===st.id?drsRolesForm(st):''}`:''}
      ${staff?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.06)">
        ${waBtn('drs-'+st.id,waDrsText(st),'Share')}
        ${up?`<button onclick="drsAutoRoles('${esc(st.id)}')" title="From the riders' answers, keeping anyone near the vELO cap out of the scoring four" style="${prim};background:rgba(16,185,129,0.15);color:#34d399;border-color:rgba(16,185,129,0.45)">⚡ Pick the four for me</button><button onclick="drsRolesOpen('${esc(st.id)}')" style="${prim}">🎯 Pick the scoring four</button><button onclick="drsPost('post',{stage:'${esc(st.id)}'}).then(r=>r&&alert('Posted to Discord.'))" style="${btn}">🏁 Post to Discord</button>`:''}
        <button onclick="drsImport('${esc(st.id)}')" title="Reads the squad's finishing places from ZwiftRacing.app" style="${btn}">📥 Read places from Zwift</button><button onclick="drsPoints('${esc(st.id)}')" title="Stage points from a pasted table of the DRS results" style="${btn}">📋 Paste a points table</button><button onclick="drsResultOpen('${esc(st.id)}')" style="${btn}">🏆 ${st.result?'Edit':'Enter'} result</button>${st.result?`<button onclick="drsPost('post',{stage:'${esc(st.id)}',kind:'result'}).then(r=>r&&alert('Result posted to Discord.'))" style="${btn}">📣 Post result</button>${waBtn('drs-res-'+st.id,waDrsResultText(st),'Share result')}`:''}<button onclick="drsStageOpen('${esc(st.id)}')" style="${btn}">✏️ Edit</button>
        <button onclick="if(confirm('Delete this stage?'))drsPost('stage-remove',{id:'${esc(st.id)}'})" style="${btn}">Delete</button></div>
      ${drsRoles&&drsRoles.stage===st.id?drsRolesForm(st):''}${drsResult&&drsResult.stage===st.id?drsResultForm(st):''}`:''}</div></details>`;
}
function drsToggle(id,open){ if(open) drsOpen.add(id); else drsOpen.delete(id); }
// Squad riders say whether they can race a stage; staff see who said what and whether enough can race to score.
function drsAnswerBlock(st,staff){
  const inSquad=drs.me&&drs.me.inSquad, c=st.counts||{yes:0,maybe:0,no:0,none:0};
  const mine=inSquad?['yes','maybe','no'].map(v=>`<button onclick="drsPost('availability',{stage:'${esc(st.id)}',status:'${st.myAvailability===v?'':v}'})" style="padding:7px 16px;font-size:13px;font-weight:700;border-radius:8px;cursor:pointer;border:1px solid ${st.myAvailability===v?'rgba(var(--accent-rgb),0.7)':'rgba(255,255,255,0.18)'};background:${st.myAvailability===v?'rgba(var(--accent-rgb),0.18)':'transparent'};color:${st.myAvailability===v?'var(--accent)':'#d1d5db'}">${{yes:'✅ I can race',maybe:'🤔 Maybe',no:'❌ I can\'t'}[v]}</button>`).join(''):'';
  const names=Object.fromEntries(drs.squad.map(r=>[r.zwid,r.name]));
  const who=staff&&st.availability?`<div style="font-size:12px;color:#9ca3af;margin-top:6px">${Object.entries(st.availability).map(([z,a])=>`${{yes:'✅',maybe:'🤔',no:'❌','':'·'}[a]} ${rn(names[z]||z,z)}`).join(' &nbsp; ')}</div>`:'';
  return `<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:12px 0 6px">Can you race? <span style="font-weight:400;text-transform:none;color:#9ca3af">${c.yes} yes · ${c.maybe} maybe · ${c.no} no · ${c.none} not answered</span></div>${mine?`<div style="display:flex;gap:6px;flex-wrap:wrap">${mine}</div>`:''}${who}${st.dnqRisk&&staff?`<div style="font-size:12px;color:#f87171;margin-top:6px">⚠️ Fewer than ${drs.season.scorers} riders can race: the team would not score.</div>`:''}`;
}
async function drsImport(id){
  const st=drs.stages.find(x=>x.id===id); let event;
  if(!/events\/view\/\d+/.test(st.eventLink||'')){ event=prompt('Zwift event id (the number at the end of the event link):'); if(!event) return; }
  const d=await drsPost('result-import',{ stage:id, event }); if(!d||!d.preview) return;
  const p=d.preview;
  if(confirm('Found '+p.riders.length+' of the squad: '+p.riders.map(r=>'P'+r.pos+' '+r.name+(r.scores?' ⭐':'')).join(', ')+'.'+(p.pointsPending?'\nPoints are not included: enter them from the DRS results afterwards.':'')+'\n\nSave these places?')) await drsPost('result-import',{ stage:id, event, apply:true });
}
function drsPoints(id){ tableImportOpen({ title:'Stage points', hint:'Paste the DRS results table (rider name or Zwift ID, position and/or points).', path:'/api/drs/points-import', extra:{ stage:id, team:drsTeam }, done:()=>{ drsOpen.add(id); loadDrsAgain(); } }); }
function loadDrsAgain(){ fetch('/api/drs?team='+encodeURIComponent(drsTeam||''),{headers:tttHeaders()}).then(r=>r.json()).then(d=>{ if(d&&d.staff!==undefined){ drs=d; renderDrs(); } }).catch(()=>{}); }
async function drsSetCaptains(){
  captainPick({ title:'Captains of this team', riders:(drs.squad||[]).map(r=>({zwid:r.zwid,name:r.name})), current:(drs.season&&drs.season.captains)||[], save:async z=>!!(await drsPost('captains',{ zwids:z })) });
}
async function drsAutoRoles(id){ if(await drsPost('roles',{ stage:id, auto:true })){ drsOpen.add(id); renderDrs(); } }
async function drsAutoSet(on){ await drsPost('auto',{ on }); }
function drsRolesOpen(id){ const st=drs.stages.find(x=>x.id===id), has=Object.values(st.roles||{}).includes('scorer'); drsRoles={ stage:id, picked:new Set(has?Object.keys(st.roles).filter(z=>st.roles[z]==='scorer'):st.suggestedScorers) }; drsResult=null; drsOpen.add(id); renderDrs(); }
function drsRoleSuggest(id){ const st=drs.stages.find(x=>x.id===id); if(!st||!drsRoles) return; drsRoles={ stage:id, picked:new Set(st.suggestedScorers||[]) }; renderDrs(); }
function drsRolesForm(st){
  const s=drs.season, picked=drsRoles.picked, btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  return `<div style="margin-top:12px;padding:12px;border:1px solid rgba(var(--accent-rgb),0.3);border-radius:10px"><div style="font-size:13px;font-weight:800;margin-bottom:4px">Scoring ${s.scorers} <span style="font-weight:400;color:#9ca3af">${picked.size} picked</span></div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Only the best ${s.scorers} of our finishers score, so the others work for them: closing gaps, pacing climbs and leading out. Suggested: the ${s.scorers} highest vELO.</div>
    ${drs.squad.map(r=>{ const on=picked.has(r.zwid), blocked=!on&&picked.size>=s.scorers; return `<label style="display:flex;gap:8px;align-items:center;padding:4px 6px;${blocked?'opacity:.4':''}"><input type="checkbox" ${on?'checked':''} ${blocked?'disabled':''} onchange="drsRoleTick('${esc(r.zwid)}',this.checked)"/><span style="flex:1;font-size:13px;font-weight:600">${rn(r.name,r.zwid,'',true)}</span>${['danger','breach','entry-over'].includes(r.state)?'<span title="Close to the vELO cap: a big finish could force an upgrade" style="font-size:11px;color:#FBBF24">⚠️ near cap</span>':''}<span style="font-size:11px;color:#8b95a5">${r.rating||''}</span><span title="Their answer" style="font-size:12px">${{yes:'✅',maybe:'🤔',no:'❌','':'·'}[((st.availability||{})[r.zwid])||'']}</span></label>`; }).join('')}
    <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap"><button onclick="drsRoleSuggest('${esc(st.id)}')" title="Tick the riders the app suggests" style="${btn};background:rgba(0,212,255,0.12);color:#00D4FF;border-color:rgba(0,212,255,0.4)">✨ Auto-pick the strongest ${s.scorers}</button><button onclick="drsRolesSave('${esc(st.id)}')" style="${btn};background:rgba(16,185,129,0.14);color:#10B981;border-color:rgba(16,185,129,0.4)">Save the plan</button><button onclick="drsRoles=null;renderDrs()" style="${btn}">Close</button></div></div>`;
}
function drsRoleTick(z,on){ if(on) drsRoles.picked.add(z); else drsRoles.picked.delete(z); renderDrs(); }
async function drsRolesSave(id){ if(await drsPost('roles',{ stage:id, scorers:[...drsRoles.picked] })) drsRoles=null, renderDrs(); }
function drsResultOpen(id){ drsResult={ stage:id }; drsRoles=null; drsOpen.add(id); renderDrs(); }
function drsResultForm(st){
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer', old=(st.result&&st.result.riders)||{};
  return `<div style="margin-top:12px;padding:12px;border:1px solid rgba(var(--accent-rgb),0.3);border-radius:10px"><div style="font-size:13px;font-weight:800;margin-bottom:4px">Result</div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Each rider's finishing position and the stage points the DRS results gave them. Leave a rider blank if they did not finish. The ${drs.season.scorers} best finishers score for the team.</div>
    ${drs.squad.map(r=>`<div style="display:flex;gap:8px;align-items:center;padding:3px 0"><span style="flex:1;font-size:13px">${rn(r.name,r.zwid)}</span><input class="inp" data-dpos="${esc(r.zwid)}" type="number" min="1" placeholder="Pos" value="${esc((old[r.zwid]||{}).pos||'')}" style="width:75px"/><input class="inp" data-dpts="${esc(r.zwid)}" type="number" min="0" step="any" placeholder="Pts" value="${esc((old[r.zwid]||{}).pts??'')}" style="width:75px"/></div>`).join('')}
    <div style="display:flex;gap:6px;margin-top:8px"><button onclick="drsResultSave('${esc(st.id)}')" style="${btn};background:rgba(16,185,129,0.14);color:#10B981;border-color:rgba(16,185,129,0.4)">Save result</button><button onclick="drsResult=null;renderDrs()" style="${btn}">Close</button></div></div>`;
}
async function drsResultSave(id){
  const results={}; document.querySelectorAll('[data-dpos]').forEach(i=>{ const z=i.dataset.dpos, pts=document.querySelector(`[data-dpts="${CSS.escape(z)}"]`).value; if(i.value||pts) results[z]={ pos:i.value, pts }; });
  if(await drsPost('result',{ stage:id, results })){ drsResult=null; renderDrs(); if(confirm('Result saved. Post it to Discord now?')) drsPost('post',{ stage:id, kind:'result' }).then(r=>r&&alert('Result posted to Discord.')); }
}
function drsStageOpen(id){
  const st=id==='new'?null:drs.stages.find(x=>x.id===id);
  drsStageForm={ id:st&&st.id, n:st?st.n:'', date:st?st.date:'', time:st?st.time:'', type:st?st.type:'scratch', route:st?st.route:'', km:st&&st.km||'', eventLink:st&&st.eventLink!=='hidden'?st.eventLink:'', notes:st?st.notes:'' }; renderDrs();
}
function drsStageForm_(){
  const f=drsStageForm; if(!f) return '';
  const inp='class="inp" style="padding:6px 8px;font-size:12px;', btn='padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  return `<div class="card" style="padding:14px 16px;margin-bottom:14px;border-color:rgba(var(--accent-rgb),0.3)"><div style="font-size:14px;font-weight:800;margin-bottom:8px">${f.id?'Edit the stage':'Add a stage'}</div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px"><input id="ds-date" type="date" ${inp}width:150px" value="${esc(f.date)}"/><input id="ds-time" ${inp}width:80px" placeholder="${esc(drs.season.time)}" maxlength="5" value="${esc(f.time)}"/>
      <select id="ds-type" ${inp}width:auto">${Object.entries(drs.types).map(([k,v])=>`<option value="${k}" ${f.type===k?'selected':''}>${esc(v)}</option>`).join('')}</select><input id="ds-n" ${inp}width:70px" placeholder="No." inputmode="numeric" value="${esc(f.n)}"/></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px"><input id="ds-route" ${inp}width:220px" placeholder="Route" maxlength="80" value="${esc(f.route)}"/><input id="ds-km" ${inp}width:80px" placeholder="km" inputmode="decimal" value="${esc(f.km)}"/><input id="ds-link" ${inp}flex:1;min-width:220px" placeholder="Private event link from the DRS portal (https://…)" value="${esc(f.eventLink)}"/></div>
    <input id="ds-notes" ${inp}width:100%;margin-bottom:8px" placeholder="Notes" maxlength="300" value="${esc(f.notes)}"/>
    <div style="font-size:11px;color:#8b95a5;margin-bottom:8px">Leave the time empty to use the squad's slot (${esc(drs.season.time)}, ${esc(drs.season.tz)}).</div>
    <div style="display:flex;gap:6px"><button onclick="drsStageSave()" style="${btn};background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)">${f.id?'Save':'Add the stage'}</button><button onclick="drsStageForm=null;renderDrs()" style="${btn}">Cancel</button></div></div>`;
}
async function drsStageSave(){
  const g=id=>document.getElementById(id).value.trim(), f=drsStageForm;
  if(await drsPost('stage',{ id:f.id, n:g('ds-n'), date:g('ds-date'), time:g('ds-time'), type:g('ds-type'), route:g('ds-route'), km:g('ds-km'), eventLink:g('ds-link'), notes:g('ds-notes') })) drsStageForm=null, renderDrs();
}
function drsSetupCard(){
  const s=drs.season||{}, inp='class="inp" style="padding:6px 8px;font-size:12px;', btn='padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  const lab=t=>`<label style="font-size:11px;color:#9ca3af;display:flex;flex-direction:column;gap:2px">${t}`;
  return `<div class="card" style="padding:14px 16px;margin-bottom:14px;border-color:rgba(var(--accent-rgb),0.3)"><div style="font-size:14px;font-weight:800;margin-bottom:8px">${drs.season?'Season settings':'Set up the season'}</div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:8px">
      ${lab('Season name')}<input id="dz-name" ${inp}width:170px" maxlength="60" placeholder="DRS Autumn" value="${esc(s.name||'')}"/></label>
      ${lab('Division')}<input id="dz-div" ${inp}width:120px" maxlength="30" placeholder="Platinum" value="${esc(s.division||'')}"/></label>
      ${lab('vELO threshold (raw rating)')}<input id="dz-thr" ${inp}width:120px" inputmode="numeric" placeholder="2500" value="${esc(s.threshold||'')}"/></label>
      ${lab('Time slot name')}<input id="dz-slot" ${inp}width:140px" maxlength="60" placeholder="Tuesday EU" value="${esc(s.slot||'')}"/></label>
      ${lab('Start time')}<input id="dz-time" ${inp}width:80px" maxlength="5" placeholder="19:30" value="${esc(s.time||'19:30')}"/></label>
      ${lab('Time zone')}<input id="dz-tz" ${inp}width:140px" placeholder="Europe/London" value="${esc(s.tz||'Europe/London')}"/></label></div>
    <div style="font-size:11px;color:#8b95a5;margin-bottom:8px">The DRS rules are built in: squad of ${s.squadMax||8}, the best ${s.scorers||4} finishers score, ${s.buffer||35} points of buffer above the threshold, alerts within ${s.alertWithin||10} points of the cap, and a ${s.spikeLimit||50}-point jump is flagged. Change them in the API if the series changes.</div>
    ${drs.season?`<label style="display:block;font-size:12px;color:#9ca3af;margin-bottom:8px"><input type="checkbox" ${s.autoRoles===false?'':'checked'} onchange="drsAutoSet(this.checked)"> <b>Automatic:</b> two days before a stage, pick the scoring four from the riders' answers and the vELO buffer, and post the audit to the admin channel.</label>`:''}
    <div style="display:flex;gap:6px"><button onclick="drsSetupSave()" style="${btn};background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)">Save</button>${drs.season?`<button onclick="drsSetup=false;renderDrs()" style="${btn}">Close</button>`:''}</div></div>`;
}
async function drsSetupSave(){
  const g=id=>document.getElementById(id).value.trim();
  if(await drsPost('season',{ name:g('dz-name'), division:g('dz-div'), threshold:g('dz-thr'), slot:g('dz-slot'), time:g('dz-time'), tz:g('dz-tz') })) drsSetup=false, renderDrs();
}
async function drsCalendarPaste(){
  const el=document.getElementById('dc-lines'); if(!el.value.trim()){ alert('Paste one stage a line: date | type | route | km.'); return; }
  if(await drsPost('calendar',{ lines:el.value })) el.value='', alert('Calendar added.');
}
function drsHelpCard(){
  return `<details class="card" style="padding:12px 16px;margin-top:16px"><summary style="cursor:pointer;font-size:13px;font-weight:800">❓ How the DIRT Racing Series works</summary><ol style="font-size:13px;color:#d1d5db;margin:8px 0 0 18px;padding:0;line-height:1.7">
    <li><b>Squad:</b> eight riders in a vELO division (locked in once they have started a stage). Each must be at or below the division's threshold before their first race.</li>
    <li><b>Calendar:</b> a fixed run of Tuesday stages (scratch, points, individual time trial and team time trial), all in the squad's time slot for the season.</li>
    <li><b>Lock:</b> the squad must be final in the DRS portal 24 hours before a stage, so Race Control can run its checks. You get a reminder, and the stage card shows the lock time.</li>
    <li><b>Race:</b> all eight can race but only the best four finishers score. Name the scoring four; the rest ride support. No PowerUps.</li>
    <li><b>vELO buffer:</b> ratings move after every race. A rider can sit up to 35 above the threshold and stay; a jump of more than 50 in one race that breaks that buffer is a single-race DQ and an upgrade. The page shows each rider's room and the Discord alert warns when it is under 10.</li>
    <li><b>Links:</b> pull each stage's private event link from the DRS portal and paste it on the stage; post it to Discord with one button.</li></ol></details>`;
}
function renderDrs(){
  const el=document.getElementById('drs-root'); if(!el) return;
  if(drsErr==='signin'){ el.innerHTML='<div class="card" style="padding:16px;font-size:13px;color:#9ca3af">Sign in with your cryogen.team account to see the DIRT Racing Series.</div>'; return; }
  if(drsErr){ el.innerHTML=`<div class="card" style="padding:16px;font-size:13px;color:#FBBF24">${esc(drsErr)}</div>`; return; }
  if(!drs) return;
  const staff=drsStaff(), s=drs.season, rec=drs.record;
  if(!s){ el.innerHTML=`${teamBar('drs')}<h2 style="font-size:20px;font-weight:900;margin-bottom:10px;border-left:5px solid ${window.uiTeamColor&&drs.team?uiTeamColor(drs.team.id):'transparent'};padding-left:10px">🏜️ DIRT Racing Series${drs.teams.length>1?' · '+esc(drs.team.name):''}</h2>${staff?drsSetupCard():'<div class="card" style="padding:16px;font-size:13px;color:#9ca3af">The DIRT Racing Series has not been set up yet.</div>'}${drsHelpCard()}`; return; }
  const btn='padding:8px 16px;font-size:13px;font-weight:700;border-radius:8px;cursor:pointer;background:rgba(var(--accent-rgb),0.12);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.4)', sec=btn.replace('rgba(var(--accent-rgb),0.12)','rgba(255,255,255,0.05)').replace('var(--accent)','#e5e7eb').replace('rgba(var(--accent-rgb),0.4)','rgba(255,255,255,0.18)');
  const up=drs.stages.filter(x=>x.upcoming), past=drs.stages.filter(x=>!x.upcoming);
  el.innerHTML=`${teamBar('drs')}<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:14px"><div><h2 style="font-size:20px;font-weight:900;margin-bottom:4px;border-left:5px solid ${window.uiTeamColor&&drs.team?uiTeamColor(drs.team.id):'transparent'};padding-left:10px">🏜️ DIRT Racing Series${drs.teams.length>1?' · '+esc(drs.team.name):''}</h2>
      <p style="font-size:13px;color:#8b95a5">${esc(s.name)} · ${esc(s.division)} · ${esc(s.slot||'squad slot')} ${esc(s.time)} (${esc(s.tz)})${rec.played?` · ${rec.played} stage${rec.played===1?'':'s'}, ${rec.teamPoints} team points`:''}</p></div>
    ${staff?`<div style="display:flex;gap:8px;flex-wrap:wrap"><button onclick="drsSetup=!drsSetup;renderDrs()" style="${sec}">⚙️ Season</button><button onclick="drsSetCaptains()" title="Squad riders who manage this team's scoring four" style="${sec}">👑 Captains${capNames((drs.season&&drs.season.captains)||[],drs.squad)}</button><button onclick="recognitionPost('/api/drs',drsTeam)" title="Preview and post the end-of-season thank-you" style="${sec}">🎉 Recognition</button><button onclick="drsStageOpen('new')" style="${btn}">+ Add a stage</button></div>`:''}</div>
    ${staff&&drsSetup?drsSetupCard():''}${drsStageForm_()}${drsSquadCard()}
    ${up.length?`<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:6px 0 8px">Coming up</div>${up.map((st,i)=>drsStageCard(st,drsOpen.has(st.id)||(i===0&&!drsOpen.size))).join('')}`:`<div class="card" style="padding:14px 16px;font-size:13px;color:#9ca3af;margin-bottom:10px">No stage is coming up.${staff?' Add the calendar below.':''}</div>`}
    ${past.length?`<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:14px 0 8px">Played and past</div>${past.map(st=>drsStageCard(st,drsOpen.has(st.id))).join('')}`:''}
    ${rec.riders.length?`<details class="card" style="padding:12px 16px;margin-top:10px"><summary style="cursor:pointer;font-size:13px;font-weight:800">📊 Rider points (best ${s.scorers} score)</summary><table style="width:100%;font-size:12px;border-collapse:collapse;margin-top:8px"><thead><tr style="color:#8b95a5;font-size:10px;text-transform:uppercase;text-align:left"><th style="padding:3px 6px">Rider</th><th>Stages</th><th>Scored in</th><th>Points</th><th>Best</th></tr></thead><tbody>${rec.riders.map(r=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:4px 6px;font-weight:600">${rn(r.name,r.zwid)}</td><td>${r.stages}</td><td>${r.scored}</td><td>${r.points}</td><td>${r.best?ordinal(r.best):'—'}</td></tr>`).join('')}</tbody></table></details>`:''}
    ${staff?`<details class="card" style="padding:12px 16px;margin-top:10px"><summary style="cursor:pointer;font-size:13px;font-weight:800">📅 Paste the calendar</summary><div style="font-size:12px;color:#9ca3af;margin:8px 0">One stage a line: <code>date | type | route | km</code> (type: scratch, points, itt or ttt).</div><textarea id="dc-lines" class="inp" rows="5" placeholder="2026-11-03 | scratch | Route name | 28&#10;2026-11-10 | points | Route name | 30&#10;2026-11-17 | ttt | Route name | 25" style="font-size:12px;font-family:monospace"></textarea><button onclick="drsCalendarPaste()" style="margin-top:8px;padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer">Add these stages</button></details>`:''}
    ${staff?drsArchiveCard():''}
    ${drsHelpCard()}`;
}
let drsArc=null;
async function drsArchiveLoad(){ if(drsArc) return; try{ const r=await fetch('/api/drs/archive',{headers:tttHeaders()}); drsArc=r.ok?(await r.json()).seasons:[]; }catch(e){ drsArc=[]; } renderDrs(); }
function drsArchiveCard(){
  return `<details class="card" ${drsArc?'open':''} ontoggle="if(this.open)drsArchiveLoad()" style="padding:12px 16px;margin-top:10px"><summary style="cursor:pointer;font-size:13px;font-weight:800">📚 Past seasons</summary>${drsArc===null?'<div style="font-size:12px;color:#9ca3af;margin-top:8px">Loading…</div>':drsArc.length?`<table style="width:100%;font-size:12px;border-collapse:collapse;margin-top:8px"><thead><tr style="color:#8b95a5;font-size:10px;text-transform:uppercase;text-align:left"><th style="padding:3px 6px">Season</th><th>Team</th><th>Division</th><th>Stages</th><th>Team points</th></tr></thead><tbody>${drsArc.map(a=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:4px 6px;font-weight:600">${esc(a.name)}</td><td>${esc(a.team)}</td><td>${esc(a.division)}</td><td>${a.played}</td><td>${a.teamPoints}</td></tr>`).join('')}</tbody></table>`:'<div style="font-size:12px;color:#9ca3af;margin-top:8px">No season has been archived yet. A reset keeps the finished season here.</div>'}</details>`;
}

// ── Rides ──────────────────────────────────────────────────
function renderRides(){
  const rh=document.getElementById('rides-help'); if(rh) rh.innerHTML=ridesHelpCard()+((role==='admin'||role==='mod')?changeLogCard('rides'):'');
  const everyRide = [...zwiftEventRides, ...rides].sort((a,b)=>new Date(a.date)-new Date(b.date));
  const todayStr = new Date().toISOString().slice(0,10);
  const allRides = everyRide.filter(r=>String(r.date)>=todayStr), pastRides = everyRide.filter(r=>String(r.date)<todayStr).reverse();
  const xb=document.getElementById('rides-export-btn'); if(xb) xb.style.display=(role==='admin'||role==='mod')?'inline-block':'none';
  renderMyRides();
  loadRideOn();
  document.getElementById('rides-list').innerHTML=(sharedError?`<div class="card" style="padding:12px 16px;margin-bottom:16px;border-color:rgba(251,191,36,0.3);color:#FBBF24;font-size:13px">⚠️ ${esc(sharedError)}</div>`:'')+allRides.map(ride=>{
    const all=rsvps[ride.id]||[];const max=parseInt(ride.max)||25;const att=all.slice(0,max),wait=all.slice(max);const left=max-att.length;const rid=esc(ride.id);const pct=Math.min(att.length/max*100,100);
    return`<div class="card" style="padding:20px;margin-bottom:16px">
      <div style="display:flex;justify-content:space-between;gap:12px;margin-bottom:10px;flex-wrap:wrap">
        <div style="flex:1">
          <div style="display:flex;gap:6px;margin-bottom:6px;flex-wrap:wrap">
            <span style="font-size:10px;font-weight:700;background:rgba(255,255,255,0.06);color:#9ca3af;border:1px solid rgba(255,255,255,0.1);padding:1px 8px;border-radius:99px">${esc(ride.cat)}</span>
            ${left<=0?'<span style="font-size:10px;font-weight:700;background:rgba(239,68,68,0.12);color:#f87171;border:1px solid rgba(239,68,68,0.25);padding:1px 8px;border-radius:99px">Full</span>':''}
            ${left>0&&left<=4?'<span style="font-size:10px;font-weight:700;background:rgba(251,191,36,0.12);color:#fbbf24;border:1px solid rgba(251,191,36,0.25);padding:1px 8px;border-radius:99px">Almost Full</span>':''}
          </div>
          <div style="font-size:15px;font-weight:700">${esc(ride.title)}${ride.source==='sheet'?'<span style="font-size:9px;font-weight:700;background:rgba(var(--accent-rgb),0.12);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.25);padding:1px 6px;border-radius:4px;margin-left:8px">SHEET</span>':''}</div>
          <div style="font-size:12px;color:#8b95a5;margin-top:4px">${esc(ride.desc)}</div>
        </div>
        <div style="text-align:right;flex-shrink:0">
          <div style="font-size:13px;font-weight:700">${new Date(ride.date+'T00:00:00').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'})}</div>
          <div style="font-size:11px;color:#8b95a5;margin-top:2px">${esc(ride.time)}</div>
          ${safeUrl(ride.link)?`<a href="${safeUrl(ride.link)}" target="_blank" rel="noopener" style="font-size:11px;color:var(--accent);display:block;margin-top:4px">Zwift Event →</a>`:''}
          ${(role==='admin'||role==='mod')?`<div style="margin-top:6px">${waBtn('ride-'+ride.id,waRideText(ride,att.length,max),'Share')}</div>`:''}
          <a href="/api/public/ride/ics?id=${encodeURIComponent(ride.id)}" style="font-size:11px;color:var(--accent);display:block;margin-top:4px">📅 Add to my calendar</a>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:12px;margin-bottom:10px;font-size:11px;color:#8b95a5">
        <span>📍 ${esc(ride.route)}</span><span>📏 ${esc(ride.dist)}</span><span data-pace="${esc(ride.pace)}">⚡ ${esc(ride.pace)}</span><span>👥 ${att.length}/${max}${wait.length?` · ⏳ ${wait.length} waiting`:''}</span>
      </div>
      <div style="height:3px;background:rgba(255,255,255,0.07);border-radius:2px;margin-bottom:10px">
        <div style="width:${pct}%;height:100%;background:${pct>85?'#F87171':'var(--accent)'};border-radius:2px"></div>
      </div>
      ${(att.length||wait.length)?`<div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:10px">${att.slice(0,8).map(r=>`<button data-ride="${rid}" data-name="${esc(r.name)}" onclick="cancelRsvp(this.dataset.ride,this.dataset.name)" title="Click to cancel" style="font-size:11px;background:rgba(255,255,255,0.05);color:#9ca3af;border:1px solid rgba(255,255,255,0.08);padding:2px 10px;border-radius:99px">${esc(r.name)}</button>`).join('')}${att.length>8?`<span style="font-size:11px;color:#9aa3b2;align-self:center">+${att.length-8} more</span>`:''}${wait.map((r,i)=>`<button data-ride="${rid}" data-name="${esc(r.name)}" onclick="cancelRsvp(this.dataset.ride,this.dataset.name)" title="On the waitlist, place ${i+1}. Click to cancel" style="font-size:11px;background:rgba(251,191,36,0.08);color:#fbbf24;border:1px solid rgba(251,191,36,0.25);padding:2px 10px;border-radius:99px">⏳ ${i+1}. ${esc(r.name)}</button>`).join('')}</div>`:''}
      ${role==='member'&&memberRider&&att.concat(wait).some(r=>String(r.name).toLowerCase()===String(memberRider.name||'').toLowerCase())&&!att.concat(wait).some(r=>/\(\+1 (.+)\)$/.exec(r.name)&&/\(\+1 (.+)\)$/.exec(r.name)[1].toLowerCase()===String(memberRider.name||'').toLowerCase())?`<button data-ride="${rid}" onclick="bringFriend(this.dataset.ride)" style="margin-bottom:8px;padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:8px;cursor:pointer">➕ Bring a friend</button>`:''}
      ${String(rsvpId)===String(ride.id)?
        `<div style="display:flex;gap:8px;flex-wrap:wrap">
          ${role==='member'&&memberRider?`<input id="rsvp-${rid}" type="hidden" value="${esc(memberRider.name||'')}"/>
          <button data-ride="${rid}" onclick="confirmRsvp(this.dataset.ride)" style="flex:1;padding:9px 18px;background:#06b6d4;color:#000;font-weight:700;border-radius:8px;border:none;font-size:13px">RSVP as ${esc(memberRider.name||'me')}</button>`:`<input id="rsvp-${rid}" data-ride="${rid}" class="inp" list="rsvp-people" placeholder="${role==='admin'||role==='mod'?'Search a club rider by name':'Your name'}" style="flex:1;min-width:150px;border-color:rgba(var(--accent-rgb),0.4)" onkeydown="if(event.key==='Enter')confirmRsvp(this.dataset.ride)"/>
          ${role==='admin'||role==='mod'?`<datalist id="rsvp-people">${(riders||[]).slice(0,3000).map(r=>`<option value="${esc(r.name)}"></option>`).join('')}</datalist>`:''}
          <button data-ride="${rid}" onclick="confirmRsvp(this.dataset.ride)" style="padding:9px 18px;background:#06b6d4;color:#000;font-weight:700;border-radius:8px;border:none;font-size:13px">Confirm</button>`}
          <button onclick="rsvpId=null;renderRides()" style="padding:9px 12px;background:rgba(255,255,255,0.05);color:#9ca3af;border:1px solid rgba(255,255,255,0.1);border-radius:8px">×</button>
        </div>`:
        ride.source==='sheet'&&safeUrl(ride.link)
          ? `<a href="${safeUrl(ride.link)}" target="_blank" rel="noopener" style="display:block;width:100%;padding:9px;border-radius:8px;font-weight:700;font-size:13px;background:rgba(var(--accent-rgb),0.1);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.2);text-align:center;text-decoration:none">View on Zwift →</a>`
          : `<button data-ride="${rid}" onclick="rsvpId=this.dataset.ride;renderRides()" style="width:100%;padding:9px;border-radius:8px;font-weight:700;font-size:13px;background:${left<=0?'rgba(255,255,255,0.04)':'rgba(var(--accent-rgb),0.1)'};color:${left<=0?'#8b95a5':'var(--accent)'};border:1px solid ${left<=0?'rgba(255,255,255,0.06)':'rgba(var(--accent-rgb),0.2)'}">${left<=0?'Join Waitlist':'RSVP →'}</button>`}
    </div>`;
  }).join('')+(pastRides.length?`<details class="card" style="padding:10px 16px;margin-bottom:16px"><summary style="cursor:pointer;font-size:13px;font-weight:700">Past rides (${pastRides.length})</summary>${pastRides.slice(0,30).map(r=>`<div style="display:flex;justify-content:space-between;gap:10px;font-size:13px;padding:5px 0;border-top:1px solid rgba(255,255,255,0.05)"><span>${esc(r.title)}</span><span style="color:#9ca3af;white-space:nowrap">${esc(new Date(r.date+'T00:00:00').toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}))} · 👥 ${(rsvps[r.id]||[]).length}</span></div>`).join('')}</details>`:'');
}
async function ridesExport(){
  let res,d; try{ res=await fetch('/api/rides/export',{headers:tttHeaders()}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob(['﻿'+d.csv],{type:'text/csv;charset=utf-8'})); a.download=d.filename; document.body.appendChild(a); a.click(); a.remove();
}
// 1-based place on a ride's waitlist for any of these lower-case names, or 0 when going. The first `max` RSVPs are going; later ones wait.
function waitPlace(r,names){const all=rsvps[r.id]||[],max=parseInt(r.max)||25;const i=all.slice(max).findIndex(x=>names.includes(x.name.toLowerCase()));return i<0?0:i+1;}
function renderMyRides(){
  const el=document.getElementById('my-rides'); if(!el) return;
  const names=[(memberRider&&memberRider.name)||'', (function(){ try{ return sessionStorage.getItem('memberName')||''; }catch(e){ return ''; } })()].map(x=>x.toLowerCase()).filter(Boolean); if(!names.length){ el.innerHTML=''; return; }
  const today=new Date().toISOString().slice(0,10);
  const mine=rides.filter(r=>(rsvps[r.id]||[]).some(x=>names.includes(x.name.toLowerCase()))).sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  const next=mine.filter(r=>r.date>=today), past=mine.length-next.length;
  el.innerHTML=`<div class="card" style="padding:16px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:10px">🚴 My rides</div>
    ${next.length?next.map(r=>`<div style="display:flex;gap:10px;align-items:center;font-size:13px;padding:4px 0;border-top:1px solid rgba(255,255,255,0.05)"><div style="flex:1"><b>${esc(r.title)}</b> <span style="color:#9ca3af">· ${esc(new Date(r.date+'T00:00:00').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'}))}${r.time?' · '+esc(r.time):''}</span>${waitPlace(r,names)?` <span style="font-size:11px;color:#fbbf24">⏳ #${waitPlace(r,names)} on the waitlist</span>`:''}</div>${safeUrl(r.link)?`<a href="${safeUrl(r.link)}" target="_blank" rel="noopener" style="font-size:11px;color:var(--accent)">Zwift event →</a>`:''}</div>`).join(''):'<div style="font-size:13px;color:#9ca3af">You have no rides coming up. <a href="#" onclick="showTab(\'rides\',[...document.querySelectorAll(\'#main-nav .navbtn\')].find(b=>/Social Rides/.test(b.textContent)));return false" style="color:var(--accent)">Find a ride →</a></div>'}
    ${past?`<div style="font-size:11px;color:#8b95a5;margin-top:8px">${past} earlier ride${past===1?'':'s'} you RSVP'd to.</div>`:''}</div>`;
}
function confirmRsvp(id){
  const name=(document.getElementById('rsvp-'+id)||{value:''}).value.trim();
  if(!name)return;
  const cur=rsvps[id]||[];
  if(cur.find(r=>r.name.toLowerCase()===name.toLowerCase())){alert("Already RSVP'd!");return;}
  const ride=(rides||[]).find(x=>String(x.id)===String(id)),wasFull=cur.length>=((ride&&parseInt(ride.max))||25);
  const hit=(role==='admin'||role==='mod')?(riders||[]).filter(r=>String(r.name).toLowerCase()===name.toLowerCase()):[],zwid=hit.length===1?String(hit[0].id||hit[0].zwid||''):'';
  sharedWrite('/api/rsvps',{rideId:id,name,zwid}).then(ok=>{if(ok){try{localStorage.setItem('cg:started:ride','1');}catch(e){}rsvpId=null;renderRides();if(wasFull)setTimeout(()=>alert("This ride is full, so you're on the waitlist. If someone cancels you move up automatically and the club channel will say so."),50);}});
}
function cancelRsvp(id,name){
  const m=/\(\+1 (.+)\)$/.exec(name);
  if(m){ // a friend brought along: only their member (or staff) can take them off
    const me=(memberRider&&memberRider.name)||'', friend=name.replace(/ \(\+1 .+\)$/,'');
    if(role==='member'&&me&&m[1].toLowerCase()===me.toLowerCase()) sharedWrite('/api/rsvps/guest/remove',{rideId:id}).then(ok=>{ if(ok) undoToast(friend+' taken off the ride.',()=>sharedWrite('/api/rsvps/guest',{rideId:id,guest:friend})); });
    else alert(`${name} is coming with ${m[1]}. Ask them to change it.`);
    return;
  }
  // No "are you sure": it happens at once and a toast offers Undo for a few seconds (the Gmail way). Undo puts the rider back; if their place was taken meanwhile they join the waitlist.
  sharedWrite('/api/rsvps/cancel',{rideId:id,name}).then(ok=>{ if(ok) undoToast(name+' is off the ride.',()=>sharedWrite('/api/rsvps',{rideId:id,name,zwid:''})); });
}
function bringFriend(id){
  const g=(prompt("Your friend's name (they ride as your +1):")||'').trim(); if(!g)return;
  sharedWrite('/api/rsvps/guest',{rideId:id,guest:g});
}
function createRide(){
  const title=(document.getElementById('nr-title')||{value:''}).value.trim();
  const date=(document.getElementById('nr-date')||{value:''}).value;
  if(!title||!date){alert('Title and date required.');return;}
  const ride={title,date,
    time:(document.getElementById('nr-time')||{value:''}).value,
    route:(document.getElementById('nr-route')||{value:''}).value,
    dist:(document.getElementById('nr-dist')||{value:''}).value,
    pace:(document.getElementById('nr-pace')||{value:''}).value,
    desc:(document.getElementById('nr-desc')||{value:''}).value,
    link:(document.getElementById('nr-link')||{value:''}).value,
    max:parseInt((document.getElementById('nr-max')||{value:'25'}).value)||25,
    cat:(document.getElementById('nr-cat')||{value:'All'}).value,
  };
  sharedWrite('/api/rides',ride).then(ok=>{if(ok)document.getElementById('newRideModal').style.display='none';});
}

// ── My Profile ─────────────────────────────────────────────
function renderProfile(){
  if(!memberRider){document.getElementById('profile-content').innerHTML='<div style="color:#8b95a5;padding:40px;text-align:center">No rider data loaded. Please log in as a member.</div>';return;}
  const r=memberRider;
  const raw=r.raw;
  const ph=raw?.phenotype?.scores||{};
  const pow=raw?.power||{};
  const hcp=raw?.handicaps?.profile||{};
  const phItems=[['Climber',ph.climber||0,'#10B981'],['Pursuiter',ph.pursuiter||0,'#3B82F6'],['Time Trialist',ph.tt||0,'#A78BFA'],['Puncheur',ph.puncheur||0,'#F59E0B'],['Sprinter',ph.sprinter||0,'#F87171']];
  const powItems=[['5s',pow.wkg5||0],['15s',pow.wkg15||0],['30s',pow.wkg30||0],['1min',pow.wkg60||0],['5min',pow.wkg300||0],['20min',pow.wkg1200||0]];
  const maxPow=Math.max(...powItems.map(x=>x[1]),1);
  const hcpItems=[['Flat',hcp.flat||0,'#3B82F6'],['Rolling',hcp.rolling||0,'#10B981'],['Hilly',hcp.hilly||0,'#F59E0B'],['Mountainous',hcp.mountainous||0,'#F87171']];
  const zraC=ZRA_COLOR[r.zraCat]||'#9ca3af';

  document.getElementById('profile-content').innerHTML=`
    <div style="display:flex;align-items:center;gap:20px;margin-bottom:28px;flex-wrap:wrap">
      <div style="width:64px;height:64px;border-radius:50%;background:linear-gradient(135deg,rgba(var(--accent-rgb),0.13),#0080FF22);border:2px solid rgba(var(--accent-rgb),0.4);display:flex;align-items:center;justify-content:center;font-size:28px">${toFlag(r.cc)}</div>
      <div>
        <div style="font-size:22px;font-weight:900">${esc(r.name)}</div>
        <div style="font-size:13px;color:#9ca3af;margin-top:4px">Zwift ID <b style="color:#e5e7eb;font-family:monospace">${esc(String(r.id))}</b> · 🕒 Time zone <b style="color:#e5e7eb">${esc(tzPref==='device'?'my device ('+tzZone()+')':tzZone())}</b> <button type="button" onclick="openTz()" style="margin-left:4px;padding:2px 10px;border-radius:6px;border:1px solid rgba(255,255,255,.2);background:none;color:var(--accent);cursor:pointer;font-size:12px">Change</button></div>
        <div style="display:flex;align-items:center;gap:10px;margin-top:6px;flex-wrap:wrap">
          ${catB(r.cat)}
          ${r.zraCat?`<span style="font-size:12px;color:${zraC};font-weight:700;background:${zraC}18;border:1px solid ${zraC}44;padding:2px 10px;border-radius:4px">${r.zraCat}</span>`:''}
          ${r.ph?`<span style="font-size:12px;color:#8b95a5">${PH_EMOJI[r.ph]||'⭐'} ${r.ph}</span>`:''}
          <span style="font-size:12px;font-family:monospace;color:var(--accent);font-weight:700">vELO ${r.velo}</span>
        </div>
        <div style="margin-top:6px;font-size:12px;color:#8b95a5">Membership: ${esc(r.tier==='full'?'Full':'Associate')} · ${esc(r.status||'active')}${sessionStorage.getItem('sso')?' · <span style="color:#10B981">✓ signed in with cryogen.team</span>':''}</div>
      </div>
    </div>

    <div id="my-season" style="margin-bottom:24px"></div>
    <div id="my-ttt" style="margin-bottom:24px"></div>
    <div id="my-zrl" style="margin-bottom:24px"></div>
    <div id="my-rides" style="margin-bottom:24px"></div>
    <div id="prof-feature" style="margin-bottom:16px"></div>
    <div id="prof-charts" style="margin-bottom:24px"></div>

    <div class="stat4" style="margin-bottom:24px">
      <div class="card" style="padding:16px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:8px">FTP</div><div style="font-size:22px;font-weight:900;color:var(--accent)">${r.ftp}w</div><div style="font-size:11px;color:#8b95a5;margin-top:3px">${r.wkg} w/kg @ 20min</div></div>
      <div class="card" style="padding:16px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:8px">Races</div><div style="font-size:22px;font-weight:900">${r.finishes||'—'}</div><div style="font-size:11px;color:#8b95a5;margin-top:3px">${r.dnfs||0} DNFs</div></div>
      <div class="card" style="padding:16px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#10B981;margin-bottom:8px">Wins</div><div style="display:flex;align-items:center;justify-content:space-between"><div style="font-size:22px;font-weight:900;color:#10B981">${r.wins||0}</div>${window.uiRingSmall?uiRingSmall(r.finishes?r.wins/r.finishes:0,'#10B981','Win rate'):''}</div><div style="font-size:11px;color:#8b95a5;margin-top:3px">${r.finishes?Math.round(r.wins/r.finishes*100):0}% win rate</div></div>
      <div class="card" style="padding:16px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#FBBF24;margin-bottom:8px">Podiums</div><div style="display:flex;align-items:center;justify-content:space-between"><div style="font-size:22px;font-weight:900;color:#FBBF24">${r.podiums||0}</div>${window.uiRingSmall?uiRingSmall(r.finishes?r.podiums/r.finishes:0,'#FBBF24','Podium rate'):''}</div><div style="font-size:11px;color:#8b95a5;margin-top:3px">${r.finishes?Math.round(r.podiums/r.finishes*100):0}% podium rate</div></div>
    </div>

    <div class="grid2" style="margin-bottom:20px">
      <div class="card" style="padding:20px">
        <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:16px">Rider Phenotype Scores</div>
        ${window.uiRadar?uiRadar(phItems):''}
        ${phItems.map(([lbl,val,col])=>`
          <div class="pbar-wrap">
            <div class="pbar-label"><span>${lbl}</span><span style="color:${col};font-weight:700">${val.toFixed(1)}</span></div>
            <div class="pbar"><div class="pbar-fill" style="width:${Math.min(100,Math.round(val/Math.max(...phItems.map(x=>x[1]),1)*100))}%;background:${col}"></div></div>
          </div>`).join('')}
        <div style="margin-top:12px;font-size:11px;color:#9aa3b2">Dominant type: <strong style="color:white">${PH_EMOJI[r.ph]||''} ${r.ph}</strong></div>
      </div>
      <div class="card" style="padding:20px">
        <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:16px">Power Profile (W/kg)</div>
        ${powItems.map(([dur,val])=>`
          <div class="pbar-wrap">
            <div class="pbar-label"><span>${dur}</span><span style="color:var(--accent);font-weight:700">${val.toFixed(2)}</span></div>
            <div class="pbar"><div class="pbar-fill" style="width:${Math.round(val/maxPow*100)}%;background:var(--accent)"></div></div>
          </div>`).join('')}
      </div>
    </div>

    ${raw?`<div class="card" style="padding:20px;margin-bottom:20px">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:16px">Terrain Handicap Profile</div>
      <div style="display:flex;gap:12px;flex-wrap:wrap">
        ${hcpItems.map(([lbl,val,col])=>`<div style="flex:1;min-width:100px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:10px;padding:14px;text-align:center">
          <div style="font-size:10px;color:#8b95a5;text-transform:uppercase;margin-bottom:6px">${lbl}</div>
          <div style="font-size:18px;font-weight:900;color:${val>=0?'#10B981':'#F87171'}">${val>=0?'+':''}${Math.round(val)}</div>
          <div style="font-size:10px;color:#9aa3b2;margin-top:2px">w handicap</div>
        </div>`).join('')}
      </div>
      <div style="font-size:11px;color:#9aa3b2;margin-top:12px">Positive = watts added to your effort on that terrain. Negative = watts removed. Used in handicap races.</div>
    </div>`:''}
    <div class="discord-slot" style="margin-top:16px"></div>
    <div class="push-slot" style="margin-top:16px"></div>
    <div class="cal-slot" style="margin-top:16px"></div>`
  ;
  fillDiscordSlots(); fillCalSlots(); fillPushSlots();
  if(window.uiProfileCharts) uiProfileCharts(document.getElementById('prof-charts'),pow,role==='member');
  if(role==='member'&&window.studioFeatureCard) studioFeatureCard(document.getElementById('prof-feature'));
  loadMySeason();
  loadMyTtt();
  loadMyZrl();
  renderMyRides();
}

// ── ZRL page ───────────────────────────────────────────────
let zrlData=null;
const ZRL_CATS=['A','B','C','D','E'];
function zrlMine(d){
  if(!memberRider) return null;
  const key=String(memberRider.id), nm=(memberRider.name||'').toLowerCase();
  return d.signups.find(x=>x.key===key||x.name.toLowerCase()===nm)||null;
}
function zrlDemandCard(r,round){
  const pct=r.places?Math.min(100,Math.round(r.riders/r.places*100)):0;
  let note,color='#9ca3af';
  if(!r.teams){ note=r.riders?`${r.riders} interested but no team yet. ${Math.max(0,round.rosterSize-r.riders)} more would fill a new team.`:'No team in this time zone yet.'; color=r.riders?'#FBBF24':'#8b95a5'; }
  else if(r.riders<r.places){ note=`${r.places-r.riders} more rider${r.places-r.riders===1?'':'s'} needed to fill the team${r.teams===1?'':'s'}.`; color='#FBBF24'; }
  else { note=r.riders>r.places?`Full, with ${r.riders-r.places} spare.`:'Full.'; color='#10B981'; }
  return `<div class="card" style="padding:14px 16px">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:6px">${esc(r.name)}</div>
    <div style="font-size:22px;font-weight:900;color:var(--accent)">${r.riders} <span style="font-size:12px;font-weight:400;color:#8b95a5">rider${r.riders===1?'':'s'} · ${r.teams} team${r.teams===1?'':'s'}</span></div>
    ${r.places?`<div style="height:6px;background:rgba(255,255,255,0.08);border-radius:3px;margin:8px 0"><div style="height:6px;width:${pct}%;background:${color==='#10B981'?'#10B981':'var(--accent)'};border-radius:3px"></div></div>`:''}
    <div style="font-size:12px;color:${color};margin-top:6px">${esc(note)}</div></div>`;
}
function zrlSignupCard(d){
  const round=d.round, mine=zrlMine(d);
  if(!memberRider) return `<div class="card" style="padding:16px;font-size:13px;color:#9ca3af;margin-bottom:20px">Sign in as a member to sign up for the round.</div>`;
  const status=mine?(mine.in?`<div style="font-size:13px;color:#10B981;margin-bottom:10px">✅ You're signed up for ${esc(mine.regions.map(id=>(round.regions.find(r=>r.id===id)||{name:id}).name).join(' and '))}. You can change anything below.</div>`
    :`<div style="font-size:13px;color:#9ca3af;margin-bottom:10px">You've told us you're not racing this round. Changed your mind? Sign up below.</div>`):'';
  if(!round.open) return `<div class="card" style="padding:16px;margin-bottom:20px"><div style="font-size:13px;color:#f87171">🔒 Sign-ups for this round are closed.</div>${status}</div>`;
  const my=(zrlMy&&zrlMy.signup)||{};
  const regs=new Set(mine&&mine.in?mine.regions:[]);
  const cat=(mine&&mine.cat)||String(memberRider.cat||'').replace('+','');
  const teamsIn=id=>round.teams.filter(t=>t.region===id).map(t=>t.name+(t.slot?' · '+slotLocal(t.slot):''));
  return `<div class="card" style="padding:16px;margin-bottom:20px">
    <div style="font-size:14px;font-weight:700;margin-bottom:10px">${mine&&mine.in?'Update your sign-up':'Sign up for '+esc(round.name)}</div>
    ${status}
    <label class="lbl">Which time zones can you race in? (pick all that work)</label>
    <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px">
      ${round.regions.map(r=>`<label style="font-size:14px;display:flex;gap:8px;align-items:flex-start"><input type="checkbox" class="zrl-region" value="${esc(r.id)}" ${regs.has(r.id)?'checked':''} style="margin-top:3px"/><span><b>${esc(r.name)}</b>${teamsIn(r.id).length?`<span style="display:block;font-size:11px;color:#8b95a5">${esc(teamsIn(r.id).join(' · '))}</span>`:'<span style="display:block;font-size:11px;color:#8b95a5">no team yet: your interest helps us start one</span>'}</span></label>`).join('')}
    </div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px">
      <div><label class="lbl">Your category</label><select id="zrl-cat" class="inp" style="width:auto">${['',...ZRL_CATS].map(c=>`<option ${c===cat?'selected':''}>${c}</option>`).join('')}</select></div>
      ${round.teams.length?`<div style="flex:1;min-width:180px"><label class="lbl">Team you'd like (optional)</label><select id="zrl-pref" class="inp"><option value="">No preference</option>${round.teams.map(t=>`<option value="${esc(t.id)}" ${my.preferred===t.id?'selected':''}>${esc(t.name)}</option>`).join('')}</select></div>
      <div style="flex-basis:100%"><label class="lbl">Also ride for another team? (optional: the staff confirm)</label><div style="display:flex;gap:4px 14px;flex-wrap:wrap;font-size:13px">${round.teams.map(t=>`<label style="display:flex;gap:5px;align-items:center;cursor:pointer"><input type="checkbox" class="zrl-also" value="${esc(t.id)}" ${(my.also||[]).includes(t.id)?'checked':''}/>${esc(t.name.replace(/^CRYO-GEN\s+/,''))}</label>`).join('')}</div></div>`:''}
    </div>
    <label style="font-size:13px;display:block;margin-bottom:10px"><input type="checkbox" id="zrl-captain" ${mine&&mine.captain?'checked':''}/> ⭐ I'm happy to captain a team</label>
    <textarea id="zrl-comments" class="inp" rows="2" maxlength="300" placeholder="Anything captains should know? (only staff can see this)" style="margin-bottom:10px">${mine?esc(mine.comments||''):''}</textarea>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn-cyan" style="width:auto;padding:9px 20px" onclick="zrlSubmit(true)">${mine&&mine.in?'Update':'Sign me up'}</button>
      <button onclick="zrlSubmit(false)" style="padding:9px 14px;background:rgba(255,255,255,0.05);color:#9ca3af;border:1px solid rgba(255,255,255,0.12);border-radius:8px;font-size:13px">I'm not racing this round</button>
      ${mine?`<button onclick="zrlWithdraw()" style="padding:9px 14px;background:rgba(239,68,68,0.1);color:#f87171;border:1px solid rgba(239,68,68,0.25);border-radius:8px;font-size:13px">Withdraw</button>`:''}
    </div></div>`;
}
function zrlPoolTable(d,staff){
  const racing=d.signups.filter(x=>x.in), out=d.signups.length-racing.length;
  const ins=staff?[...racing,...d.signups.filter(x=>!x.in)]:racing;
  if(!ins.length) return `<div class="card" style="padding:14px 16px;font-size:13px;color:#8b95a5">Nobody has signed up yet. ${staff?'Add a rider above, or import the sign-ups below.':'Be the first!'}</div>`;
  const reg=ids=>ids.map(id=>({eu:'EU',am:'AM',ap:'AP'}[id]||id)).join(' · ');
  const me=memberRider?String(memberRider.id):'';
  return `<div class="card" style="overflow-x:auto;margin-bottom:8px"><table style="width:100%;border-collapse:collapse"><thead><tr>
    <th style="padding:8px 10px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5">Rider</th>
    <th style="padding:8px 10px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5">Cat</th>
    <th style="padding:8px 10px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5">Time zones</th>
    ${staff?'<th style="padding:8px 10px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5">Team</th><th style="padding:8px 10px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5">Comments</th>':''}</tr></thead><tbody>
    ${ins.map(x=>`<tr style="border-top:1px solid rgba(255,255,255,0.05);${x.key===me?'background:rgba(var(--accent-rgb),0.08)':''}"><td style="padding:8px 10px;font-size:13px;${x.in?'':'opacity:.55'}">${rn(x.name,x.zwid,x.key)}${x.captain?' ⭐':''}${x.in?'':' <span style="font-size:10px;color:#9ca3af">(not racing)</span>'}${staff?` <button title="Edit this sign-up" data-key="${esc(x.key)}" onclick="zrlEditStart(this.dataset.key)" style="padding:0 6px;margin-left:4px;font-size:12px;background:none;border:1px solid rgba(255,255,255,0.15);border-radius:5px;color:#9ca3af;cursor:pointer">✏️</button>`:''}</td><td style="padding:8px 10px;font-size:13px">${esc(x.cat||'—')}</td><td style="padding:8px 10px;font-size:13px">${esc(reg(x.regions))}</td>${staff?`<td style="padding:6px 10px"><select class="inp" data-key="${esc(x.key)}" onchange="zrlAssign(this.dataset.key,this.value)" style="width:auto;max-width:190px;font-size:12px"><option value="">— no team —</option>${d.round.teams.map(t=>`<option value="${esc(t.id)}" ${(d.assign||{})[x.key]===t.id?'selected':''}>${esc(t.name)}</option>`).join('')}</select></td><td style="padding:8px 10px;font-size:12px;color:#9ca3af">${x.commit==='reserve'?'<b>Reserve</b> · ':''}${esc(x.league||'')}${x.prevTeam&&x.prevTeam!=='stay'?' · was '+esc(x.prevTeam):(x.prevTeam==='stay'?' · stays on previous team':'')}${x.comments?' · '+esc(x.comments):''}</td>`:''}</tr>`).join('')}
    </tbody></table></div><div style="font-size:11px;color:#8b95a5">${racing.length} signed up${out?` · ${out} not racing this round`:''} · ⭐ = happy to captain</div>`;
}
function zrlStaffPanel(d){
  const round=d.round;
  const members={}; (d.signups||[]).forEach(x=>{ if(x.in&&x.zwid) ((d.placements||{})[x.key]||[]).forEach(t=>(members[t]=members[t]||[]).push(x)); });
  const capSelect=t=>{
    const r=[...(members[t.id]||[])].sort((p,q)=>(q.captain-p.captain)||p.name.localeCompare(q.name));
    const has=r.some(x=>x.zwid===t.captain);
    return `<select class="inp zt-cap" style="width:200px;max-width:100%"><option value="">— no captain —</option>${t.captain&&!has?`<option value="${esc(t.captain)}" selected>${esc(t.captainName||t.captain)} (not on this team)</option>`:''}${r.map(x=>`<option value="${esc(x.zwid)}" ${x.zwid===t.captain?'selected':''}>${x.captain?'⭐ ':''}${esc(x.name)}</option>`).join('')}</select>`;
  };
  const teamRow=t=>`<div class="zt-row" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;align-items:flex-start">
      <div style="flex:2;min-width:150px"><input class="inp zt-name" maxlength="40" placeholder="Team name" value="${esc(t.name||'')}" style="width:100%"/>
        <div style="font-size:10px;color:#8b95a5;margin-top:2px">${esc([t.league,t.division,t.grade].filter(Boolean).join(' · '))}</div></div>
      <select class="inp zt-region" style="width:auto">${(round?round.regions:[]).map(r=>`<option value="${esc(r.id)}" ${t.region===r.id?'selected':''}>${esc(r.name)}</option>`).join('')}</select>
      <input class="inp zt-slot" list="zrl-slots" maxlength="40" placeholder="Race time, e.g. Tue 19:00 UTC" value="${esc(t.slot||'')}" style="flex:1;min-width:150px"/>
      ${capSelect(t)}
      <button onclick="this.closest('.zt-row').remove()" style="padding:4px 10px;background:rgba(239,68,68,0.1);color:#f87171;border:1px solid rgba(239,68,68,0.25);border-radius:6px;font-size:11px">Remove</button></div>`;
  const label=x=>`<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 8px">${x}</div>`;
  const start=`<div class="card" style="padding:14px 16px;margin-top:16px">${label('Start a new round (staff)')}
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <input id="zrl-new-name" class="inp" maxlength="60" placeholder="e.g. Round 2 · Team Tempo" style="flex:2;min-width:180px"/>
        <div><label class="lbl">First race</label><input id="zrl-new-start" type="date" class="inp" style="width:auto"/></div>
        <div><label class="lbl">Sign-ups close</label><input id="zrl-new-closes" type="date" class="inp" style="width:auto"/></div>
        <button class="btn-cyan" style="width:auto;padding:8px 16px;align-self:flex-end" onclick="zrlStartRound()">Start round</button></div>
      ${round?`<label style="display:flex;gap:8px;align-items:flex-start;margin-top:10px;font-size:13px;cursor:pointer"><input type="checkbox" id="zrl-new-carry" checked style="margin-top:3px"/><span><b>Carry over the riders</b> who are in and on a team (${(d.signups||[]).filter(x=>x.in&&(d.assign||{})[x.key]).length} of them), each staying on their team, and captains who are still on their team. Riders can still change their sign-up.</span></label>`:''}
      <div style="font-size:11px;color:#9aa3b2;margin-top:8px">The current round is archived and the club channel is told sign-ups are open. Teams always carry over; race times are recalculated from each league colour for the new dates, and captains are cleared unless the riders carry over.</div></div>`;
  if(!round) return start;
  return `<div class="card" style="padding:14px 16px;margin-top:16px">${label('Round (staff)')}
      <div style="font-size:13px;margin-bottom:10px">Sign-ups are <b>${round.open?'open':'closed'}</b>${round.closesAt?' · close '+esc(new Date(round.closesAt).toLocaleString('en-GB',{timeZone:tzZone(),weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))+' '+tzLabel()+' (automatic)':''}
        <button onclick="zrlSetOpen(${!round.open})" style="margin-left:8px;padding:4px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px">${round.open?'Close now':'Reopen'}</button></div>
      <details style="margin-bottom:10px"><summary style="font-size:12px;color:#9ca3af;cursor:pointer">Edit the round's name and dates</summary>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
          <input id="zrl-ed-name" class="inp" maxlength="60" value="${esc(round.name)}" style="flex:2;min-width:180px"/>
          <div><label class="lbl">First race</label><input id="zrl-ed-start" type="date" class="inp" value="${esc(round.start)}" style="width:auto"/></div>
          <div><label class="lbl">Sign-ups close</label><input id="zrl-ed-closes" type="date" class="inp" value="${round.closesAt?esc(new Date(round.closesAt).toLocaleDateString('en-CA',{timeZone:'Europe/London'})):''}" style="width:auto"/></div>
          <div><label class="lbl">Races</label><input id="zrl-ed-weeks" type="number" min="1" max="12" class="inp" value="${esc(round.weeks)}" style="width:70px"/></div>
          <button class="btn-cyan" style="width:auto;padding:8px 16px;align-self:flex-end" onclick="zrlEditRound()">Save</button></div>
        <div style="font-size:11px;color:#9aa3b2;margin-top:6px">Changes the name and dates only. Sign-ups and teams stay, and nothing is posted to Discord.</div></details>
      <div style="font-size:13px;margin-bottom:10px">Rosters are <b>${round.published?'published':'not published'}</b> <span style="color:#8b95a5">${round.published?'(riders can see their team)':'(only staff and captains see teams)'}</span>
        <button onclick="zrlPublish(${!round.published})" style="margin-left:8px;padding:4px 12px;font-size:12px;background:${round.published?'rgba(255,255,255,0.05)':'rgba(16,185,129,0.12)'};color:${round.published?'#e5e7eb':'#10B981'};border:1px solid ${round.published?'rgba(255,255,255,0.15)':'rgba(16,185,129,0.3)'};border-radius:6px">${round.published?'🙈 Unpublish':'📣 Publish rosters'}</button></div>
      <details><summary style="font-size:12px;color:#9ca3af;cursor:pointer;margin-bottom:8px">Edit teams one by one (${round.teams.length}): names, time zones, race times, captains</summary>
      <datalist id="zrl-slots">${[...new Set(round.teams.map(t=>t.slot).filter(Boolean))].map(v=>`<option value="${esc(v)}"></option>`).join('')}</datalist>
      <div id="zrl-teams">${round.teams.map(teamRow).join('')}</div>
      <div style="display:flex;gap:8px;margin-top:6px"><button onclick="zrlAddTeam()" style="padding:6px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px">+ Add team</button><button class="btn-cyan" style="width:auto;padding:6px 16px;font-size:12px" onclick="zrlSaveTeams()">Save teams</button></div>
      <div style="font-size:11px;color:#9aa3b2;margin-top:8px">Captains are chosen from each team's own riders (⭐ = happy to captain; a starred rider is picked automatically). Race times are easier to set for a whole league in the Race times card.</div></details></div>${start}`;
}
let zrlPreview=null;
function zrlImportCard(d){
  const lbl='<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 8px">Import teams and riders from the sheet (staff)</div>';
  const btn='padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px';
  let body=`<input id="zrl-imp-sheet" class="inp" maxlength="300" placeholder="Google Sheet link (leave blank for the club sheet)" value="${esc(zrlPreview?zrlPreview.sheet:zrlSheetLink())}" style="width:100%;margin-bottom:8px"/><div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><input id="zrl-imp-tab" class="inp" maxlength="60" placeholder="Tab name, e.g. Roster Dashboard" value="${esc(zrlPreview?zrlPreview.tab:'')}" style="flex:1;min-width:160px"/><button onclick="zrlImportPreview()" style="${btn}">Preview</button></div>`;
  if(zrlPreview){
    const regs=d.round.regions, p=zrlPreview, unset=p.teams.filter(t=>!t.region).length;
    body+=`<div style="font-size:12px;color:#9ca3af;margin:10px 0 6px">${p.teams.length} teams, ${p.teams.reduce((n,t)=>n+t.riders.length,0)} riders. Confirming replaces the current teams and rosters (riders keep their own sign-ups).${unset?` <b>${unset}</b> teams need a time zone.`:''}</div>
      ${zrlLeagueRows(p,regs,btn)}
      <div style="max-height:320px;overflow:auto">${p.teams.map(t=>`<div style="display:flex;gap:8px;align-items:center;padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.06);font-size:12px">
        <div style="flex:1;min-width:0"><b>${esc(t.name)}</b> <span style="color:#8b95a5">${esc([t.division,t.grade].filter(Boolean).join(' · '))}</span></div>
        <span style="color:#9ca3af">${t.riders.length} riders</span>
        <select class="inp zrl-imp-region" data-team="${esc(t.id)}" style="width:auto"><option value="">Pick…</option>${regs.map(r=>`<option value="${esc(r.id)}" ${t.region===r.id?'selected':''}>${esc(r.name)}</option>`).join('')}</select></div>`).join('')}</div>
      ${p.warnings.length?`<details style="margin-top:8px;font-size:12px;color:#fbbf24"><summary>${p.warnings.length} things to check</summary><ul style="margin:6px 0 0 18px">${p.warnings.map(w=>`<li>${esc(w)}</li>`).join('')}</ul></details>`:''}
      <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn-cyan" style="width:auto;padding:6px 16px;font-size:12px" onclick="zrlImportApply()">Import (replaces teams and rosters)</button>
        <button onclick="zrlImportRefresh()" style="${btn}">Only update league, division and grade</button></div>`;
  }
  return `<div class="card" style="padding:14px 16px;margin-top:16px">${lbl}${body}<div style="font-size:11px;color:#9aa3b2;margin-top:8px">Reads the team board tab of the club Google Sheet. Nothing changes until you press Import.</div></div>`;
}
function zrlLeagueRows(p,regs,btn){
  const groups=[...new Set(p.teams.map(t=>t.hint||''))];
  if(groups.length<2&&!groups.some(g=>g)) return '';
  return `<div style="margin:8px 0;font-size:12px"><div style="color:#9ca3af;margin-bottom:4px">Time zone for each league on the board (sets all its teams at once):</div>${groups.map(g=>{
    const ts=p.teams.filter(t=>(t.hint||'')===g), rs=[...new Set(ts.map(t=>t.region))], cur=rs.length===1?rs[0]:'';
    return `<div style="display:flex;gap:8px;align-items:center;padding:2px 0"><span style="flex:1">${esc(g||'(no label)')} <span style="color:#8b95a5">· ${ts.length} team${ts.length===1?'':'s'}</span></span>
      <select class="inp" data-hint="${esc(g)}" onchange="zrlImportLeague(this)" style="width:auto"><option value="">Pick…</option>${regs.map(r=>`<option value="${esc(r.id)}" ${cur===r.id?'selected':''}>${esc(r.name)}</option>`).join('')}</select></div>`;}).join('')}</div>`;
}
function zrlImportLeague(sel){ zrlPickRegions(); zrlPreview.teams.forEach(t=>{ if((t.hint||'')===sel.dataset.hint) t.region=sel.value; }); renderZrl2(); }
let zrlSuPreview=null;
function zrlSheetLink(){ try{ return localStorage.getItem('cg_zrl_sheet')||''; }catch(e){ return ''; } }
function zrlRememberSheet(v){ try{ localStorage.setItem('cg_zrl_sheet',v||''); }catch(e){} }
function zrlSignupImportCard(d){
  const btn='padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px';
  const lbl='<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 8px">Import sign-ups from the form responses (staff)</div>';
  const p=zrlSuPreview;
  let body=`<input id="zrl-su-sheet" class="inp" maxlength="300" placeholder="Google Sheet link (leave blank for the club sheet)" value="${esc(p?p.sheet:zrlSheetLink())}" style="width:100%;margin-bottom:8px"/>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><input id="zrl-su-tab" class="inp" maxlength="60" placeholder="Tab name, e.g. Form responses" value="${esc(p?p.tab:'')}" style="flex:1;min-width:160px"/><button onclick="zrlSignupPreview()" style="${btn}">Preview</button></div>`;
  if(p){
    const s=p.summary, rn=Object.fromEntries(d.round.regions.map(r=>[r.id,r.name]));
    body+=`<div style="font-size:12px;color:#9ca3af;margin:10px 0 6px"><b>${s.riders}</b> riders · ${Object.entries(s.regions).map(([k,v])=>`${esc(rn[k]||k)} ${v}`).join(' · ')} · ${s.captains} happy to captain · ${s.reserves} reserves${s.noId?` · <span style="color:#fbbf24">${s.noId} without a Zwift ID</span>`:''}${s.keptOwn?` · ${s.keptOwn} already signed up here (kept as they are)`:''}</div>
      <div style="font-size:12px;color:#8b95a5;margin-bottom:6px">A rider counts in every time zone they listed (primary and backup). The latest answer is used when someone submitted twice.</div>
      ${p.warnings.length?`<details style="margin-bottom:8px;font-size:12px;color:#fbbf24"><summary>${p.warnings.length} things to check</summary><ul style="margin:6px 0 0 18px">${p.warnings.map(w=>`<li>${esc(w)}</li>`).join('')}</ul></details>`:''}
      <button class="btn-cyan" style="width:auto;padding:6px 16px;font-size:12px" onclick="zrlSignupApply()">Import ${s.riders} sign-ups</button>`;
  }
  return `<div class="card" style="padding:14px 16px;margin-top:16px">${lbl}${body}<div style="font-size:11px;color:#9aa3b2;margin-top:8px">Riders who signed up on this page themselves are never overwritten. Nothing changes until you press Import.</div></div>`;
}
async function zrlSignupPreview(){
  const tab=document.getElementById('zrl-su-tab').value.trim(), sheet=document.getElementById('zrl-su-sheet').value.trim();
  if(!tab){ alert('Enter the tab name.'); return; }
  let res,d; try{ res=await fetch('/api/zrl/import-signups',{method:'POST',headers:tttHeaders(),body:JSON.stringify({tab,sheet})}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  zrlRememberSheet(sheet); zrlSuPreview={...d.preview,sheet}; renderZrl2();
}
async function zrlSignupApply(){
  if(!confirm('Import '+zrlSuPreview.summary.riders+' sign-ups into this round?')) return;
  if(await zrlPost('/api/zrl/import-signups',{ tab:zrlSuPreview.tab, sheet:zrlSuPreview.sheet, apply:true })) zrlSuPreview=null;
}
let zrlPlan=null;
function zrlAutoCard(d){
  if(!d.round||!d.round.teams.length) return '';
  const btn='padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px';
  const free=d.signups.filter(x=>x.in&&!(d.assign||{})[x.key]).length;
  const lbl='<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 8px">Put riders on teams (staff)</div>';
  let body=`<div style="font-size:13px;margin-bottom:8px"><b>${free}</b> rider${free===1?'':'s'} racing this round ${free===1?'has':'have'} no team yet.</div><button onclick="zrlAutoPreview()" style="${btn}" ${free?'':'disabled'}>Suggest teams</button>`;
  if(zrlPlan){
    const p=zrlPlan, byTeam={}; p.moves.forEach(m=>(byTeam[m.team]=byTeam[m.team]||[]).push(m));
    body+=`<div style="font-size:12px;color:#9ca3af;margin:10px 0 6px"><b>${p.moves.length}</b> placed${p.unplaced.length?`, <span style="color:#fbbf24"><b>${p.unplaced.length}</b> could not be placed</span>`:''}. Nothing is moved until you press Apply.</div>
      <div style="max-height:320px;overflow:auto">${p.teams.filter(t=>byTeam[t.id]).map(t=>`<div style="padding:5px 0;border-bottom:1px solid rgba(255,255,255,0.06);font-size:12px"><b>${esc(t.name)}</b> <span style="color:#8b95a5">${esc([t.division,t.grade].filter(Boolean).join(' · '))} · ${t.before} → ${t.after}/10</span>
        <div style="color:#9ca3af;margin-top:2px">${byTeam[t.id].map(m=>rn(m.name,'',m.key)+(m.cat?' ('+esc(m.cat)+')':'')+(m.captain?' ⭐ captain':'')).join(', ')}</div></div>`).join('')}</div>
      ${p.unplaced.length?`<div style="margin-top:8px;font-size:12px;color:#fbbf24">Not placed:<ul style="margin:4px 0 0 18px" data-filterable>${p.unplaced.map(u=>`<li>${rn(u.name,'',u.key)}${u.cat?' ('+esc(u.cat)+')':''}: ${esc(u.reason)}</li>`).join('')}</ul></div>`:''}
      <div style="margin-top:10px"><button class="btn-cyan" style="width:auto;padding:6px 16px;font-size:12px" onclick="zrlAutoApply()">Apply ${p.moves.length} placements</button></div>`;
  }
  return `<div class="card" style="padding:14px 16px;margin-top:16px">${lbl}${body}<div style="font-size:11px;color:#9aa3b2;margin-top:8px">Riders go to a team in their time zone with a free place and a suitable category: full-season riders and those who named a team first. You can move anyone afterwards from the Team column in the list above.</div></div>`;
}
async function zrlAutoPreview(){
  let res,d; try{ res=await fetch('/api/zrl/auto-assign',{method:'POST',headers:tttHeaders(),body:JSON.stringify({})}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  zrlPlan=d.plan; renderZrl2();
}
async function zrlAutoApply(){
  if(!confirm('Place '+zrlPlan.moves.length+' riders on teams?')) return;
  if(await zrlPost('/api/zrl/auto-assign',{apply:true})) zrlPlan=null;
}
function zrlAssign(key,team){ zrlPlan=null; zrlPost('/api/zrl/assign',{key,team}); }
function zrlAssignAdd(key,team){ if(team){ zrlPlan=null; zrlPost('/api/zrl/assign',{key,team,add:true}); } }
function zrlAssignRemove(key,team){ zrlPlan=null; zrlPost('/api/zrl/assign',{key,team,remove:true}); }
// A rider can ride for several teams: one chip per team with a cross, a menu to add another, and any teams they asked for that are not placed yet.
function zrlTeamCell(x,r,d){
  const short=t=>esc(t.name.replace(/^CRYO-GEN\s+/,'')), on=((d.placements||{})[x.key])||[];
  const chip=id=>{ const t=r.teams.find(tt=>tt.id===id); return t?`<span style="display:inline-flex;gap:4px;align-items:center;padding:2px 8px;margin:0 4px 4px 0;border-radius:99px;background:rgba(var(--accent-rgb),0.1);color:var(--accent);font-size:12px">${short(t)}<button data-key="${esc(x.key)}" data-team="${esc(id)}" onclick="zrlAssignRemove(this.dataset.key,this.dataset.team)" title="Take off this team" style="background:none;border:none;color:var(--accent);cursor:pointer;padding:0">×</button></span>`:''; };
  const free=r.teams.filter(t=>!on.includes(t.id)), fill=zrlFill(d), size=r.rosterSize;
  const short2=t=>short(t)+' ('+(fill[t.id]||0)+'/'+size+')';
  const asks=(x.also||[]).filter(id=>!on.includes(id)).map(id=>r.teams.find(t=>t.id===id)).filter(Boolean);
  return `${on.map(chip).join('')}<select class="inp" data-key="${esc(x.key)}" onchange="${on.length?'zrlAssignAdd':'zrlAssign'}(this.dataset.key,this.value)" style="width:auto;max-width:190px;font-size:12px"><option value="">${on.length?'+ add a team':'— no team —'}</option>${free.map(t=>`<option value="${esc(t.id)}" ${(fill[t.id]||0)>=size?'disabled':''}>${short2(t)}${(fill[t.id]||0)>=size?' full':''}</option>`).join('')}</select>${asks.map(t=>`<div style="font-size:11px;color:#FBBF24;margin-top:3px">asks for ${short(t)} ${(fill[t.id]||0)>=size?'(full)':`<button data-key="${esc(x.key)}" data-team="${esc(t.id)}" onclick="zrlAssignAdd(this.dataset.key,this.dataset.team)" style="background:none;border:none;color:#10B981;cursor:pointer;font-size:11px">✚ add</button>`}</div>`).join('')}`;
}
let zrlExport=null, zrlCopyId=0;
const zrlCopies={};
function zrlCopy(id,btn){
  const t=zrlCopies[id]||'';
  const done=()=>{ const o=btn.textContent; btn.textContent='Copied ✓'; setTimeout(()=>{btn.textContent=o;},1500); };
  const fallback=()=>{ const a=document.createElement('textarea'); a.value=t; a.style.position='fixed'; a.style.opacity='0'; document.body.appendChild(a); a.select(); try{document.execCommand('copy');done();}catch(e){alert('Could not copy. Select the text and copy it by hand.');} a.remove(); };
  if(navigator.clipboard&&window.isSecureContext) navigator.clipboard.writeText(t).then(done,fallback); else fallback();
}
function zrlExportCard(d){
  if(!d.round||!d.round.teams.length||!Object.keys(d.assign||{}).length) return '';
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px';
  const lbl='<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 8px">Registration list for WTRL (staff)</div>';
  let body=`<button onclick="zrlExportBuild()" style="${btn}">${zrlExport?'Refresh the list':'Build the list'}</button>`;
  if(zrlExport){
    const x=zrlExport, bad=x.teams.filter(t=>t.issues.length);
    Object.keys(zrlCopies).filter(k=>k[0]==='c').forEach(k=>delete zrlCopies[k]); zrlCopyId=0;
    const reg=text=>{ const id='c'+(++zrlCopyId); zrlCopies[id]=text; return id; };
    const all=reg(x.allText), csvId=reg(x.csv);
    body+=` <button onclick="zrlCopy('${all}',this)" style="${btn}">Copy everything</button> <button onclick="zrlDownloadCsv()" style="${btn}">Download CSV</button>
      <div style="font-size:12px;color:#9ca3af;margin:10px 0 6px">${x.teams.length} teams${bad.length?` · <span style="color:#fbbf24">${bad.length} need attention</span>`:' · all complete'}${x.unassigned.length?` · <span style="color:#fbbf24">${x.unassigned.length} riders have no team</span>`:''}</div>
      <div style="max-height:360px;overflow:auto">${x.teams.map(t=>{ const a=reg(t.text), b=reg(t.ids); return `<details style="border-bottom:1px solid rgba(255,255,255,0.06);padding:4px 0"><summary style="font-size:13px;cursor:pointer"><b>${esc(t.name)}</b> <span style="color:#8b95a5">${esc([t.division,t.grade,t.regionName].filter(Boolean).join(' · '))} · ${t.riders.length} riders</span>${t.issues.length?` <span style="color:#fbbf24;font-size:12px">· ${esc(t.issues.join(', '))}</span>`:''}</summary>
        <pre style="white-space:pre-wrap;font-size:12px;color:#d1d5db;margin:6px 0">${esc(t.text)}</pre>
        <button onclick="zrlCopy('${a}',this)" style="${btn}">Copy text</button> <button onclick="zrlCopy('${b}',this)" style="${btn}" ${t.ids?'':'disabled'}>Copy Zwift IDs</button></details>`; }).join('')}</div>`;
  }
  return `<div class="card" style="padding:14px 16px;margin-top:16px">${lbl}${body}<div style="font-size:11px;color:#9aa3b2;margin-top:8px">WTRL has no public sign-up for us to fill in, so each captain registers their team there. This gives them the names, Zwift IDs and categories to paste, and the CSV has everything in one file.</div></div>`;
}
async function zrlExportBuild(){
  let res,d; try{ res=await fetch('/api/zrl/export',{headers:tttHeaders()}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  zrlExport=d; renderZrl2();
}
function zrlDownloadCsv(){
  const blob=new Blob(['\ufeff'+zrlExport.csv],{type:'text/csv;charset=utf-8'}), a=document.createElement('a');
  a.href=URL.createObjectURL(blob); a.download='cryogen-zrl-registration.csv'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}
let zrlEditing=null;
function zrlEditorCard(d){
  if(!zrlEditing) return '';
  const isNew=zrlEditing==='new', x=isNew?{name:'',zwid:'',in:true,regions:[],cat:'',commit:'full',captain:false,preferred:'',comments:''}:d.signups.find(r=>r.key===zrlEditing);
  if(!x){ zrlEditing=null; return ''; }
  const lbl=t=>`<label class="lbl">${t}</label>`;
  const opts=(list,cur)=>list.map(([v,t])=>`<option value="${esc(v)}" ${cur===v?'selected':''}>${esc(t)}</option>`).join('');
  const placedOn=isNew?[]:(((d.placements||{})[x.key])||[]), team=placedOn[0]||'';
  return `<div class="card" style="padding:14px 16px;margin-bottom:12px;border-color:rgba(var(--accent-rgb),0.3)"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:8px">${isNew?'Add a rider (staff)':'Edit sign-up (staff)'}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <div style="flex:2;min-width:170px">${lbl('Name')}<input id="zed-name" class="inp" maxlength="60" value="${esc(x.name)}"/></div>
      <div style="flex:1;min-width:120px">${lbl('Zwift ID')}<input id="zed-zwid" class="inp" inputmode="numeric" value="${esc(x.zwid||'')}"/></div>
      <div>${lbl('Racing?')}<select id="zed-in" class="inp" style="width:auto">${opts([['1','Yes'],['0','Not racing']],x.in?'1':'0')}</select></div>
      <div>${lbl('Category')}<select id="zed-cat" class="inp" style="width:auto">${opts([['','—'],...['A','B','C','D','E'].map(c=>[c,c])],x.cat||'')}</select></div>
      <div>${lbl('Commitment')}<select id="zed-commit" class="inp" style="width:auto">${opts([['full','Full season'],['reserve','Reserve']],x.commit==='reserve'?'reserve':'full')}</select></div></div>
    <div style="margin-top:8px">${lbl('Time zones')}${d.round.regions.map(r=>`<label style="margin-right:14px;font-size:13px"><input type="checkbox" class="zed-region" value="${esc(r.id)}" ${(x.regions||[]).includes(r.id)?'checked':''}/> ${esc(r.name)}</label>`).join('')}
      <label style="font-size:13px"><input type="checkbox" id="zed-captain" ${x.captain?'checked':''}/> ⭐ happy to captain</label></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
      <div>${lbl(placedOn.length>1?'Teams':'Team')}${placedOn.length>1?`<div style="font-size:13px;padding:8px 0;max-width:260px">${placedOn.map(id=>esc((d.round.teams.find(t=>t.id===id)||{name:id}).name)).join(', ')}<div style="font-size:11px;color:#8b95a5">Change these in the rider table.</div></div>`:`<select id="zed-team" class="inp" style="width:auto;max-width:260px"><option value="">— no team —</option>${d.round.teams.map(t=>{ const n=zrlFill(d)[t.id]||0, full=n>=d.round.rosterSize&&team!==t.id; return `<option value="${esc(t.id)}" ${team===t.id?'selected':''} ${full?'disabled':''}>${esc(t.name)} (${n}/${d.round.rosterSize})${full?' full':''}</option>`; }).join('')}</select>`}</div>
      <div>${lbl('Team they asked for')}<select id="zed-pref" class="inp" style="width:auto;max-width:220px"><option value="">—</option>${d.round.teams.map(t=>`<option value="${esc(t.id)}" ${x.preferred===t.id?'selected':''}>${esc(t.name)}</option>`).join('')}</select></div>
      <div style="flex:1;min-width:200px">${lbl('Comments (staff only)')}<input id="zed-comments" class="inp" maxlength="300" value="${esc(x.comments||'')}"/></div></div>
    <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn-cyan" style="width:auto;padding:6px 16px;font-size:12px" onclick="zrlEditSave()">Save</button>
      <button onclick="zrlEditing=null;renderZrl2()" style="padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px">Cancel</button>
      ${isNew?'':`<button onclick="zrlEditRemove()" style="margin-left:auto;padding:6px 14px;font-size:12px;background:rgba(239,68,68,0.1);color:#f87171;border:1px solid rgba(239,68,68,0.25);border-radius:6px">Remove from this round</button>`}</div>
    <div style="font-size:11px;color:#9aa3b2;margin-top:8px">Staff changes are kept: a later sheet import will not overwrite them. Changing the Zwift ID or name keeps the rider's team place.</div></div>`;
}
function zrlEditStart(key){ zrlEditing=key; renderZrl2(); const el=document.getElementById('zed-name'); if(el) el.scrollIntoView({block:'center'}); }
async function zrlEditSave(){
  const g=id=>document.getElementById(id), isNew=zrlEditing==='new';
  const regions=[...document.querySelectorAll('.zed-region:checked')].map(c=>c.value);
  const inFlag=g('zed-in').value==='1';
  if(!g('zed-name').value.trim()){ alert('Enter a name.'); return; }
  if(inFlag&&!regions.length){ alert('Tick at least one time zone for a rider who is racing.'); return; }
  const ok=await zrlPost('/api/zrl/signup-edit',{ key:isNew?undefined:zrlEditing, name:g('zed-name').value, zwid:g('zed-zwid').value.trim(), in:inFlag, regions,
    cat:g('zed-cat').value, commit:g('zed-commit').value, captain:g('zed-captain').checked, preferred:g('zed-pref').value, comments:g('zed-comments').value, ...(g('zed-team')?{team:g('zed-team').value}:{}) });
  if(ok) zrlEditing=null;
}
async function zrlEditRemove(){
  if(!confirm('Remove this rider from the round? They can sign up again.')) return;
  if(await zrlPost('/api/zrl/signup-remove',{ key:zrlEditing })) zrlEditing=null;
}
let zrlSlotGroups=[];
function zrlSlotsCard(d){
  const round=d.round; if(!round||!round.teams.length) return '';
  const groups=new Map();
  round.teams.forEach(t=>{ const k=t.league?'L:'+t.league:'Z:'+t.region; if(!groups.has(k)) groups.set(k,{label:t.league?(/\s/.test(t.league)?t.league:t.league+' league'):((round.regions.find(r=>r.id===t.region)||{}).name||t.region)+' (no league label)',teams:[]}); groups.get(k).teams.push(t); });
  zrlSlotGroups=[...groups.values()];
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px';
  const unset=round.teams.filter(t=>!t.slot).length;
  return `<div class="card" style="padding:14px 16px;margin-top:16px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 8px">Race times (staff)</div>
    ${(()=>{ const diff=round.teams.filter(t=>t.wtrlSlot&&t.wtrlSlot!==t.slot); const known=round.teams.filter(t=>t.wtrlSlot).length;
      return known?`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px;padding:10px 12px;border-radius:10px;border:1px solid rgba(var(--accent-rgb),0.3);background:rgba(var(--accent-rgb),0.05)"><div style="flex:1;min-width:200px;font-size:12px;color:#d1d5db">WTRL fixes each league's time by its colour. ${diff.length?`<b>${diff.length} of ${known} team${known===1?'':'s'}</b> ${diff.length===1?'differs':'differ'} from the WTRL time.`:'<b>Every team matches the WTRL time.</b>'}</div>${diff.length?`<button onclick="zrlLeagueTimes(${diff.length})" style="${btn};background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)">Use WTRL times</button>`:''}</div>`:''; })()}
    <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Every team in a league races at the same time, so set it once per league.${unset?` <span style="color:#fbbf24">${unset} team${unset===1?' has':'s have'} no race time yet.</span>`:' Every team has a race time.'}</div>
    ${zrlSlotGroups.map((g,i)=>{ const vals=[...new Set(g.teams.map(t=>t.slot||''))], cur=vals.length===1?vals[0]:'';
      return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:4px 0;border-top:1px solid rgba(255,255,255,0.05)"><div style="flex:1;min-width:150px;font-size:13px"><b>${esc(g.label)}</b> <span style="color:#8b95a5">· ${g.teams.length} team${g.teams.length===1?'':'s'}${vals.length>1?' · different times':''}</span>${g.teams[0].wtrlSlot?`<div style="font-size:11px;color:${vals.length===1&&cur===g.teams[0].wtrlSlot?'#10B981':'#FBBF24'}">WTRL: ${esc(g.teams[0].wtrlSlot)}${vals.length===1&&cur===g.teams[0].wtrlSlot?' ✓':''}</div>`:''}</div>
        <input id="zrl-slot-${i}" class="inp" list="zrl-slots" maxlength="40" placeholder="e.g. Tue 19:00 UTC" value="${esc(cur)}" style="width:190px"/><button onclick="zrlSetSlots(${i})" style="${btn}">Apply to ${g.teams.length}</button></div>`; }).join('')}
    <div style="font-size:11px;color:#9aa3b2;margin-top:8px">Use the time shown on the WTRL league table, and say which time zone it is in. Riders and captains see this text as it is.</div></div>`;
}
function zrlLeagueTimes(n){
  const list=zrlData.round.teams.filter(t=>t.wtrlSlot&&t.wtrlSlot!==t.slot).slice(0,8).map(t=>t.name.replace(/^CRYO-GEN\s+/,'')+': '+(t.slot||'none')+' → '+t.wtrlSlot).join('\n');
  if(!confirm('Set the WTRL race time on '+n+' team'+(n===1?'':'s')+'?\n\n'+list+(n>8?'\n…':''))) return;
  zrlPost('/api/zrl/league-times',{});
}
function zrlSetSlots(i){
  const g=zrlSlotGroups[i], slot=document.getElementById('zrl-slot-'+i).value.trim();
  if(!g) return; if(!slot&&!confirm('Clear the race time for these '+g.teams.length+' teams?')) return;
  zrlPost('/api/zrl/team-slot',{ teams:g.teams.map(t=>t.id), slot });
}
async function zrlImportRefresh(){
  zrlPickRegions();
  if(!confirm('Update only the league, division and grade of the teams already in this round? Riders, captains, race times and placements are not touched.')) return;
  let res,d; try{ res=await fetch('/api/zrl/import',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ tab:zrlPreview.tab, sheet:zrlPreview.sheet, apply:true, refresh:true })}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  alert('Updated '+d.refreshed.teams+' teams.'+(d.refreshed.missing.length?'\n\nNot found on the sheet: '+d.refreshed.missing.join(', '):'')); zrlPreview=null; loadZrl();
}
function zrlSetCaptain(team,key){ zrlPost('/api/zrl/captain',{ team, key }); }
function zrlBulkSuggest(){ document.querySelectorAll('.zrl-bulk').forEach(sel=>{ if(!sel.value&&sel.options.length>1) sel.selectedIndex=1; }); }
function zrlBulkSave(){
  const picks=[...document.querySelectorAll('.zrl-bulk')].filter(s=>s.value).map(s=>({ team:s.dataset.team, key:s.value }));
  if(!picks.length){ alert('Choose a captain for at least one team.'); return; }
  zrlPost('/api/zrl/captains',{ picks });
}
function zrlBulkCard(d,st){
  const r=d.round, size=r.rosterSize;
  const rows=r.teams.filter(t=>!t.captain&&(st.by[t.id]||[]).length);
  if(!rows.length) return '';
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  const line=t=>{
    const riders=[...(st.by[t.id]||[])].filter(x=>x.zwid).sort((a,b)=>(b.captain-a.captain)||String(a.ts||'').localeCompare(String(b.ts||''))||a.name.localeCompare(b.name));
    return `<tr style="border-top:1px solid rgba(255,255,255,0.06)"><td style="padding:6px 8px 6px 0;font-size:13px;font-weight:700">${esc(t.name.replace(/^CRYO-GEN\s+/,''))} <span style="font-weight:400;color:#8b95a5">${(st.by[t.id]||[]).length}/${size}</span></td>
      <td style="padding:6px 0"><select class="zrl-bulk inp" data-team="${esc(t.id)}" style="width:auto;max-width:260px;font-size:12px"><option value="">— skip —</option>${riders.map(x=>`<option value="${esc(x.key)}">${x.captain?'⭐ ':''}${esc(x.name)}</option>`).join('')}</select></td></tr>`;
  };
  return `<div class="card" style="padding:14px 16px;margin-bottom:14px;border-color:rgba(251,191,36,0.3)">
    <div style="font-size:13px;font-weight:800;margin-bottom:4px">⭐ Teams without a captain (${rows.length})</div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Choose a captain for each, or press Suggest to fill them in (volunteers first, then the earliest sign-up), check, then Save.</div>
    <table style="width:100%;border-collapse:collapse">${rows.map(line).join('')}</table>
    <div style="display:flex;gap:8px;margin-top:10px"><button onclick="zrlBulkSuggest()" style="${btn}">Suggest</button><button onclick="zrlBulkSave()" style="${btn};background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)">Save captains</button></div></div>`;
}
async function zrlImportPreview(){
  const tab=document.getElementById('zrl-imp-tab').value.trim(), sheet=document.getElementById('zrl-imp-sheet').value.trim(); if(!tab){ alert('Enter the tab name.'); return; }
  let res,d; try{ res=await fetch('/api/zrl/import',{method:'POST',headers:tttHeaders(),body:JSON.stringify({tab,sheet})}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  zrlRememberSheet(sheet); zrlPreview={...d.preview,sheet}; renderZrl2();
}
function zrlPickRegions(){ document.querySelectorAll('.zrl-imp-region').forEach(s=>{ const t=zrlPreview.teams.find(x=>x.id===s.dataset.team); if(t)t.region=s.value; }); }
function renderZrl2(){ document.getElementById('zrl-root').innerHTML=renderZrl(zrlData); if(document.getElementById('zg-body')) zrlGridApply(); }
async function zrlImportApply(){
  zrlPickRegions();
  const missing=zrlPreview.teams.filter(t=>!t.region); if(missing.length){ alert('Pick a time zone for every team first ('+missing.length+' left).'); return; }
  if(!confirm('Replace the current teams and rosters with these '+zrlPreview.teams.length+' teams?')) return;
  const regions=Object.fromEntries(zrlPreview.teams.map(t=>[t.id,t.region]));
  if(await zrlPost('/api/zrl/import',{ tab:zrlPreview.tab, sheet:zrlPreview.sheet, apply:true, regions })) zrlPreview=null;
}

// ── Staff view: team tiles, riders, setup, WTRL list ───────
let zrlStaffTab=(()=>{ try{ return sessionStorage.getItem('zrlTab')||'teams'; }catch(e){ return 'teams'; } })();
let zrlOpenTeamId=null, zrlTeamFilter='all', zrlRiderFilter='unplaced', zrlRiderLimit=40, zrlTeamCat='all', zrlTeamKind='all', zrlRiderCatF='all', zrlRiderZone='all';
const zrlZoneShort={eu:'EU',am:'AM',ap:'AP'};
function zrlStaffGo(tab){ zrlStaffTab=tab; if(tab==='weeks') zrlWeekly=null; if(tab==='results') zrlStand=null; if(tab==='setup'){ zrlPast=null; zrlLog=null; } try{ sessionStorage.setItem('zrlTab',tab); }catch(e){} renderZrl2(); }
function zrlTeamStats(d){
  const by={}; d.signups.forEach(x=>{ if(x.in) ((d.placements||{})[x.key]||[]).forEach(t=>(by[t]=by[t]||[]).push(x)); });
  const unplaced=d.signups.filter(x=>x.in&&!(d.assign||{})[x.key]);
  return { by, unplaced };
}
// Power numbers for a rider on the sign-up list, from the club roster: FTP in watts, FTP in w/kg (95% of the 20-minute w/kg) and zMAP in w/kg (the 5-minute w/kg).
function zrlPower(x){
  const r=x.zwid&&(typeof riders!=='undefined'?riders:[]).find(q=>String(q.id)===String(x.zwid)); if(!r) return '';
  const p=r.raw&&r.raw.power||{}, ftpKg=p.wkg1200?(p.wkg1200*0.95).toFixed(2):'', zmap=p.wkg300?Number(p.wkg300).toFixed(2):'';
  return [r.ftp?r.ftp+' W':'', ftpKg?ftpKg+' w/kg':'', zmap?'zMAP '+zmap:''].filter(Boolean).join(' · ');
}
// A team's category is the letter that ends its grade ("Open B" is B). A rider is over category when their ZwiftPower category is stronger than that.
function zrlTeamCatOf(t){ const m=/\b([A-E])\+?\s*$/i.exec(String(t.grade||'')); return m?m[1].toUpperCase():''; }
function zrlRiderCat(x){ const q=x.zwid&&(typeof riders!=='undefined'?riders:[]).find(r=>String(r.id)===String(x.zwid)); const zp=String((q&&q.raw&&q.raw.zpCategory)||'').replace('+','').toUpperCase(); return ZRL_CATS.includes(zp)?zp:(x.cat||''); }
function zrlOver(x,t){ const tc=zrlTeamCatOf(t), rc=zrlRiderCat(x); return !!(tc&&rc&&ZRL_CATS.indexOf(rc)<ZRL_CATS.indexOf(tc)); }
function zrlOverOn(x,d){ return (((d.placements||{})[x.key])||[]).map(id=>d.round.teams.find(t=>t.id===id)).filter(t=>t&&zrlOver(x,t)); }
const zrlChip=(on,label,fn)=>`<button onclick="${fn}" style="padding:4px 12px;font-size:12px;border-radius:99px;cursor:pointer;border:1px solid ${on?'rgba(var(--accent-rgb),0.5)':'rgba(255,255,255,0.12)'};background:${on?'rgba(var(--accent-rgb),0.12)':'transparent'};color:${on?'var(--accent)':'#9ca3af'}">${label}</button>`;
const zrlBadge=(txt,col)=>`<span style="display:inline-block;padding:1px 7px;margin-left:4px;border-radius:99px;font-size:10px;font-weight:800;letter-spacing:.02em;background:${col}22;color:${col};border:1px solid ${col}55">${txt}</span>`;
// The riders list as an Excel workbook (Riders and Teams sheets), built by the server.
async function zrlXlsx(btn){
  const o=btn&&btn.textContent; if(btn){ btn.disabled=true; btn.textContent='Building…'; }
  try{
    const res=await fetch('/api/zrl/riders-xlsx',{headers:tttHeaders()}), d=await res.json();
    if(!res.ok) throw new Error(d.error||('Request failed ('+res.status+')'));
    const bin=atob(d.base64), bytes=new Uint8Array(bin.length); for(let i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i);
    const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})); a.download=d.filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),3000);
  }catch(e){ alert(e.message||'Could not build the file.'); }
  if(btn){ btn.disabled=false; btn.textContent=o; }
}
function zrlTeamKindSet(id,dev){ zrlPost('/api/zrl/team-kind',{ teams:[id], dev }); }
function zrlDevOkSet(key,on){ zrlPost('/api/zrl/signup-edit',{ key, devOk:on }); }
// How many racing riders each team holds now, by team id.
function zrlFill(d){ const n={}; d.signups.forEach(x=>{ if(x.in) (((d.placements||{})[x.key])||[]).forEach(t=>{ n[t]=(n[t]||0)+1; }); }); return n; }
function zrlTeamIssues(t,riders,size){
  const out=[];
  if(riders.length&&!t.captain) out.push('no captain');
  if(riders.length&&!t.slot) out.push('no race time');
  if(riders.length>size) out.push('over '+size);
  return out;
}
function renderZrlStaff(d){
  const r=d.round, dem=d.demand, st=zrlTeamStats(d);
  const closes=r.closesAt?` · sign-ups close ${new Date(r.closesAt).toLocaleString('en-GB',{timeZone:tzZone(),weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})} ${tzLabel()}`:'';
  const attention=r.teams.filter(t=>zrlTeamIssues(t,st.by[t.id]||[],r.rosterSize).length).length;
  const tab=(id,label,badge,warn)=>`<button onclick="zrlStaffGo('${id}')" style="padding:7px 14px;font-size:13px;font-weight:700;border-radius:8px;cursor:pointer;border:1px solid ${zrlStaffTab===id?'rgba(var(--accent-rgb),0.5)':'rgba(255,255,255,0.12)'};background:${zrlStaffTab===id?'rgba(var(--accent-rgb),0.12)':'rgba(255,255,255,0.04)'};color:${zrlStaffTab===id?'var(--accent)':'#e5e7eb'}">${label}${badge!==''?` <span style="font-size:11px;font-weight:700;margin-left:4px;padding:1px 7px;border-radius:99px;background:${warn?'rgba(251,191,36,0.18)':'rgba(255,255,255,0.08)'};color:${warn?'#FBBF24':'#9ca3af'}">${badge}</span>`:''}</button>`;
  let body='';
  if(zrlStaffTab==='teams') body=zrlTeamsTab(d,st);
  else if(zrlStaffTab==='riders') body=zrlRidersTab(d,st);
  else if(zrlStaffTab==='weeks') body=zrlWeeksTab();
  else if(zrlStaffTab==='results') body=zrlResultsTab(d,st);
  else if(zrlStaffTab==='export') body=zrlExportCard(d)||`<div class="card" style="padding:16px;font-size:13px;color:#9ca3af">Put riders on teams first, then the registration list appears here.</div>`;
  else body=`${zrlStaffPanel(d)}${zrlWtrlCard(d)}${zrlSlotsCard(d)}${zrlAutoCard(d)}${zrlImportCard(d)}${zrlSignupImportCard(d)}${zrlPastCard(d)}${zrlLogCard()}`;
  return `<div style="margin-bottom:12px"><div style="font-size:16px;font-weight:800">${esc(r.name)}</div>
      <div style="font-size:12px;color:#8b95a5">${r.weeks} races from ${esc(seasonDay(r.start))} · ${r.rosterSize} riders a team, ${r.racing} race each week${esc(closes)}</div></div>
    <div class="stat4" style="grid-template-columns:repeat(3,1fr);margin-bottom:14px">${dem.regions.map(x=>zrlDemandCard(x,r)).join('')}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">${tab('teams','🏷️ Teams',r.teams.length+(attention?' · '+attention+' to check':''),attention)}${tab('riders','👥 Riders',st.unplaced.length?st.unplaced.length+' unplaced':String(dem.riders),st.unplaced.length)}${tab('setup','⚙️ Setup','')}${tab('export','📋 WTRL list','')}${tab('weeks','📅 Weeks','')}${tab('results','🏆 Results','')}</div>
    ${zrlReadyCard()}${zrlHelpCard('staff')}${zrlEditorCard(d)}${body}`;
}
async function zrlRecruit(region,name){
  if(!confirm('Post a "riders wanted" message for '+name+' to the club channel?')) return;
  let res,d; try{ res=await fetch('/api/zrl/recruit',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ region })}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  alert(res.ok?'Posted to the club channel.':(d.error||('Request failed ('+res.status+')')));
}
function zrlGrowthCard(d,st){
  const r=d.round; if(!r.open) return '';
  const rows=d.demand.regions.map(z=>{
    const teams=r.teams.filter(t=>t.region===z.id), placed=teams.reduce((n,t)=>n+(st.by[t.id]||[]).length,0), open=Math.max(0,teams.length*r.rosterSize-placed);
    const loose=st.unplaced.filter(x=>x.regions.includes(z.id)).length;
    const note=teams.length?(open?`<b style="color:#FBBF24">${open} place${open===1?'':'s'} open</b> on ${teams.length} team${teams.length===1?'':'s'}`:'<b style="color:#10B981">full</b>'):`<b style="color:#FBBF24">no team yet</b>, ${z.riders} interested`;
    return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:5px 0;border-top:1px solid rgba(255,255,255,0.05)"><div style="flex:1;min-width:200px;font-size:13px">${z.id==='ap'?'🌏 ':''}<b>${esc(z.name)}</b> <span style="color:#9ca3af">· ${note}${loose?' · '+loose+' interested with no team':''}</span></div>
      <button onclick="zrlRecruit('${z.id}','${esc(z.name)}')" style="padding:4px 10px;font-size:12px;background:${z.id==='ap'?'rgba(var(--accent-rgb),0.12)':'rgba(255,255,255,0.05)'};color:${z.id==='ap'?'var(--accent)':'#e5e7eb'};border:1px solid ${z.id==='ap'?'rgba(var(--accent-rgb),0.4)':'rgba(255,255,255,0.15)'};border-radius:6px;cursor:pointer">📣 Ask for riders</button></div>`;
  }).join('');
  return `<div class="card" style="padding:12px 16px;margin-bottom:14px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:4px">Growth: where riders are wanted</div>${rows}<div style="font-size:11px;color:#9aa3b2;margin-top:6px">One message per time zone a day. It says how many places are open and the race times.</div></div>`;
}
function zrlTeamsTab(d,st){
  const r=d.round, size=r.rosterSize;
  const zones=r.regions;
  const matches=t=>{ if(zrlTeamCat!=='all'&&zrlTeamCatOf(t)!==zrlTeamCat) return false; if(zrlTeamKind!=='all'&&(zrlTeamKind==='dev')!==!!t.dev) return false; if(zrlTeamFilter==='all') return true; if(zrlTeamFilter==='attention') return zrlTeamIssues(t,st.by[t.id]||[],size).length>0; if(zrlTeamFilter==='riders') return (st.by[t.id]||[]).length>0; return t.region===zrlTeamFilter; };
  const chip=(id,label)=>`<button onclick="zrlTeamFilter='${id}';renderZrl2()" style="padding:4px 12px;font-size:12px;border-radius:99px;cursor:pointer;border:1px solid ${zrlTeamFilter===id?'rgba(var(--accent-rgb),0.5)':'rgba(255,255,255,0.12)'};background:${zrlTeamFilter===id?'rgba(var(--accent-rgb),0.12)':'transparent'};color:${zrlTeamFilter===id?'var(--accent)':'#9ca3af'}">${label}</button>`;
  const count=f=>r.teams.filter(t=>f==='all'||t.region===f).length;
  const shown=r.teams.filter(matches);
  const tile=t=>{
    const riders=st.by[t.id]||[], n=riders.length, pct=Math.min(100,Math.round(n/size*100)), issues=zrlTeamIssues(t,riders,size), overN=riders.filter(x=>zrlOver(x,t)).length;
    const barColor=n>size?'#FBBF24':n===size?'#10B981':n?'var(--accent)':'rgba(255,255,255,0.12)';
    const zone=(zones.find(z=>z.id===t.region)||{}).name||t.region;
    const open=zrlOpenTeamId===t.id;
    return `<div onclick="zrlOpenTeam('${esc(t.id)}')" style="cursor:pointer;padding:12px 14px;border-radius:12px;border:1px solid ${open?'rgba(var(--accent-rgb),0.6)':issues.length?'rgba(251,191,36,0.25)':'rgba(255,255,255,0.08)'};background:${open?'rgba(var(--accent-rgb),0.07)':'rgba(255,255,255,0.03)'}">
      <div style="font-weight:800;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(t.name)}">${esc(t.name.replace(/^CRYO-GEN\s+/,''))}</div>
      <div style="font-size:11px;color:#8b95a5;margin:2px 0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc([t.division,t.grade,t.league].filter(Boolean).join(' · ')||'—')}${t.dev?zrlBadge('DEV','#a78bfa'):''}</div>
      <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:5px"><span style="color:#9ca3af">${esc(zone)}</span><span style="font-weight:700;color:${n>size?'#FBBF24':'#e5e7eb'}">${n}/${size}</span></div>
      <div style="height:5px;background:rgba(255,255,255,0.08);border-radius:3px;margin-bottom:8px"><div style="height:5px;width:${pct}%;background:${barColor};border-radius:3px"></div></div>
      <div style="font-size:12px;color:${t.captain?'#d1d5db':(n?'#FBBF24':'#9aa3b2')};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${t.captain?'⭐ '+esc(t.captainName||t.captain):(n?'no captain':'empty')}</div>
      <div style="font-size:12px;color:${t.slot?'#9ca3af':'#FBBF24'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${t.slot?'🕒 '+esc(slotLocal(t.slot)):(n?'no race time':'')}</div>
      ${t.wtrlRegistered?'<div style="font-size:12px;color:#10B981">✅ on WTRL</div>':(n&&r.wtrlDeadline?'<div style="font-size:12px;color:#FBBF24">not on WTRL yet</div>':'')}
      ${overN?`<div style="font-size:12px;color:#f87171;font-weight:700">⚠ ${overN} over category</div>`:''}</div>`;
  };
  const cats=ZRL_CATS.filter(c=>r.teams.some(t=>zrlTeamCatOf(t)===c)), devN=r.teams.filter(t=>t.dev).length;
  const lblS='font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-right:2px';
  const filt2=`<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:12px"><span style="${lblS}">Category</span>${zrlChip(zrlTeamCat==='all','Any',"zrlTeamCat='all';renderZrl2()")}${cats.map(c=>zrlChip(zrlTeamCat===c,c+' ('+r.teams.filter(t=>zrlTeamCatOf(t)===c).length+')',`zrlTeamCat='${c}';renderZrl2()`)).join('')}
    <span style="${lblS};margin-left:12px">Type</span>${zrlChip(zrlTeamKind==='all','Any',"zrlTeamKind='all';renderZrl2()")}${zrlChip(zrlTeamKind==='regular','Regular ('+(r.teams.length-devN)+')',"zrlTeamKind='regular';renderZrl2()")}${zrlChip(zrlTeamKind==='dev','Dev ('+devN+')',"zrlTeamKind='dev';renderZrl2()")}
    <span style="font-size:12px;color:#8b95a5;margin-left:auto">${shown.length} of ${r.teams.length} teams</span></div>`;
  return `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">${chip('all','All ('+r.teams.length+')')}${chip('riders','With riders ('+r.teams.filter(t=>(st.by[t.id]||[]).length).length+')')}${zones.map(z=>chip(z.id,esc(z.name)+' ('+count(z.id)+')')).join('')}${chip('attention','⚠️ Needs attention')}</div>${filt2}
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px"><button onclick="zrlXlsx(this)" style="padding:5px 12px;font-size:12px;border-radius:6px;cursor:pointer;border:1px solid rgba(16,185,129,0.45);background:rgba(16,185,129,0.1);color:#10B981">📊 Export riders to Excel</button>${r.teams.some(t=>(st.by[t.id]||[]).length)?waBtn('zrl-all',waZrlAllText(d,st),'Share all teams'):''}${r.open?waBtn('zrl-open',waZrlOpenText(r),'Share sign-up call'):''}</div>
    ${zrlGrowthCard(d,st)}${zrlBulkCard(d,st)}${zrlTeamDetail(d,st)}
    ${shown.length?`<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px">${shown.map(tile).join('')}</div>`:`<div class="card" style="padding:16px;font-size:13px;color:#9ca3af">${r.teams.length?'No teams match this filter.':'No teams yet. Import the team board from the Setup tab.'}</div>`}
    ${zrlLogCard()}`;
}
function zrlOpenTeam(id){ zrlOpenTeamId=zrlOpenTeamId===id?null:id; renderZrl2(); const el=document.getElementById('zrl-team-detail'); if(el) el.scrollIntoView({block:'nearest',behavior:'smooth'}); }
function zrlTeamDetail(d,st){
  const r=d.round, t=r.teams.find(x=>x.id===zrlOpenTeamId);
  if(!t) return '';
  const riders=[...(st.by[t.id]||[])].sort((a,b)=>(b.captain-a.captain)||(a.commit==='reserve')-(b.commit==='reserve')||a.name.localeCompare(b.name));
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  const lbl=x=>`<label class="lbl">${x}</label>`;
  const withId=riders.filter(x=>x.zwid), has=withId.some(x=>x.zwid===t.captain);
  const needs=r.teams.filter(x=>!x.captain&&x.id!==t.id);
  const spare=x=>x.captain&&x.zwid&&x.zwid!==t.captain;
  const zoneName=id=>(r.regions.find(z=>z.id===id)||{}).name||id;
  const free=st.unplaced.slice().sort((a,b)=>(b.regions.includes(t.region)-a.regions.includes(t.region))||a.name.localeCompare(b.name));
  return `<div id="zrl-team-detail" class="card" style="padding:14px 16px;margin-bottom:14px;border-color:rgba(var(--accent-rgb),0.4)">
    <div style="display:flex;gap:10px;align-items:flex-start;flex-wrap:wrap"><div style="flex:1;min-width:200px"><div style="font-size:16px;font-weight:800">${esc(t.name)}</div>
      <div style="font-size:12px;color:#8b95a5">${esc([t.division,t.grade,t.league].filter(Boolean).join(' · ')||'')}</div>
      <label style="font-size:12px;color:#9ca3af;display:inline-flex;gap:6px;align-items:center;margin-top:4px;cursor:pointer"><input type="checkbox" ${t.dev?'checked':''} onchange="zrlTeamKindSet('${esc(t.id)}',this.checked)"/> Development team</label></div>
      ${waBtn('zrl-team-'+t.id,waZrlTeamText(t,riders,r),'Share team')}
      <button onclick="zrlWtrlMark('${esc(t.id)}',${!t.wtrlRegistered})" style="${btn}">${t.wtrlRegistered?'✅ On WTRL (undo)':'☐ Mark registered on WTRL'}</button> <button onclick="zrlOpenTeam('${esc(t.id)}')" style="${btn}">✕ Close</button></div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px">
      <div>${lbl('Time zone')}<select class="inp" onchange="zrlTeamZone('${esc(t.id)}',this.value)" style="width:auto">${r.regions.map(z=>`<option value="${esc(z.id)}" ${t.region===z.id?'selected':''}>${esc(z.name)}</option>`).join('')}</select></div>
      <div>${lbl('Race time')}<div style="display:flex;gap:6px"><input id="zrl-td-slot" class="inp" list="zrl-slots" maxlength="40" value="${esc(t.slot||'')}" placeholder="Tue 17:00 UTC" style="width:170px"/><button onclick="zrlTeamSlot('${esc(t.id)}')" style="${btn}">Save</button></div>
        <datalist id="zrl-slots">${[...new Set(r.teams.map(x=>x.slot).filter(Boolean))].map(v=>`<option value="${esc(v)}"></option>`).join('')}</datalist></div>
      <div>${lbl('Captain')}<select class="inp" data-team="${esc(t.id)}" onchange="zrlSetCaptain(this.dataset.team,this.value)" style="width:auto;max-width:240px"><option value="">— no captain —</option>${t.captain&&!has?`<option value="" disabled selected>${esc(t.captainName||t.captain)} (not on this team)</option>`:''}${riders.map(x=>`<option value="${esc(x.key)}" ${x.zwid&&x.zwid===t.captain?'selected':''} ${x.zwid?'':'disabled'}>${x.captain?'⭐ ':''}${esc(x.name)}${x.zwid?'':' (no Zwift ID)'}</option>`).join('')}</select></div></div>
    ${zrlStaffLineups(d,t,riders)}
    <div style="margin-top:12px">${lbl('Riders ('+riders.length+'/'+r.rosterSize+')')}
      ${riders.length?`<table style="width:100%;border-collapse:collapse;font-size:13px">${riders.map(x=>`<tr style="border-top:1px solid rgba(255,255,255,0.06)"><td style="padding:6px 6px 6px 0">${rn(x.name,x.zwid,x.key)}${x.zwid===t.captain&&x.zwid?' <span title="Captain">👑</span>':''}${x.captain?' ⭐':''}${x.commit==='reserve'?' <span style="font-size:11px;color:#9ca3af">(reserve)</span>':''}${zrlOver(x,t)?zrlBadge('OVER CATEGORY · '+zrlRiderCat(x)+' on a '+zrlTeamCatOf(t)+' team','#f87171'):''}${x.devOk?zrlBadge('DEV OK','#a78bfa'):''}
        ${spare(x)&&needs.length?`<div style="margin-top:4px"><select class="inp" data-key="${esc(x.key)}" onchange="if(this.value)zrlAssign(this.dataset.key,this.value)" style="width:auto;max-width:260px;font-size:11px"><option value="">⭐ Also volunteered: move to a team without a captain…</option>${needs.map(n=>`<option value="${esc(n.id)}">${esc(n.name)} (${esc(zoneName(n.region))})</option>`).join('')}</select></div>`:''}</td>
        <td style="padding:6px;color:#9ca3af;width:36px">${esc(x.cat||'—')}</td><td style="padding:6px;color:#8b95a5;width:50px">${esc(x.regions.map(g=>zrlZoneShort[g]||g).join('·'))}</td><td style="padding:6px;color:#9ca3af;font-size:12px;white-space:nowrap">${esc(zrlPower(x))}</td>
        <td style="padding:6px 0;text-align:right;white-space:nowrap"><button title="Edit this sign-up" data-key="${esc(x.key)}" onclick="zrlEditStart(this.dataset.key)" style="padding:0 6px;font-size:12px;background:none;border:1px solid rgba(255,255,255,0.15);border-radius:5px;color:#9ca3af;cursor:pointer">✏️</button>
          <button title="Take off this team (back to unplaced)" data-key="${esc(x.key)}" onclick="zrlAssign(this.dataset.key,'')" style="padding:0 6px;font-size:12px;background:none;border:1px solid rgba(255,255,255,0.15);border-radius:5px;color:#9ca3af;cursor:pointer">↩</button></td></tr>`).join('')}</table>`:'<div style="font-size:13px;color:#8b95a5">No riders yet.</div>'}
      <div style="margin-top:10px">${lbl('Add a rider who has no team')}${riders.filter(x=>x.in!==false).length>=r.rosterSize?`<div style="font-size:13px;color:#FBBF24">This team is full (${riders.length}/${r.rosterSize}). Take a rider off it to add another.</div>`:`<select class="inp" onchange="if(this.value)zrlAssign(this.value,'${esc(t.id)}')" style="width:auto;max-width:520px"><option value="">${free.length?'Choose a rider… ('+free.length+' unplaced, '+riders.length+'/'+r.rosterSize+' on this team)':'Nobody is unplaced'}</option>${free.map(x=>`<option value="${esc(x.key)}">${esc(x.name)}${x.cat?' ('+esc(x.cat)+')':''} · ${esc(x.regions.map(g=>zrlZoneShort[g]||g).join('·'))}${zrlPower(x)?' · '+esc(zrlPower(x)):''}${x.captain?' ⭐':''}${x.regions.includes(t.region)?'':' — other time zone'}</option>`).join('')}</select>`}</div></div></div>`;
}
function zrlTeamSlot(id){ zrlPost('/api/zrl/team-slot',{ teams:[id], slot:document.getElementById('zrl-td-slot').value.trim() }); }
function zrlTeamZone(id,region){
  const teams=zrlData.round.teams.map(t=>({ name:t.name, region:t.id===id?region:t.region, slot:t.slot||'', captain:t.captain||'' }));
  zrlPost('/api/zrl/teams',{ teams });
}
let zrlCat=null;
async function zrlCatCheck(fresh){
  zrlCat={ loading:true }; renderZrl2();
  let r,d; try{ r=await fetch('/api/zrl/category-check'+(fresh?'?fresh=1':''),{headers:tttHeaders()}); d=await r.json(); }catch(e){ zrlCat={ error:'Could not reach the server.' }; renderZrl2(); return; }
  zrlCat=r.ok?d:{ error:d.error||('Request failed ('+r.status+')') }; renderZrl2();
}
async function zrlCatFix(key,cat){ if(await zrlPost('/api/zrl/signup-edit',{ key, cat })) zrlCatCheck(false); }
function zrlCatCard(){
  const c=zrlCat, btn='padding:5px 12px;font-size:12px;background:rgba(var(--accent-rgb),0.12);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.4);border-radius:6px;cursor:pointer';
  const small='padding:1px 8px;font-size:11px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:5px;cursor:pointer';
  const list=(title,color,rows,line)=>rows.length?`<div style="margin-top:10px"><div style="font-size:11px;font-weight:700;color:${color};margin-bottom:3px">${title} (${rows.length})</div>${rows.map(line).join('')}</div>`:'';
  let out='';
  if(c&&c.loading) out='<div style="font-size:12px;color:#9ca3af;margin-top:8px">Asking ZwiftRacing.app…</div>';
  else if(c&&c.error) out=`<div style="font-size:12px;color:#f87171;margin-top:8px">${esc(c.error)}</div>`;
  else if(c){
    const row=x=>`<div style="font-size:12px;padding:2px 0;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span style="flex:1;min-width:200px">${rn(x.name,x.zwid,x.key)} · says <b>${esc(x.declared||'none')}</b>, ZwiftPower <b>${esc(x.zp||'?')}</b>${x.velo?' · vELO '+esc(x.velo):''}${x.team?' · '+esc(x.team.replace(/^CRYO-GEN\s+/,'')):''}${x.outsideClub?' · <span style="color:#8b95a5">looked up individually</span>':''}</span>${x.zp&&x.declared!==x.zp?`<button data-key="${esc(x.key)}" data-cat="${esc(x.zp)}" onclick="zrlCatFix(this.dataset.key,this.dataset.cat)" style="${small}">Set to ${esc(x.zp)}</button>`:''}</div>`;
    out=`<div style="font-size:12px;margin-top:8px;color:#9ca3af">Checked ${c.checked} racing riders against ${c.clubRiders} club riders${c.stale?' (the kept copy: ZwiftRacing.app asked us to wait)':''}. Club list from ${esc(new Date(c.at).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))}.${c.looked?` ${c.looked} rider${c.looked===1?' was':'s were'} outside the club and looked up individually.`:''}</div>${c.lookupNote?`<div style="font-size:12px;margin-top:4px;color:#FBBF24">${esc(c.lookupNote)}</div>`:''}
      ${list('Declared a weaker category than ZwiftPower','#FBBF24',c.understated,row)}
      ${list('On a team whose category is weaker than their ZwiftPower category','#f87171',c.misplaced,x=>`<div style="font-size:12px;padding:2px 0">${rn(x.name,x.zwid,x.key)} · ZwiftPower <b>${esc(x.zp)}</b> on ${esc(x.team.replace(/^CRYO-GEN\s+/,''))} (category ${esc(x.teamCat)})</div>`)}
      ${list('Over the WTRL zFTP/zMAP limit for their division (flag only — nobody is moved)','#f87171',c.overLimits||[],x=>`<div style="font-size:12px;padding:2px 0">${rn(x.name,x.zwid,x.key)} · ${esc(x.team.replace(/^CRYO-GEN\s+/,''))} (${esc(x.teamCat)}${x.dev?' Dev':''}) · zFTP ${esc(x.zftp||'—')} · zMAP ${esc(x.zmap||'—')} w/kg${x.source?' · '+esc(x.source):''} — ${esc((x.reasons||[]).join('; '))}</div>`)}
      ${list('zFTP/zMAP limit cannot be checked yet','#FBBF24',c.unknownLimits||[],x=>`<div style="font-size:12px;padding:2px 0">${rn(x.name,x.zwid,x.key)} · ${esc(x.team.replace(/^CRYO-GEN\s+/,''))} (${esc(x.teamCat)}${x.dev?' Dev':''}) — ${esc((x.reasons||[]).join('; '))}. Connect Zwift Link or add their declared zFTP/zMAP w/kg in Edit sign-up.</div>`)}
      ${list('Declared a stronger category than ZwiftPower (harmless)','#9ca3af',c.overstated,row)}
      ${list('Could not be checked','#9ca3af',c.notFound,x=>`<div style="font-size:12px;padding:2px 0">${rn(x.name,x.zwid,x.key)}${x.hasId?(x.noProfile?' · ZwiftRacing.app has no profile for this ID (check the ID, or the rider has opted out)':' · not looked up yet'):' · no Zwift ID'}</div>`)}
      ${!c.understated.length&&!c.misplaced.length?'<div style="font-size:12px;margin-top:8px;color:#10B981">No category problems found.</div>':''}`;
  }
  return `<div class="card" style="padding:14px 16px;margin-top:14px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 6px">Category check (ZwiftPower, via ZwiftRacing.app)</div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Compares what each rider said at sign-up with their ZwiftPower category, checks nobody is on a team below their class, and flags anyone over the WTRL zFTP/zMAP ceiling for their division (Development stricter; Zwift Link figures where connected, else declared). Flags only — nobody is moved. The club list is kept for an hour (ZwiftRacing.app allows it every ten minutes).</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button onclick="zrlCatCheck(false)" style="${btn}">Check categories</button><button onclick="zrlCatCheck(true)" style="${btn};background:rgba(255,255,255,0.05);color:#e5e7eb;border-color:rgba(255,255,255,0.15)">Refresh the club list</button></div>${out}</div>`;
}
const zrlRiderCat3=x=>zrlRiderCat(x)||'?';
function zrlRidersTab(d,st){
  const r=d.round, assign=d.assign||{};
  const all=d.signups;
  const f={ unplaced:x=>x.in&&!assign[x.key], racing:x=>x.in, out:x=>!x.in, stars:x=>x.in&&x.captain, noid:x=>!x.zwid, dev:x=>x.in&&x.devOk, over:x=>x.in&&zrlOverOn(x,d).length>0 }[zrlRiderFilter]||(x=>true);
  const list=all.filter(x=>f(x)&&(zrlRiderCatF==='all'||zrlRiderCat3(x)===zrlRiderCatF)&&(zrlRiderZone==='all'||x.regions.includes(zrlRiderZone)));
  const counts={ unplaced:st.unplaced.length, racing:all.filter(x=>x.in).length, out:all.filter(x=>!x.in).length, stars:all.filter(x=>x.in&&x.captain).length, noid:all.filter(x=>!x.zwid).length, dev:all.filter(x=>x.in&&x.devOk).length, over:all.filter(x=>x.in&&zrlOverOn(x,d).length).length };
  const chip=(id,label)=>`<button onclick="zrlRiderFilter='${id}';zrlRiderLimit=40;renderZrl2()" style="padding:4px 12px;font-size:12px;border-radius:99px;cursor:pointer;border:1px solid ${zrlRiderFilter===id?'rgba(var(--accent-rgb),0.5)':'rgba(255,255,255,0.12)'};background:${zrlRiderFilter===id?'rgba(var(--accent-rgb),0.12)':'transparent'};color:${zrlRiderFilter===id?'var(--accent)':'#9ca3af'}">${label} (${counts[id]})</button>`;
  const shown=list.slice(0,zrlRiderLimit);
  const th='padding:8px 10px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5';
  const reg=ids=>ids.map(id=>zrlZoneShort[id]||id).join(' · ');
  const rows=shown.map(x=>`<tr data-s="${esc((x.name+' '+(x.zwid||'')+' '+(x.league||'')).toLowerCase())}" style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:8px 10px;font-size:13px;${x.in?'':'opacity:.55'}">${esc(x.name)}${x.captain?' ⭐':''}${x.in?'':' <span style="font-size:10px;color:#9ca3af">(not racing)</span>'} <button title="Edit this sign-up" data-key="${esc(x.key)}" onclick="zrlEditStart(this.dataset.key)" style="padding:0 6px;margin-left:4px;font-size:12px;background:none;border:1px solid rgba(255,255,255,0.15);border-radius:5px;color:#9ca3af;cursor:pointer">✏️</button><button title="Open this rider's profile" data-zwid="${esc(x.zwid||'')}" data-key="${esc(x.key)}" onclick="openRider(this.dataset.zwid,this.dataset.key)" onmouseenter="rpHover(this,this.dataset.zwid,this.dataset.key)" onmouseleave="rpHoverHide()" onfocus="rpHover(this,this.dataset.zwid,this.dataset.key)" onblur="rpHoverHide()" style="padding:0 6px;font-size:12px;background:none;border:1px solid rgba(255,255,255,0.15);border-radius:5px;color:#9ca3af;cursor:pointer">👤</button></td>
    <td style="padding:8px 10px;font-size:13px;white-space:nowrap">${esc(zrlRiderCat(x)||'—')}${x.cat&&zrlRiderCat(x)&&x.cat!==zrlRiderCat(x)?` <span title="Said ${esc(x.cat)} at sign-up" style="font-size:10px;color:#8b95a5">(said ${esc(x.cat)})</span>`:''}${x.in&&zrlOverOn(x,d).length?zrlBadge('OVER','#f87171'):''}</td><td style="padding:8px 10px;font-size:13px">${esc(reg(x.regions))}</td>
    <td style="padding:8px 10px;text-align:center"><input type="checkbox" title="Eligible for a development team" ${x.devOk?'checked':''} onchange="zrlDevOkSet(this.dataset.key,this.checked)" data-key="${esc(x.key)}"/></td>
    <td style="padding:8px 10px;font-size:12px;color:#9ca3af;white-space:nowrap">${esc(zrlPower(x)||'—')}</td>
    <td style="padding:6px 10px">${zrlTeamCell(x,r,d)}</td>
    <td style="padding:8px 10px;font-size:12px;color:#9ca3af">${x.commit==='reserve'?'<b>Reserve</b> · ':''}${esc(x.league||'')}${x.prevTeam&&x.prevTeam!=='stay'?' · was '+esc(x.prevTeam):(x.prevTeam==='stay'?' · stays on previous team':'')}${x.comments?' · '+esc(x.comments):''}</td></tr>`).join('');
  return `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px">${chip('unplaced','No team')}${chip('racing','All racing')}${chip('over','⚠ Over category')}${chip('dev','Dev eligible')}${chip('stars','⭐ Volunteers')}${chip('out','Not racing')}${chip('noid','No Zwift ID')}
      <input id="zrl-rsearch" class="inp" placeholder="Search name or ID…" oninput="zrlRiderSearch(this.value)" style="width:190px;margin-left:auto"/>
      <button onclick="zrlXlsx(this)" style="padding:5px 12px;font-size:12px;border-radius:6px;cursor:pointer;border:1px solid rgba(16,185,129,0.45);background:rgba(16,185,129,0.1);color:#10B981">📊 Export to Excel</button>
      <button onclick="zrlEditStart('new')" style="padding:5px 12px;font-size:12px;background:rgba(var(--accent-rgb),0.1);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.3);border-radius:6px;cursor:pointer">+ Add a rider</button></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px"><span style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5">Category</span>${zrlChip(zrlRiderCatF==='all','Any',"zrlRiderCatF='all';zrlRiderLimit=40;renderZrl2()")}${ZRL_CATS.map(c=>zrlChip(zrlRiderCatF===c,c,`zrlRiderCatF='${c}';zrlRiderLimit=40;renderZrl2()`)).join('')}
      <span style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-left:12px">Time zone</span>${zrlChip(zrlRiderZone==='all','Any',"zrlRiderZone='all';zrlRiderLimit=40;renderZrl2()")}${r.regions.map(z=>zrlChip(zrlRiderZone===z.id,esc(z.name),`zrlRiderZone='${esc(z.id)}';zrlRiderLimit=40;renderZrl2()`)).join('')}</div>
    ${list.length?`<div class="card" style="overflow-x:auto;margin-bottom:8px"><table style="width:100%;border-collapse:collapse"><thead><tr><th style="${th}">Rider</th><th style="${th}">Cat</th><th style="${th}">Time zones</th><th style="${th}" title="Eligible for a development team">Dev</th><th style="${th}">FTP · zMAP</th><th style="${th}">Team</th><th style="${th}">Notes</th></tr></thead><tbody id="zrl-rbody">${rows}</tbody></table></div>
      <div style="font-size:11px;color:#8b95a5">Showing ${shown.length} of ${list.length}${list.length>shown.length?` · <button onclick="zrlRiderLimit=100000;renderZrl2()" style="background:none;border:none;color:var(--accent);cursor:pointer;font-size:11px">show all</button>`:''}</div>`
      :`<div class="card" style="padding:16px;font-size:13px;color:#9ca3af">${zrlRiderFilter==='unplaced'?'Everyone racing has a team. 🎉':'Nobody matches this filter.'}</div>`}${zrlCatCard()}`;
}
function zrlRiderSearch(q){ q=q.trim().toLowerCase(); document.querySelectorAll('#zrl-rbody tr').forEach(tr=>{ tr.style.display=!q||tr.dataset.s.includes(q)?'':'none'; }); }
let zrlMy=null, zrlWeekly=null;
const ZRL_AVAIL=[['yes','✅ Yes'],['maybe','🤔 Maybe'],['no','❌ No']];
function zrlAvail(week,status,zwid,team){ zrlPost('/api/zrl/availability',{ week, status, zwid, team }); }   // with a team: the answer is for that team only
function zrlAvailHtml(m){
  const weeks=m.weeks||[]; if(!weeks.length) return '';
  const today=new Date().toISOString().slice(0,10);
  const ord=n=>n+(n%100>=11&&n%100<=13?'th':({1:'st',2:'nd',3:'rd'}[n%10]||'th'));
  const btn=(w,v,l)=>`<button onclick="zrlAvail(${w.i},'${w.mine===v?'':v}','','${esc(w.team||'')}')" style="padding:4px 10px;font-size:12px;border-radius:6px;cursor:pointer;border:1px solid ${w.mine===v?'rgba(var(--accent-rgb),0.6)':'rgba(255,255,255,0.15)'};background:${w.mine===v?'rgba(var(--accent-rgb),0.15)':'transparent'};color:${w.mine===v?'var(--accent)':'#9ca3af'}">${l}</button>`;
  const past=weeks.filter(w=>w.date<=today), picked=past.filter(w=>w.picked).length, yes=weeks.filter(w=>w.mine==='yes').length, scored=weeks.filter(w=>w.result&&w.result.pts!==null);
  const total=scored.reduce((n,w)=>n+w.result.pts,0);
  return `<div style="margin-top:12px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:6px">Your season · can you race? Tell your captain for each week</div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:6px">${past.length?`Picked for <b style="color:#e5e7eb">${picked} of ${past.length}</b> race${past.length===1?'':'s'} so far`:'No races yet'} · said yes ${yes} time${yes===1?'':'s'}${scored.length?` · team has <b style="color:#e5e7eb">${total} pts</b> from ${scored.length} race${scored.length===1?'':'s'}`:''}</div>
    ${weeks.map(w=>`<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:6px 0;border-top:1px solid rgba(255,255,255,0.05);${w.date<today?'opacity:.7':''}"><div style="min-width:120px;font-size:13px"><b>Race ${w.i+1}</b> <span style="color:#8b95a5">${esc(seasonDay(w.date))}</span></div>
      <div style="display:flex;gap:4px">${ZRL_AVAIL.map(([v,l])=>btn(w,v,l)).join('')}</div>
      <div style="font-size:12px;color:${w.picked?'#10B981':'#8b95a5'}">${w.picked?'🏁 You are in the line-up':w.lineupSet?'Line-up: '+esc(w.lineup.join(', ')):'Line-up not picked yet'}</div>
      ${w.result?`<div style="font-size:12px;color:var(--accent);margin-left:auto">Team ${w.result.pos?ord(w.result.pos):''}${w.result.pos&&w.result.pts!==null?' · ':''}${w.result.pts!==null?w.result.pts+' pts':''}</div>`:''}</div>`).join('')}</div>`;
}
function zrlWtrlMark(team,registered){ zrlPost('/api/zrl/wtrl-registered',{ team, registered }); }
function zrlWtrlDeadlineSave(){ zrlPost('/api/zrl/wtrl-deadline',{ date:document.getElementById('zrl-wtrl-date').value }); }
const zrlDeadlineText=iso=>iso?new Date(iso).toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',timeZone:tzZone()}):'';
function zrlWtrlCard(d){
  const r=d.round, playing=r.teams.filter(t=>(zrlTeamStats(d).by[t.id]||[]).length), done=playing.filter(t=>t.wtrlRegistered).length;
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  const cur=r.wtrlDeadline?new Date(r.wtrlDeadline).toLocaleDateString('en-CA',{timeZone:'Europe/London'}):'';
  return `<div class="card" style="padding:14px 16px;margin-top:16px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 8px">WTRL registration (staff)</div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Captains register their team on WTRL by hand, then tick <b>Registered on WTRL</b> in their ZRL page. <b style="color:${done===playing.length&&playing.length?'#10B981':'#FBBF24'}">${done} of ${playing.length} teams registered.</b>${r.wtrlDeadline?` Deadline ${esc(zrlDeadlineText(r.wtrlDeadline))}: the admin channel is told three days before, and the health panel counts the rest.`:' Set the deadline and the health panel and Discord start chasing.'}</div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><input id="zrl-wtrl-date" class="inp" type="date" value="${esc(cur)}" style="width:170px"/><button onclick="zrlWtrlDeadlineSave()" style="${btn}">Save deadline</button></div></div>`;
}
function zrlStaffLineups(d,t,riders){
  const w=d.weekly||{avail:{},lineup:{}}, r=d.round, withId=riders.filter(x=>x.zwid);
  if(!withId.length) return '';
  const weeks=Array.from({length:r.weeks},(_,i)=>({ i, date:new Date(Date.parse(r.start+'T00:00:00Z')+7*i*864e5).toISOString().slice(0,10),
    lineup:w.lineup[i+':'+t.id]||[], riders:withId.map(x=>({ zwid:x.zwid, name:x.name, status:w.avail[i+':'+x.zwid+':'+t.id]||w.avail[i+':'+x.zwid]||'' })) }));
  return `<div style="margin-top:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.08)">${zrlLineupHtml({ id:t.id, weeks },r.racing)}</div>`;
}
async function zrlSubs(team,week){
  const el=document.getElementById('zl-subs-'+team+'-'+week); if(!el) return;
  el.innerHTML='<span style="font-size:12px;color:#8b95a5">Looking…</span>';
  let r,d; try{ r=await fetch('/api/zrl/subs?team='+encodeURIComponent(team)+'&week='+week,{headers:tttHeaders()}); d=await r.json(); }catch(e){ el.innerHTML='<span style="font-size:12px;color:#f87171">Could not reach the server.</span>'; return; }
  if(!r.ok){ el.innerHTML=`<span style="font-size:12px;color:#f87171">${esc(d.error||'Request failed')}</span>`; return; }
  const staff=role==='admin'||role==='mod', st={yes:'✅ yes',maybe:'🤔 maybe','':'no answer'};
  const line=x=>`<div style="display:flex;gap:8px;align-items:center;font-size:12px;padding:2px 0"><span style="flex:1">${rn(x.name,x.zwid,x.key)}${x.cat?' ('+esc(x.cat)+')':''}${x.status!==undefined?' · '+st[x.status]:''}${x.hasId===false?' · no Zwift ID':''}</span>${x.key&&staff&&!d.rosterFull?`<button onclick="zrlAssign(this.dataset.key,'${esc(team)}')" data-key="${esc(x.key)}" style="padding:1px 8px;font-size:11px;background:rgba(var(--accent-rgb),0.1);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.3);border-radius:5px;cursor:pointer">Add to team</button>`:''}</div>`;
  el.innerHTML=`<div style="padding:8px 10px;border:1px solid rgba(255,255,255,0.1);border-radius:8px;background:rgba(255,255,255,0.03)">
    <div style="font-size:12px;color:${d.short?'#FBBF24':'#10B981'};margin-bottom:4px">${d.picked}/${d.racing} picked${d.short?' · '+d.short+' more needed':''}</div>
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-top:4px">On your bench</div>${d.bench.length?d.bench.map(line).join(''):'<div style="font-size:12px;color:#8b95a5">Nobody else on the team can race.</div>'}
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-top:8px">Riders with no team (${esc(d.team)}'s time zone and category)</div>${d.pool.length?d.pool.map(line).join(''):'<div style="font-size:12px;color:#8b95a5">Nobody unplaced fits.</div>'}
    ${d.rosterFull?'<div style="font-size:11px;color:#9ca3af;margin-top:6px">The roster is full, so nobody can be added.</div>':(staff?'':'<div style="font-size:11px;color:#9ca3af;margin-top:6px">Ask the staff to add someone from this list to your team.</div>')}</div>`;
}
function zrlLineupSave(team,week){
  const zwids=[...document.querySelectorAll(`.zl-${CSS.escape(team)}-${week}:checked`)].map(x=>x.value);
  zrlPost('/api/zrl/lineup',{ team, week, zwids });
}
async function zrlEventLink(team,week){ const i=document.getElementById(`zle-${team}-${week}`), m=document.getElementById(`zlem-${team}-${week}`); try{ const r=await fetch('/api/zrl/event-link',{method:'POST',headers:{...tttHeaders(),'Content-Type':'application/json'},body:JSON.stringify({team,week,event:i.value})}); const d=await r.json(); if(!r.ok) throw new Error(d.error||('HTTP '+r.status)); m.textContent=d.cleared?'cleared':'✓ saved: results arrive after the race'; }catch(e){ m.textContent=e.message; } }
function zrlLineupAuto(team,week){ zrlPost('/api/zrl/lineup',{ team, week, auto:true }); }
function zrlLineupHtml(t,racing){
  const today=new Date().toISOString().slice(0,10), nextI=(t.weeks.find(w=>w.date>=today)||{i:-1}).i;
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  return `<div style="margin-top:12px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:6px">Pick your ${racing} for each race</div>
    ${t.weeks.map(w=>`<details ${w.i===nextI?'open':''} style="border-top:1px solid rgba(255,255,255,0.06);border-left:3px solid ${window.uiTeamColor?uiTeamColor(t.id):'transparent'};padding:6px 0 6px 8px;${w.date<today?'opacity:.55':''}"><summary style="cursor:pointer;font-size:13px"><b>Race ${w.i+1}</b> <span style="color:#8b95a5">${esc(seasonDay(w.date))}</span> · <span style="color:${w.lineup.length===racing?'#10B981':'#FBBF24'}">${w.lineup.length}/${racing} picked</span></summary>
      <table style="width:100%;border-collapse:collapse;font-size:13px;margin-top:6px">${w.riders.map(r=>`<tr><td style="padding:3px 6px;width:26px"><input type="checkbox" class="zl-${esc(t.id)}-${w.i}" value="${esc(r.zwid)}" ${w.lineup.includes(r.zwid)?'checked':''} ${r.status==='no'?'disabled':''}></td><td style="padding:3px 6px">${window.uiAvatar?uiAvatar(r.name,(riders.find(x=>String(x.id)===String(r.zwid))||{}).cat,r.zwid):''}${rn(r.name,r.zwid,'',true)}</td>
        <td style="padding:3px 0;text-align:right"><select class="inp" onchange="zrlAvail(${w.i},this.value,'${esc(r.zwid)}','${esc(t.id)}')" style="width:auto;font-size:12px"><option value="">no answer</option>${ZRL_AVAIL.map(([v,l])=>`<option value="${v}" ${r.status===v?'selected':''}>${l}</option>`).join('')}</select></td></tr>`).join('')}</table>
       <button type="button" data-t="${esc(t.name)}" data-s="${esc('Race '+(w.i+1)+' · '+seasonDay(w.date))}" data-n="${esc(JSON.stringify(w.riders.filter(r=>w.lineup.includes(r.zwid)).map(r=>r.name)))}" onclick="uiLineupCard(this.dataset.t,this.dataset.s,JSON.parse(this.dataset.n))" style="${btn};margin-top:6px">🖼️ Picture</button> <button type="button" onclick="aiLineup('${esc(t.id)}',${w.i},this)" style="${btn};margin-top:6px">🤖 Review</button> <button onclick="zrlLineupAuto('${esc(t.id)}',${w.i})" style="${btn};margin-top:6px">✨ Pick for me</button> <button onclick="zrlLineupSave('${esc(t.id)}',${w.i})" style="${btn};margin-top:6px">Save line-up</button> ${waBtn('zrl-lu-'+t.id+'-'+w.i,waZrlLineupText(t.id,w,w.riders),'Share line-up')} <button onclick="zrlSubs('${esc(t.id)}',${w.i})" style="${btn};margin-top:6px">🔎 Find subs</button>
      <div style="display:flex;gap:6px;align-items:center;margin-top:6px;flex-wrap:wrap"><input class="inp" id="zle-${esc(t.id)}-${w.i}" value="${w.event?esc('https://www.zwift.com/events/view/'+w.event):''}" placeholder="Zwift event link for this race (fills Results)" style="flex:1;min-width:200px;font-size:12px"><button type="button" style="${btn}" onclick="zrlEventLink('${esc(t.id)}',${w.i})">Save link</button><span id="zlem-${esc(t.id)}-${w.i}" style="font-size:11px;color:#8b95a5">${w.event?'✓ saved':''}</span></div>
      <div id="zl-subs-${esc(t.id)}-${w.i}" style="margin-top:6px"></div><div id="zl-ai-${esc(t.id)}-${w.i}"></div></details>`).join('')}</div>`;
}
async function zrlWeeklyLoad(){
  try{ const r=await fetch('/api/zrl/weekly',{headers:tttHeaders()}); if(r.ok) zrlWeekly=await r.json(); }catch(e){}
  if(zrlStaffTab==='weeks') renderZrl2();
}
let zrlStand=null, zrlResWeek=0;
// A collapsed help card with numbered steps, and a lazily loaded "Recent changes" list for staff, shared by the TTT Week and Social Rides tabs.
function plainHelp(title,steps){
  return `<details class="card" style="padding:10px 16px;margin-bottom:14px"><summary style="cursor:pointer;font-size:13px;font-weight:700">❓ ${esc(title)}</summary><ol style="margin:8px 0 2px 18px;padding:0;font-size:13px;color:#d1d5db;line-height:1.55">${steps.map(x=>`<li style="margin-bottom:4px">${x}</li>`).join('')}</ol></details>`;
}
const CHANGE_LOG_PREFIX={ ttt:['ttt/'], rides:['rides','rsvps','signups'] };
function changeLogCard(key){
  return `<details class="card" style="padding:10px 16px;margin:14px 0" ontoggle="if(this.open)changeLogLoad('${key}')"><summary style="cursor:pointer;font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5">Recent changes (staff)</summary><div id="chg-${key}" style="margin-top:6px;font-size:12px;color:#9ca3af">Loading…</div></details>`;
}
async function changeLogLoad(key){
  const el=document.getElementById('chg-'+key); if(!el) return;
  let list; try{ const r=await fetch('/api/zrl/log',{headers:tttHeaders()}); list=r.ok?(await r.json()).entries:[]; }catch(e){ list=[]; }
  const mine=list.filter(e=>CHANGE_LOG_PREFIX[key].some(p=>p.endsWith('/')?e.route.startsWith(p):(e.route===p||e.route.startsWith(p+'/'))));
  const when=iso=>new Date(iso).toLocaleString('en-GB',{timeZone:tzZone(),day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  el.innerHTML=mine.length?`<div style="max-height:260px;overflow:auto"><table style="width:100%;border-collapse:collapse">${mine.map(e=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:3px 8px 3px 0;white-space:nowrap;color:#9ca3af">${esc(when(e.ts))}</td><td style="padding:3px 8px 3px 0;white-space:nowrap">${e.role==='admin'?'Admin':e.role==='mod'?'Moderator':esc(e.who||'Member')}</td><td style="padding:3px 8px 3px 0;white-space:nowrap;font-weight:700">${esc(e.route)}</td><td style="padding:3px 0;color:#9ca3af;word-break:break-word">${esc(e.what)}</td></tr>`).join('')}</table></div><div style="font-size:11px;color:#8b95a5;margin-top:4px">What staff changed, newest first (UK time). Riders' own sign-ups are not listed.</div>`:'Nothing yet.';
}
function tttHelpCard(){
  const staff=tttStaff();
  return staff?plainHelp('Staff checklist for a TTT week',['<b>Sign-ups open</b> by themselves when the week starts, and the club channel is told. They close at the time shown, and a reminder goes out a day before.','<b>Bring in the Google Form sign-ups</b> with <i>Import from the sheet</i> (check the preview, then import). Riders who also signed up here are left as they are.','<b>Build the teams:</b> press <i>Auto-allocate</i> to see the proposed teams, then <i>Apply</i>. Then edit freely: drag riders between teams (or use the small menu on each rider), tap ☆ to set a captain, and watch the team counts (a ⚠️ shows teams with fewer than 4).','<b>Publish the line-ups</b> when you are happy: riders see their team, and the club channel is told.','<b>Afterwards</b> enter the results; the Season tab picks them up. The next week starts by itself the day after.']):
    plainHelp('How the TTT works',['<b>Sign up</b> below: say you are available, pick the teams you would like, and tick ⭐ if you would captain. Change it any time before sign-ups close.','<b>Rode last week?</b> Tap <i>🔁 Run it back</i> to sign up again with the same settings in one tap.','<b>Sign-ups close</b> at the time shown. The staff then form the teams.','<b>Line-ups are published</b> on this page (and your <i>My Profile</i>): your team, zone and captain.','<b>Can\'t make it?</b> Withdraw so someone on the waiting list can take your place.']);
}
function ridesHelpCard(){
  const staff=role==='admin'||role==='mod';
  return staff?plainHelp('Staff checklist for social rides',['<b>Create a ride</b> with the + button: title, date and time, route, pace and the Zwift event link. ','<b>Ride cover</b>: set up each weekly ride under <i>Manage ride cover</i>, approve your leaders and sweepers, and the system calls out any gaps by itself (every Monday, a week before, three days before, and a confirmation the day before).','<b>Watch the RSVPs</b> on each ride: tap a name to remove someone. A ride shows <i>Almost full</i> and <i>Full</i> by itself.','<b>Remove a ride</b> that is cancelled.']):
    plainHelp('How social rides work',['<b>Find a ride</b> that suits you: date, pace and distance are on each card.','<b>Tap RSVP</b> and confirm your name so the leader knows you are coming. Tap your name again to cancel.','<b>On the day</b> use the Zwift Event link to join the ride.','<b>Lead or sweep?</b> Once the ride owners approve you, offer on a date in <i>Ride cover</i>, or tick <i>most weeks</i> so you are pencilled in automatically.']);
}
function zrlHelpCard(kind){
  const steps={
    rider:['<b>Sign up</b> below: tick the time zones you can race and your category. You can change it until sign-ups close.','<b>Wait for the rosters.</b> When the club publishes them, your team, race time and captain appear under <i>Your team</i>.','<b>Tell your captain each week</b> whether you can race: tap Yes, Maybe or No for each race.','<b>Check the line-up.</b> It shows under <i>Your team</i> once the captain has picked the five.'],
    captain:['<b>Register your team on WTRL</b> (wtrl.racing/zrl): open <i>You captain this team</i>, press Copy team details, paste it into WTRL, then tick <b>I have registered on WTRL</b>.','<b>Each race, pick your five</b> from the riders who can race, then Save line-up. Riders who said No cannot be picked.','<b>Short of riders?</b> Press 🔎 Find subs: it shows your bench and riders with no team. Ask the staff to add someone to your roster.','Tell the staff in Discord if something is wrong with your team (the to-do list on your card).'],
    staff:['<b>Start the round</b> and open sign-ups (Setup). Import the team board and sign-ups, then <b>Suggest teams</b> and apply.','<b>Captains and race times:</b> bulk captain picker on the Teams tab; <b>Use WTRL times</b> in Setup sets each league\'s time.','<b>Publish the rosters</b>, set the <b>WTRL deadline</b> and tell captains to register and tick it.','<b>Each race week:</b> riders answer, captains pick five (📅 Weeks shows the gaps; reminders go out by themselves). Enter results in 🏆 Results.','<b>Between rounds:</b> start the next round with <i>Carry over the riders</i>; the old one is kept under Past rounds.']
  }[kind];
  const title={rider:'How the ZRL works for riders',captain:'Captain: what to do',staff:'Staff checklist for a round'}[kind];
  return `<details class="card" style="padding:10px 16px;margin-bottom:14px"><summary style="cursor:pointer;font-size:13px;font-weight:700">❓ ${title}</summary>
    <ol style="margin:8px 0 2px 18px;padding:0;font-size:13px;color:#d1d5db;line-height:1.55">${steps.map(x=>`<li style="margin-bottom:4px">${x}</li>`).join('')}</ol></details>`;
}
async function zrlStandLoad(){
  try{ const r=await fetch('/api/zrl/standings',{headers:tttHeaders()}); if(r.ok) zrlStand=await r.json(); }catch(e){}
  const el=document.getElementById('zrl-standings'); if(el) el.innerHTML=zrlStandingsHtml();
  if(zrlStaffTab==='results'&&(role==='admin'||role==='mod')) renderZrl2();
}
function zrlStandingsHtml(){
  const s=zrlStand; if(!s||!s.groups.length) return '';
  const th='padding:5px 8px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5';
  return `<div class="card" style="padding:14px 16px;margin-bottom:14px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 8px">🏆 Standings</div>
    ${s.groups.map(g=>`<div style="margin-bottom:10px"><div style="font-size:13px;font-weight:800;margin-bottom:4px;display:flex;justify-content:space-between;gap:8px">${esc(g.name)} <button type="button" data-t="${esc(g.name)}" data-n="${esc(JSON.stringify(g.teams.slice(0,10).map(t=>({rank:t.rank,name:t.name.replace(/^CRYO-GEN\s+/,''),total:t.total}))))}" onclick="uiResultsCard(this.dataset.t,JSON.parse(this.dataset.n))" style="padding:2px 10px;font-size:11px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer">🖼️ Picture</button></div>${window.uiPodium?uiPodium(g):''}${window.uiPointsChart?uiPointsChart(g,s.dates):''}
      <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr><th style="${th}">#</th><th style="${th}">Team</th>${s.dates.map((d,i)=>`<th style="${th}">R${i+1}</th>`).join('')}<th style="${th}">Points</th></tr></thead>
      <tbody>${g.teams.map(t=>`<tr style="border-top:1px solid rgba(255,255,255,0.06)"><td style="padding:5px 8px;color:#9ca3af;box-shadow:inset 4px 0 0 ${window.uiTeamColor?uiTeamColor(t.id||t.name):'transparent'}">${t.rank}</td><td style="padding:5px 8px;font-weight:700">${esc(t.name.replace(/^CRYO-GEN\s+/,''))}</td>
        ${t.weeks.map(w=>`<td style="padding:5px 8px;color:#9ca3af;white-space:nowrap">${w?(w.pos?w.pos+(w.pos===1?'st':w.pos===2?'nd':w.pos===3?'rd':'th'):'')+(w.pts!==null?(w.pos?' · ':'')+w.pts:''):'–'}</td>`).join('')}<td style="padding:5px 8px;font-weight:800">${t.total}</td></tr>`).join('')}</tbody></table></div></div>`).join('')}</div>`;
}
function zrlRiderInfo(en){ return en&&en.score!==undefined&&en.score!==null?`Rider points ${esc(en.score)} · FIN ${esc(en.fin??0)} · FAL ${esc(en.fal??0)} · FTS ${esc(en.fts??0)}`:''; }
function zrlResAuto(el){
  const tr=el.closest('tr'), pos=parseInt(tr.querySelector('.rp').value,10), field=parseInt(tr.querySelector('.rf').value,10), flag=tr.querySelector('.rx').value, rs=tr.querySelector('.rs');
  if(flag==='dnq') rs.value=0; else if(pos>0&&field>=pos) rs.value=(field-pos+1)*(flag==='ineligible'?0.5:1);
}
async function zrlResultsSave(){
  const rows=[...document.querySelectorAll('.zrl-res-row')].map(tr=>({ team:tr.dataset.team, pos:tr.querySelector('.rp').value, pts:tr.querySelector('.rs').value, note:tr.querySelector('.rn').value, field:tr.querySelector('.rf').value, flag:tr.querySelector('.rx').value, score:tr.dataset.score, fin:tr.dataset.fin, fal:tr.dataset.fal, fts:tr.dataset.fts, best:tr.dataset.best }));
  if(await zrlPost('/api/zrl/results',{ week:zrlResWeek, rows })) zrlStandLoad();
}
let zrlZr=null;
async function zrlZrFetch(){
  const id=document.getElementById('zrl-zr-id').value.trim(), kind=document.getElementById('zrl-zr-kind').value, host=document.getElementById('zrl-zr-host').value;
  zrlZr={ loading:true, id, kind, host }; renderZrl2();
  let r,d; try{ r=await fetch('/api/zrl/zr-event?id='+encodeURIComponent(id)+'&kind='+kind+'&host='+host,{headers:tttHeaders()}); d=await r.json(); }catch(e){ zrlZr={ error:'Could not reach the server.', id, kind, host }; renderZrl2(); return; }
  zrlZr=r.ok?{ ...d, id, kind, host }:{ error:d.error||('Request failed ('+r.status+')'), id, kind, host }; renderZrl2();
}
function zrlZrCopy(btn){ const t=document.getElementById('zrl-zr-body'); if(!t) return; t.select(); try{ document.execCommand('copy'); btn.textContent='Copied'; }catch(e){ btn.textContent='Press Ctrl+C'; } }
let zrlEv=null;
async function zrlEvCheck(){
  const id=document.getElementById('zrl-ev-id').value.trim(); zrlEv={ loading:true, id }; renderZrl2();
  let r,d; try{ r=await fetch('/api/zrl/event-check?id='+encodeURIComponent(id),{headers:tttHeaders()}); d=await r.json(); }catch(e){ zrlEv={ error:'Could not reach the server.', id }; renderZrl2(); return; }
  zrlEv=r.ok?{ ...d, id }:{ error:d.error||('Request failed ('+r.status+')'), id }; renderZrl2();
}
function zrlEvCard(){
  const e=zrlEv, btn='padding:5px 12px;font-size:12px;background:rgba(var(--accent-rgb),0.12);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.4);border-radius:6px;cursor:pointer';
  const ord=n=>n+(n%100>=11&&n%100<=13?'th':({1:'st',2:'nd',3:'rd'}[n%10]||'th'));
  let out='';
  if(e&&e.loading) out='<div style="font-size:12px;color:#9ca3af;margin-top:8px">Asking ZwiftRacing.app…</div>';
  else if(e&&e.error) out=`<div style="font-size:12px;color:#f87171;margin-top:8px">${esc(e.error)}</div>`;
  else if(e) out=`<div style="font-size:12px;margin-top:8px;color:#d1d5db"><b>${esc(e.event.title||'Event '+e.event.id)}</b> · ${e.event.finishers} finishers${e.event.subType?' · '+esc(e.event.subType):''}</div>
    <div style="font-size:12px;margin-top:2px;color:${e.outsideRound?'#FBBF24':'#9ca3af'}">${e.outsideRound?`This race was on <b>${esc(e.event.date)}</b>, outside this round, so it belongs to an earlier (or later) round. This round's line-ups do not apply to it, and the teams below are your <b>current</b> teams that these riders belong to now.`:e.week!==null?`This is <b>race ${e.week+1}</b>. <button onclick="zrlResWeek=${e.week};renderZrl2()" style="padding:1px 8px;font-size:11px;background:none;border:1px solid rgba(255,255,255,0.2);border-radius:5px;color:#e5e7eb;cursor:pointer">Show race ${e.week+1} above</button>`:'The race number could not be read from the title (or it is outside this round), so there is no line-up to compare with.'}</div>
    ${e.teams.some(t=>t.raced.length)&&e.week!==null&&!e.outsideRound?`<div style="margin-top:8px"><button onclick="zrlScoreAll()" style="${btn}">🧮 Score all teams from this race</button></div>`:''}
    ${e.teams.length?e.teams.map(t=>`<div style="margin-top:8px;padding:8px 10px;border:1px solid rgba(255,255,255,0.1);border-radius:8px"><div style="font-weight:800;font-size:13px">${esc(t.name.replace(/^CRYO-GEN\s+/,''))} <span style="font-weight:400;color:#8b95a5;font-size:11px">${esc([t.division,t.league].filter(Boolean).join(' · '))}</span>${t.named===false&&!e.outsideRound?' <span style="font-weight:400;color:#FBBF24;font-size:11px">· not the league and division named in the title</span>':''}${e.week!==null&&!e.outsideRound&&t.raced.length?` <button onclick="zrlCalcFromEvent('${esc(t.id)}')" style="margin-left:6px;padding:1px 8px;font-size:11px;background:none;border:1px solid rgba(var(--accent-rgb),0.4);border-radius:5px;color:var(--accent);cursor:pointer">🧮 Work out points</button>`:''}</div>
      <div data-filterable>${t.raced.map(x=>`<div style="font-size:12px;padding:1px 0">🏁 ${esc(x.name)} · <b>${x.position?ord(x.position):'—'}</b>${x.cat?' · cat '+esc(x.cat):''}${e.week!==null?(x.picked?' <span style="color:#10B981">· was picked</span>':' <span style="color:#FBBF24">· was not in the line-up</span>'):''}</div>`).join('')||'<div style="font-size:12px;color:#8b95a5">Nobody from the team is in the results.</div>'}</div>
      ${t.missing.length?`<div style="font-size:12px;color:#FBBF24;margin-top:2px">Picked but not in the results: ${esc(t.missing.join(', '))}</div>`:''}</div>`).join(''):'<div style="font-size:12px;color:#9ca3af;margin-top:8px">None of our teams are in this event.</div>'}
    <div style="font-size:11px;color:#8b95a5;margin-top:6px">Positions are each rider's finish in the whole race. Team positions and points come from WTRL: enter them above.</div>`;
  return `<div class="card" style="padding:14px 16px;margin-top:14px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 6px">Check a race (ZwiftRacing.app)</div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Paste a ZRL race's Zwift event id (the number at the end of the event link). It shows who of ours raced, how they finished, and whether the captain had picked them. One request a minute.</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><input id="zrl-ev-id" class="inp" inputmode="numeric" placeholder="Zwift event id" value="${esc((e&&e.id)||'')}" style="width:190px"/><button onclick="zrlEvCheck()" style="${btn}">Check race</button></div>${out}</div>`;
}
let zrlProbe=null;
async function zrlZrProbe(){
  const rider=document.getElementById('zrl-zr-rider').value.trim(), event=document.getElementById('zrl-zr-event').value.trim();
  zrlProbe={ loading:true, rider, event }; renderZrl2();
  let r,d; try{ r=await fetch('/api/zrl/zr-probe?rider='+encodeURIComponent(rider)+'&event='+encodeURIComponent(event),{headers:tttHeaders()}); d=await r.json(); }catch(e){ zrlProbe={ error:'Could not reach the server.', rider, event }; renderZrl2(); return; }
  zrlProbe=r.ok?{ ...d, rider, event }:{ error:d.error||('Request failed ('+r.status+')'), rider, event }; renderZrl2();
}
function zrlProbeHtml(){
  const p=zrlProbe, btn='padding:5px 12px;font-size:12px;background:rgba(var(--accent-rgb),0.12);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.4);border-radius:6px;cursor:pointer';
  let out='';
  if(p&&p.loading) out='<div style="font-size:12px;color:#9ca3af;margin-top:8px">Trying all six…</div>';
  else if(p&&p.error) out=`<div style="font-size:12px;color:#f87171;margin-top:8px">${esc(p.error)}</div>`;
  else if(p) out=`<table style="width:100%;border-collapse:collapse;margin-top:8px;font-size:12px">${p.probes.map(x=>`<tr style="border-top:1px solid rgba(255,255,255,0.06)"><td style="padding:4px 8px 4px 0;white-space:nowrap">${x.kind==='json'?'✅':x.kind==='page'?'🌐':'❌'} <b>${esc(x.name)}</b></td><td style="padding:4px 8px 4px 0;color:#9ca3af;white-space:nowrap">${esc(x.host==='api'?'api.zwiftracing.app':'zwiftracing.app')}</td><td style="padding:4px 8px 4px 0;white-space:nowrap">${x.status||'—'}</td><td style="padding:4px 0;color:#d1d5db;word-break:break-word">${esc(x.sample)}</td></tr>`).join('')}</table><div style="font-size:11px;color:#8b95a5;margin-top:4px">✅ data · 🌐 the website, not the API · ❌ error. Tell Claude which rows are ✅.</div>`;
  return `<div style="margin-top:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.08)"><div style="font-size:11px;color:#9ca3af;margin-bottom:6px"><b>Run all checks</b>: tries categories, a rider and an event on both addresses at once.</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><input id="zrl-zr-rider" class="inp" inputmode="numeric" placeholder="Your Zwift ID" value="${esc((p&&p.rider)||'')}" style="width:150px"/><input id="zrl-zr-event" class="inp" inputmode="numeric" placeholder="Event id" value="${esc((p&&p.event)||'')}" style="width:150px"/><button onclick="zrlZrProbe()" style="${btn}">Run all checks</button></div>${out}</div>`;
}
function zrlZrCard(){
  if(role!=='admin') return '';
  const z=zrlZr, btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  let out='';
  if(z&&z.loading) out='<div style="font-size:12px;color:#9ca3af;margin-top:8px">Asking ZwiftRacing.app…</div>';
  else if(z&&z.error) out=`<div style="font-size:12px;color:#f87171;margin-top:8px">${esc(z.error)}</div>`;
  else if(z) out=`<div style="font-size:12px;margin-top:8px;color:${z.status===200&&!z.isPage?'#10B981':'#FBBF24'}">Asked ${esc(z.url)}: answered ${z.status} in ${z.ms} ms${z.truncated?' (cut at 150 KB)':''}.</div>
    ${z.isPage?'<div style="font-size:12px;margin-top:4px;color:#FBBF24">That is the ZwiftRacing.app <b>website</b> (a web page), not the API. Try the other address, or check the endpoint with them.</div>':''}
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:8px 0 4px">Shape</div><pre style="margin:0;max-height:200px;overflow:auto;font-size:11px;color:#d1d5db;background:rgba(255,255,255,0.04);padding:8px;border-radius:6px">${esc(JSON.stringify(z.shape,null,1))}</pre>
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:8px 0 4px">Answer <button onclick="zrlZrCopy(this)" style="${btn};margin-left:6px;padding:1px 8px">Copy</button></div><textarea id="zrl-zr-body" readonly style="width:100%;height:120px;font-size:11px;background:rgba(255,255,255,0.04);color:#d1d5db;border:1px solid rgba(255,255,255,0.1);border-radius:6px">${esc(z.body)}</textarea>`;
  return `<div class="card" style="padding:14px 16px;margin-top:14px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 6px">ZwiftRacing.app lookup (admin)</div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Look up one event's results to see what ZwiftRacing.app returns. The key stays on the server. It allows one results request a minute.</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><select id="zrl-zr-kind" class="inp" style="width:auto">${[['results','Event results (ZwiftRacing)'],['zp','Event results (ZwiftPower view)'],['rider','A rider'],['club','A club'],['categories','Categories (no id)']].map(([v,l])=>`<option value="${v}" ${(z&&z.kind||'results')===v?'selected':''}>${l}</option>`).join('')}</select>
      <input id="zrl-zr-id" class="inp" inputmode="numeric" placeholder="Event, rider or club id" value="${esc((z&&z.id)||'')}" style="width:190px"/>
      <select id="zrl-zr-host" class="inp" style="width:auto"><option value="site" ${z&&z.host==='api'?'':'selected'}>zwiftracing.app</option><option value="api" ${z&&z.host==='api'?'selected':''}>api.zwiftracing.app</option></select><button onclick="zrlZrFetch()" style="${btn}">Fetch</button></div>${out}${zrlProbeHtml()}</div>`;
}
async function zrlPostRace(){
  if(!confirm('Post the results of race '+(zrlResWeek+1)+' to the club channel? Notes are not included.')) return;
  let res,d; try{ res=await fetch('/api/zrl/post-race',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ week:zrlResWeek })}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  alert(res.ok?'Posted to the club channel.':(d.error||('Request failed ('+res.status+')')));
}
async function zrlPostStandings(){
  if(!confirm('Post the standings to the club channel?')) return;
  let res,d; try{ res=await fetch('/api/zrl/post-standings',{method:'POST',headers:tttHeaders(),body:'{}'}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  alert(res.ok?'Posted to the club channel.':(d.error||('Request failed ('+res.status+')')));
}
async function zrlResultsExport(kind){
  let res,d; try{ res=await fetch('/api/zrl/results-export?kind='+kind,{headers:tttHeaders()}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob(['\ufeff'+d.csv],{type:'text/csv;charset=utf-8'})); a.download=d.filename; document.body.appendChild(a); a.click(); a.remove();
}
function zrlStandings0(){ return !!(zrlStand&&zrlStand.groups&&zrlStand.groups.length); }
function zrlShareBar(){
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  return `<div style="display:flex;gap:8px;flex-wrap:wrap;margin:-4px 0 14px"><button onclick="zrlPostStandings()" style="${btn};background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)">📣 Post standings to Discord</button><button onclick="zrlRecogOpen()" style="${btn}">🏅 Round recognition</button><button onclick="zrlResultsExport('standings')" style="${btn}">⬇ Standings (CSV)</button><button onclick="zrlResultsExport('results')" style="${btn}">⬇ Results race by race (CSV)</button></div>`;
}
function zrlRunbookCard(){
  const li=x=>`<li style="margin:3px 0">${x}</li>`;
  return `<details class="card" style="padding:12px 16px;margin-bottom:14px"><summary style="cursor:pointer;font-size:13px;font-weight:800">📋 Race-day runbook (staff)</summary>
    <div style="font-size:12px;color:#9ca3af;margin:6px 0 4px">Before the race</div>
    <ol style="font-size:13px;margin:0 0 8px 18px;padding:0">${li('Check the readiness card at the top of the ZRL tab: every item green.')}${li('The admin channel gets the race-day digest by itself. Chase any team it lists without a line-up.')}${li('Remind riders to have a heart rate monitor, a power meter and (if the trainer estimates cadence) a cadence sensor.')}</ol>
    <div style="font-size:12px;color:#9ca3af;margin:6px 0 4px">After the race</div>
    <ol style="font-size:13px;margin:0 0 8px 18px;padding:0">${li('Results tab, pick the race, paste the Zwift event id into <b>Check a race</b>.')}${li('Press <b>Score all teams from this race</b>. Finish and podium points (or team times) are filled in for every team, and riders too strong for their class are marked Ineligible.')}${li('Per team, press 🧮 to add the riders\' FAL and FTS points (and tick No HR or ZPower), then <b>Keep these rider points</b>.')}${li('Type each team\'s <b>position</b> from WTRL and <b>teams started</b>. League points fill in. Set Status for any ineligible rider or DNQ.')}${li('<b>Save race</b>, then <b>Post race to Discord</b>. When the round is done, post the standings and the <b>🏅 Round recognition</b> (preview it first), then archive the round.')}</ol>
    <div style="font-size:12px;color:#9ca3af;margin:6px 0 4px">If something is wrong</div>
    <ul style="font-size:13px;margin:0 0 4px 18px;padding:0">${li('Open the health dot at the top: it names what is failing. A failed scheduled job is also posted to the ZRL admin channel.')}${li('Setup → Recent changes shows who changed what. Admin → Backups can restore a copy (type RESTORE).')}${li('ZwiftRacing allows one results lookup a minute: wait and press again if it says so.')}</ul></details>`;
}
let zrlRecog=null;
async function zrlRecogOpen(){
  zrlRecog={ loading:true }; renderZrl2();
  let r,d; try{ r=await fetch('/api/zrl/recognition',{headers:tttHeaders()}); d=await r.json(); }catch(e){ zrlRecog={ error:'Could not reach the server.' }; renderZrl2(); return; }
  zrlRecog=r.ok?d:{ error:d.error||('Request failed ('+r.status+')') }; renderZrl2();
}
async function zrlRecogPost(){
  if(!confirm('Post the round recognition to the club channel?')) return;
  let res,d; try{ res=await fetch('/api/zrl/post-recognition',{method:'POST',headers:tttHeaders(),body:'{}'}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  alert(res.ok?'Posted to the club channel.':(d.error||('Request failed ('+res.status+')')));
}
function zrlRecogCard(){
  const c=zrlRecog; if(!c) return '';
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  const body=c.loading?'<div style="font-size:13px;color:#9ca3af">Working it out…</div>':c.error?`<div style="font-size:13px;color:#FBBF24">${esc(c.error)}</div>`
    :`<div style="font-size:12px;color:#9ca3af;margin-bottom:8px">This is exactly what would be posted (${c.messages.length} message${c.messages.length===1?'':'s'}), from ${c.races} race${c.races===1?'':'s'}. Names come from the line-ups and availability you have entered.</div>
      <pre style="white-space:pre-wrap;font-family:inherit;font-size:13px;background:rgba(255,255,255,0.04);border-radius:8px;padding:10px 12px;margin:0 0 10px;max-height:340px;overflow:auto">${esc(c.messages.join('\n\n──────\n\n').replace(/\*\*/g,''))}</pre>
      <button onclick="zrlRecogPost()" style="${btn};background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)">📣 Post to Discord</button> `;
  return `<div class="card" style="padding:14px 16px;margin-bottom:14px;border-color:rgba(var(--accent-rgb),0.3)"><div style="font-size:14px;font-weight:800;margin-bottom:6px">🏅 Round recognition</div>${body}<button onclick="zrlRecog=null;renderZrl2()" style="${btn}">Close</button></div>`;
}
function zrlResultsTab(d,st){
  const r=d.round, s=zrlStand;
  if(!s){ zrlStandLoad(); return `<div class="card" style="padding:16px;font-size:13px;color:#9ca3af">Loading…</div>`; }
  const teams=r.teams.filter(t=>(st.by[t.id]||[]).length), entry=t=>(s.entries||{})[zrlResWeek+':'+t.id]||{};
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  const wk=i=>`<button onclick="zrlResWeek=${i};renderZrl2()" style="${btn};${zrlResWeek===i?'border-color:rgba(var(--accent-rgb),0.6);color:var(--accent);background:rgba(var(--accent-rgb),0.12)':''}">Race ${i+1} · ${esc(seasonDay(s.dates[i]))}</button>`;
  return `${zrlRunbookCard()}<div class="card" style="padding:14px 16px;margin-bottom:14px"><div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">${s.dates.map((_,i)=>wk(i)).join('')}</div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Enter each team's position in its division (from WTRL) and how many teams started there: the league points are worked out for you (first of N teams gets N, one less each place, halved if an ineligible rider raced, zero for a DNQ). Without those two, type the points yourself. Leave a row blank for no result. Riders see the standings on the ZRL page.</div>
    <table style="width:100%;border-collapse:collapse"><thead><tr style="font-size:10px;color:#8b95a5;text-transform:uppercase;text-align:left"><th>Team</th><th>Position</th><th>Teams started</th><th>Status</th><th>League pts</th><th>Note</th><th></th></tr></thead><tbody>${teams.map(t=>{ const en=entry(t); return `<tr class="zrl-res-row" data-team="${esc(t.id)}" data-score="${esc(en.score??'')}" data-fin="${esc(en.fin??'')}" data-fal="${esc(en.fal??'')}" data-fts="${esc(en.fts??'')}" data-best="${esc(en.best??'')}" style="border-top:1px solid rgba(255,255,255,0.06)"><td style="padding:5px 8px 5px 0;font-size:13px;font-weight:700">${esc(t.name.replace(/^CRYO-GEN\s+/,''))}<div style="font-size:10px;color:#8b95a5;font-weight:400">${esc([t.division,t.league].filter(Boolean).join(' · '))}</div><div class="rinfo" style="font-size:10px;color:#10B981;font-weight:400">${zrlRiderInfo(en)}</div></td>
      <td style="padding:5px 4px"><input class="inp rp" type="number" min="1" placeholder="Pos" value="${esc(en.pos||'')}" oninput="zrlResAuto(this)" style="width:64px"/></td>
      <td style="padding:5px 4px"><input class="inp rf" type="number" min="1" placeholder="Teams" value="${esc(en.field??'')}" oninput="zrlResAuto(this)" style="width:70px"/></td>
      <td style="padding:5px 4px"><select class="inp rx" onchange="zrlResAuto(this)" style="width:auto"><option value="">Normal</option><option value="ineligible" ${en.flag==='ineligible'?'selected':''}>Ineligible rider (−50%)</option><option value="dnq" ${en.flag==='dnq'?'selected':''}>DNQ (0)</option></select></td>
      <td style="padding:5px 4px"><input class="inp rs" type="number" min="0" step="any" placeholder="Points" value="${esc(en.pts??'')}" style="width:80px"/></td>
      <td style="padding:5px 0 5px 4px"><input class="inp rn" maxlength="80" placeholder="Note (staff only)" value="${esc(en.note||'')}" style="width:100%;min-width:110px"/></td><td style="padding:5px 0 5px 4px"><button title="Work out the team's rider points" onclick="zrlCalcOpen('${esc(t.id)}')" style="${btn}">🧮</button></td></tr>`; }).join('')||`<tr><td style="padding:10px;color:#8b95a5;font-size:13px">No teams have riders yet.</td></tr>`}</tbody></table>
    <button onclick="zrlResultsSave()" style="${btn};margin-top:10px;background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)">Save race ${zrlResWeek+1}</button><button onclick="tableImportOpen({ title:'Team results for race '+(zrlResWeek+1), hint:'On the WTRL results page, select the table, copy it and paste it here. No heading row is needed: your teams are found by name and the place beside each one (a heading row with Team, Position and/or Points also works).', loose:true, path:'/api/zrl/results-import', extra:{ week:zrlResWeek }, done:zrlStandLoad })" style="${btn};margin:10px 0 0 8px">📋 Paste a results table</button><button onclick="zrlPostRace()" style="${btn};margin:10px 0 0 8px">📣 Post race ${zrlResWeek+1} to Discord</button></div>${zrlCalcCard()}${zrlStandingsHtml()}${zrlStandings0()?zrlShareBar():''}${zrlRecogCard()}${zrlEvCard()}${zrlZrCard()}`;
}
let zrlCalc=null;
function zrlCalcOpen(teamId){
  const t=zrlData.round.teams.find(x=>x.id===teamId); if(!t) return;
  const lu=((zrlData.weekly||{}).lineup||{})[zrlResWeek+':'+teamId]||[];
  const sg=z=>(zrlData.signups||[]).find(x=>String(x.zwid)===String(z))||{};
  const rows=(lu.length?lu:(zrlTeamStats(zrlData).by[teamId]||[]).filter(x=>x.zwid).slice(0,zrlData.round.racing).map(x=>x.zwid)).map(z=>({ name:sg(z).name||String(z), cat:sg(z).cat||'', pos:'', fal:'', fts:'', time:'', noHr:false, zpower:false }));
  zrlCalc={ team:teamId, name:t.name, week:zrlResWeek, starters:(zrlCalc&&zrlCalc.starters)||'', rows, out:null, mode:'points' };
  renderZrl2();
}
async function zrlScoreAll(){
  const e=zrlEv; if(!e||e.week===null||e.outsideRound) return;
  const ttt=/time trial/i.test(e.event.subType||'');
  const teams=e.teams.filter(t=>t.raced.length).map(t=>{ const set=t.lineupSet>0, racers=t.raced.filter(x=>!set||x.picked).slice(0,zrlData.round.racing);
    return { team:t.id, riders:racers.map(x=>({ name:x.name, cat:x.cat||'', pos:x.position||'', time:x.time||'' })) }; });
  let res,d; try{ res=await fetch('/api/zrl/score-all',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ mode:ttt?'ttt':'points', starters:e.event.finishers, teams })}); d=await res.json(); }catch(x){ alert('Could not reach the server. Please try again.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  zrlResWeek=e.week; zrlCalc=null; renderZrl2();   // show this race's rows first; what is filled in below is not saved until Save race
  const lines=[], rowOf=id=>[...document.querySelectorAll('.zrl-res-row')].find(r=>r.dataset.team===id);
  for(const x of d.results){
    const tr=rowOf(x.team), nm=(x.name||x.team).replace(/^CRYO-GEN\s+/,'');
    if(x.error){ lines.push('⚠️ '+nm+': '+x.error); continue; }
    if(!tr) continue;
    if(ttt){ const r=x.result; tr.querySelector('.rn').value=r.dnq?'TTT: DNQ':'TTT team time '+r.teamClock; if(r.dnq){ tr.querySelector('.rx').value='dnq'; tr.querySelector('.rs').value=0; } lines.push((r.dnq?'❌ ':'✅ ')+nm+': '+(r.dnq?'DNQ ('+r.finishers+' finished)':r.teamClock)+(r.warnings.length&&!r.dnq?' · '+r.warnings[0]:'')); }
    else { const r=x.result; Object.assign(tr.dataset,{ score:r.total, fin:r.totals.fin, fal:r.totals.fal, fts:r.totals.fts, best:r.bestRider??'' }); tr.querySelector('.rinfo').textContent=zrlRiderInfo({ score:r.total, ...r.totals }); lines.push('✅ '+nm+': '+r.total+' rider points'); }
    if(x.belowClass.length){ if(!tr.querySelector('.rx').value) tr.querySelector('.rx').value='ineligible'; lines.push('   ⚠️ too strong for this class: '+x.belowClass.join(', ')+' (marked Ineligible: change it if that is wrong)'); }
  }
  alert('Race '+(e.week+1)+' scored for '+d.results.length+' team'+(d.results.length===1?'':'s')+'. Nothing is saved yet.\n\n'+lines.join('\n')+'\n\nNext: add each team\'s FAL and FTS points with its 🧮 button (they are not in the results), then type the position and teams started from WTRL, and press Save race.');
}
function zrlCalcFromEvent(teamId){
  const e=zrlEv, t=e&&e.teams.find(x=>x.id===teamId), team=t&&zrlData.round.teams.find(x=>x.id===teamId); if(!t||!team) return;
  const set=t.lineupSet>0, racers=t.raced.filter(x=>!set||x.picked).slice(0,zrlData.round.racing);
  const rows=racers.map(x=>({ name:x.name, cat:x.cat||'', pos:x.position||'', fal:'', fts:'', time:x.time?zrlClock(x.time):'', noHr:false, zpower:false }));
  t.missing.forEach(n=>{ if(rows.length<zrlData.round.racing) rows.push({ name:n, cat:'', pos:'', fal:'', fts:'', time:'', noHr:false, zpower:false }); });
  zrlResWeek=e.week;
  zrlCalc={ team:teamId, name:team.name, week:e.week, starters:e.event.finishers, rows, out:null, fromRace:true, mode:/time trial/i.test(e.event.subType||'')?'ttt':'points' };
  renderZrl2();
  const c=document.getElementById('zrl-calc'); if(c) c.scrollIntoView({ behavior:'smooth', block:'center' });
}
function zrlClock(sec){ const m=Math.floor(sec/60), r=sec-m*60; return m+':'+(r<10?'0':'')+r.toFixed(1); }
function zrlCalcMode(m){ zrlCalc.mode=m; zrlCalc.out=null; renderZrl2(); }
function zrlCalcSet(i,k,v){ if(i<0) zrlCalc[k]=v; else zrlCalc.rows[i][k]=v; zrlCalc.out=null; }
async function zrlCalcRun(){
  let res,d; try{ res=await fetch('/api/zrl/score',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ mode:zrlCalc.mode, starters:zrlCalc.starters, riders:zrlCalc.rows })}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  zrlCalc.out=d; renderZrl2();
}
function zrlCalcUse(){
  const tr=[...document.querySelectorAll('.zrl-res-row')].find(r=>r.dataset.team===zrlCalc.team), o=zrlCalc.out, ttt=zrlCalc.mode==='ttt';
  if(tr){
    if(ttt){ tr.querySelector('.rn').value=o.dnq?'TTT: DNQ':'TTT team time '+o.teamClock; if(o.dnq){ tr.querySelector('.rx').value='dnq'; tr.querySelector('.rs').value=0; } }
    else { Object.assign(tr.dataset,{ score:o.total, fin:o.totals.fin, fal:o.totals.fal, fts:o.totals.fts, best:o.bestRider??'' }); tr.querySelector('.rinfo').textContent=zrlRiderInfo({ score:o.total, ...o.totals }); }
  }
  const n=zrlCalc.name; zrlCalc=null; const c=document.getElementById('zrl-calc'); if(c) c.remove();   // no re-render: it would drop what is typed in the other rows
  alert((ttt?'Team time put in the note':'Rider points kept')+' for '+n+'. Now enter its position and how many teams started, then press Save race.');
}
function zrlCalcCard(){
  const c=zrlCalc; if(!c) return '';
  const ttt=c.mode==='ttt', inp='class="inp" style="width:64px" type="number" min="0"', tin='class="inp" style="width:90px" placeholder="31:12.4"';
  const tab=(m,l)=>`<button onclick="zrlCalcMode('${m}')" style="padding:3px 10px;font-size:12px;border-radius:6px;cursor:pointer;border:1px solid ${c.mode===m?'rgba(var(--accent-rgb),0.6)':'rgba(255,255,255,0.15)'};background:${c.mode===m?'rgba(var(--accent-rgb),0.12)':'transparent'};color:${c.mode===m?'var(--accent)':'#e5e7eb'}">${l}</button>`;
  const o=c.out;
  const head=ttt?'<th>Rider</th><th>Finish time</th><th>ZPower</th>':'<th>Rider</th><th>Pos</th><th>FAL</th><th>FTS</th><th>No HR</th><th>ZPower</th><th>Points</th>';
  const row=(r,i)=>{ const x=!ttt&&o&&o.riders[i];
    return ttt?`<tr style="border-top:1px solid rgba(255,255,255,0.06)"><td style="padding:4px 8px 4px 0">${esc(r.name)}</td><td><input ${tin} value="${esc(r.time)}" oninput="zrlCalcSet(${i},'time',this.value)"/></td><td><input type="checkbox" ${r.zpower?'checked':''} onchange="zrlCalcSet(${i},'zpower',this.checked)"/></td></tr>`
    :`<tr style="border-top:1px solid rgba(255,255,255,0.06)"><td style="padding:4px 8px 4px 0">${esc(r.name)} <span style="font-size:10px;color:#8b95a5">${esc(r.cat)}</span></td>
      <td><input ${inp} value="${esc(r.pos)}" oninput="zrlCalcSet(${i},'pos',this.value)"/></td><td><input ${inp} value="${esc(r.fal)}" oninput="zrlCalcSet(${i},'fal',this.value)"/></td><td><input ${inp} value="${esc(r.fts)}" oninput="zrlCalcSet(${i},'fts',this.value)"/></td>
      <td><input type="checkbox" ${r.noHr?'checked':''} onchange="zrlCalcSet(${i},'noHr',this.checked)"/></td><td><input type="checkbox" ${r.zpower?'checked':''} onchange="zrlCalcSet(${i},'zpower',this.checked)"/></td>
      <td style="font-weight:700">${x?`${x.points}<div style="font-size:10px;font-weight:400;color:#8b95a5">${x.fin}+${x.pbp}+${x.segments}${x.notes.length?' · '+esc(x.notes.join(', ')):''}</div>`:''}</td></tr>`; };
  const result=!o?'':ttt
    ?`<b style="font-size:14px;color:${o.dnq?'#f87171':'#e5e7eb'}">${o.dnq?'DNQ (no league points)':'Team time '+esc(o.teamClock)}</b>${o.warnings.map(w=>`<span style="font-size:12px;color:#FBBF24">⚠️ ${esc(w)}</span>`).join('')}<button onclick="zrlCalcUse()" style="padding:5px 12px;font-size:12px;background:rgba(16,185,129,0.12);color:#10B981;border:1px solid rgba(16,185,129,0.4);border-radius:6px;cursor:pointer">Put in the note${o.dnq?' and mark DNQ':''}</button>`
    :`<b style="font-size:14px">Team total ${o.total}</b><button onclick="zrlCalcUse()" style="padding:5px 12px;font-size:12px;background:rgba(16,185,129,0.12);color:#10B981;border:1px solid rgba(16,185,129,0.4);border-radius:6px;cursor:pointer">Keep these rider points</button>`;
  return `<div id="zrl-calc" class="card" style="padding:14px 16px;margin-bottom:14px;border-color:rgba(var(--accent-rgb),0.3)">
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:4px"><div style="font-size:14px;font-weight:800">🧮 ${esc(c.name)} · race ${c.week+1}</div>${tab('points','Points race')}${tab('ttt','Team time trial')}</div>
    <div style="font-size:12px;color:#9ca3af;margin:4px 0 10px">${ttt?'No individual points in a team time trial. The team time is taken when the fourth rider finishes; fewer than four finishers is a DNQ. ZPower riders can be at most 40% of the squad. Enter times as 31:12.4 or seconds.'
      :"Finish points = starters − position + 1. Top 5 get 10/8/6/4/2 more. Add each rider's First Across the Line and Fastest Through Segment points from the results. No heart rate: zero for an A rider, half for B to D. ZPower: half."}</div>
    ${c.fromRace?'<div style="font-size:12px;color:#10B981;margin-bottom:6px">Positions, times and starters came from ZwiftRacing.app (starters = riders in the results, so raise it if some did not finish). Riders are from the captain\'s line-up.</div>':''}
    ${ttt?'':`<label style="font-size:12px;color:#9ca3af">Riders who started the race <input ${inp} value="${esc(c.starters)}" oninput="zrlCalcSet(-1,'starters',this.value)"/></label>`}
    <table style="width:100%;border-collapse:collapse;margin-top:8px;font-size:13px"><tr style="font-size:10px;color:#8b95a5;text-transform:uppercase;text-align:left">${head}</tr>${c.rows.map(row).join('')}</table>
    <div style="margin-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button onclick="zrlCalcRun()" style="padding:5px 12px;font-size:12px;background:rgba(var(--accent-rgb),0.12);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.4);border-radius:6px;cursor:pointer">Work it out</button>${result}
    <button onclick="zrlCalc=null;renderZrl2()" style="padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer">Close</button></div></div>`;
}
let zrlPast=null, zrlPastOpen=null, zrlPastWeek=0;
async function zrlPastLoad(id){
  try{
    const r=await fetch('/api/zrl/archive'+(id?'?id='+encodeURIComponent(id):''),{headers:tttHeaders()}); const d=await r.json();
    if(!r.ok){ alert(d.error||('Request failed ('+r.status+')')); return; }
    if(id) zrlPastOpen=d; else zrlPast=d.rounds;
  }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  if(zrlStaffTab==='setup') renderZrl2();
}
async function zrlPastPost(path,body){
  let res,d; try{ res=await fetch(path,{method:'POST',headers:tttHeaders(),body:JSON.stringify(body)}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return false; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return false; } return true;
}
async function zrlPastRename(id,name){
  const n=prompt('New name for this round:',name); if(n===null||!n.trim()) return;
  if(await zrlPastPost('/api/zrl/archive-edit',{ id, name:n.trim() })){ zrlPast=null; if(zrlPastOpen&&zrlPastOpen.id===id) zrlPastOpen.name=n.trim(); renderZrl2(); }
}
async function zrlPastDelete(id,name){
  if(!confirm('Delete "'+name+'" for good? Its sign-ups, teams, line-ups and results are removed and cannot be recovered.')) return;
  if(await zrlPastPost('/api/zrl/archive-delete',{ id })){ zrlPast=null; if(zrlPastOpen&&zrlPastOpen.id===id) zrlPastOpen=null; renderZrl2(); }
}
async function zrlPastResultsSave(){
  const rows=[...document.querySelectorAll('.zrl-pres-row')].map(tr=>({ team:tr.dataset.team, pos:tr.querySelector('.rp').value, pts:tr.querySelector('.rs').value, note:'' }));
  if(await zrlPastPost('/api/zrl/archive-edit',{ id:zrlPastOpen.id, week:zrlPastWeek, rows })) zrlPastLoad(zrlPastOpen.id);
}
async function zrlRoundDelete(){
  const r=zrlData.round; if(!r) return;
  const c=prompt('This deletes the CURRENT round "'+r.name+'" with all its sign-ups, teams, line-ups and results. Type its first race date ('+r.id+') to confirm:');
  if(c===null) return;
  if(await zrlPastPost('/api/zrl/round-delete',{ confirm:c.trim() })){ zrlPast=null; zrlPastOpen=null; loadZrl(); }
}
let zrlReady=null;
async function zrlReadyLoad(){
  zrlReady={ loading:true };
  try{ const r=await fetch('/api/zrl/readiness',{headers:tttHeaders()}); zrlReady=r.ok?await r.json():{ error:'Could not work out readiness.' }; }catch(e){ zrlReady={ error:'Could not reach the server.' }; }
  renderZrl2();
}
function zrlReadyCard(){
  if(!zrlReady){ zrlReadyLoad(); return ''; }
  const c=zrlReady; if(c.loading) return `<div class="card" style="padding:14px 16px;margin-bottom:14px;font-size:13px;color:#9ca3af">Checking the round…</div>`;
  if(c.error) return `<div class="card" style="padding:14px 16px;margin-bottom:14px;font-size:13px;color:#FBBF24">${esc(c.error)}</div>`;
  const col=c.ready?'#10B981':'#FBBF24', pct=Math.round(c.done/c.total*100);
  const when=c.daysToFirstRace>0?`First race ${esc(c.firstRace)}, in ${c.daysToFirstRace} day${c.daysToFirstRace===1?'':'s'}.`:`First race ${esc(c.firstRace)}.`;
  return `<details class="card" ${c.ready?'':'open'} style="padding:14px 16px;margin-bottom:14px;border-color:${c.ready?'rgba(16,185,129,0.3)':'rgba(251,191,36,0.3)'}">
    <summary style="cursor:pointer;font-size:14px;font-weight:800">${c.ready?'✅':'🏁'} ${esc(c.round)} readiness <span style="color:${col}">${c.done} of ${c.total}</span> <span style="font-size:12px;font-weight:400;color:#9ca3af">${when}</span></summary>
    <div style="height:6px;border-radius:99px;background:rgba(255,255,255,0.08);margin:10px 0"><div style="height:6px;border-radius:99px;width:${pct}%;background:${col}"></div></div>
    ${c.items.map(i=>`<div style="display:flex;gap:10px;align-items:baseline;padding:5px 0;border-top:1px solid rgba(255,255,255,0.05);font-size:13px"><span>${i.state==='ok'?'✅':'☐'}</span><div style="flex:1"><b>${esc(i.title)}</b><div style="font-size:12px;color:${i.state==='ok'?'#8b95a5':'#FBBF24'}">${esc(i.detail)}</div></div>${i.state==='ok'?'':`${i.fix?`<button onclick="zrlFixPreview(['${i.id}'])" title="Works it out and shows you before changing anything" style="padding:3px 10px;font-size:12px;background:rgba(16,185,129,0.15);color:#34d399;border:1px solid rgba(16,185,129,0.45);border-radius:6px;cursor:pointer">Fix it</button> `:''}<button onclick="zrlStaffGo('${i.go}')" style="padding:3px 10px;font-size:12px;background:rgba(var(--accent-rgb),0.12);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.4);border-radius:6px;cursor:pointer">${i.fix?'Open':'Fix'}</button>`}</div>`).join('')}
    ${zrlFixPanel()}
    ${c.items.some(i=>i.fix)?`<button onclick="zrlFixPreview(null)" style="margin:8px 8px 0 0;padding:5px 12px;font-size:12px;font-weight:700;background:rgba(16,185,129,0.15);color:#34d399;border:1px solid rgba(16,185,129,0.45);border-radius:6px;cursor:pointer">✨ Fix everything I can</button>`:''}
    <div style="margin-top:10px;font-size:12px;color:#9ca3af"><b>Automatic:</b>
      <label style="margin-left:8px"><input type="checkbox" ${c.auto&&c.auto.place?'checked':''} onchange="zrlAutoSet('place',this.checked)"> place riders, volunteer captains and race times when sign-ups close</label>
      <label style="margin-left:8px"><input type="checkbox" ${c.auto&&c.auto.lineups?'checked':''} onchange="zrlAutoSet('lineups',this.checked)"> fill line-ups from answers 2 days before a race</label></div>
    <button onclick="zrlReady=null;renderZrl2()" style="margin-top:8px;padding:4px 10px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer">Refresh</button></details>`;
}
let zrlFixPlan=null;
function zrlFixPanel(){
  const f=zrlFixPlan; if(!f) return '';
  const left=l=>l&&l.length?`<div style="margin-top:8px;font-size:12px;color:#fbbf24"><b>Still needs a person (${l.length}):</b><ul style="margin:4px 0 0 18px">${l.slice(0,10).map(x=>`<li>${esc(x.title)}: ${esc(x.detail)}</li>`).join('')}${l.length>10?'<li>…and more</li>':''}</ul></div>`:'';
  if(f.done){ const d=f.done; return `<div style="margin:10px 0;padding:10px 12px;border-radius:8px;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.3);font-size:12px"><b style="color:#34d399">Done.</b> ${d.steps.length?d.steps.map(s=>esc(s.title)+': '+s.count).join(' · '):'Nothing needed changing.'}${left(d.left)}<div><button onclick="zrlFixPlan=null;renderZrl2()" style="margin-top:8px;padding:3px 10px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer">Close</button></div></div>`; }
  const p=f.plan;
  return `<div style="margin:10px 0;padding:10px 12px;border-radius:8px;background:rgba(var(--accent-rgb),0.06);border:1px solid rgba(var(--accent-rgb),0.25);font-size:12px">
    ${p.total?`<b>${p.total} change${p.total===1?'':'s'} ready.</b> Nothing happens until you press Apply.${p.steps.map(s=>`<div style="margin-top:8px"><b>${esc(s.title)}</b> (${s.count})<div style="color:#9ca3af">${s.lines.map(esc).join('<br>')}${s.more?'<br>…and '+s.more+' more':''}</div></div>`).join('')}`:'<b>Nothing can be fixed automatically here.</b>'}${left(p.left)}
    <div style="margin-top:10px">${p.total?`<button class="btn-cyan" style="width:auto;padding:6px 16px;font-size:12px" onclick="zrlFixApply()">Apply ${p.total} change${p.total===1?'':'s'}</button> `:''}<button onclick="zrlFixPlan=null;renderZrl2()" style="padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer">Cancel</button></div></div>`;
}
async function zrlFixPreview(only){
  let res,d; try{ res=await fetch('/api/zrl/fix',{method:'POST',headers:tttHeaders(),body:JSON.stringify(only?{only}:{})}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  zrlFixPlan={ only, plan:d.plan }; renderZrl2();
}
async function zrlFixApply(){
  const f=zrlFixPlan; if(!f||!f.plan) return;
  let res,d; try{ res=await fetch('/api/zrl/fix',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ ...(f.only?{only:f.only}:{}), apply:true })}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  zrlFixPlan={ done:d.applied }; zrlReady=null; zrlPlan=null; loadZrl();
}
async function zrlAutoSet(what,on){
  const cur=(zrlReady&&zrlReady.auto)||{ place:true, lineups:true };
  const body={ place:cur.place, lineups:cur.lineups }; body[what]=on;
  try{ await fetch('/api/zrl/auto-settings',{method:'POST',headers:tttHeaders(),body:JSON.stringify(body)}); }catch(e){ alert('Could not save that.'); }
  zrlReady=null; renderZrl2();
}
let zrlLog=null, zrlLogQ='';
function zrlLogRefilter(){ const el=document.getElementById('zrl-log-body'); if(!el) return; const tmp=document.createElement('div'); tmp.innerHTML=zrlLogCard(); const n=tmp.querySelector('#zrl-log-body'); if(n) el.innerHTML=n.innerHTML; }
async function zrlLogLoad(){
  try{ const r=await fetch('/api/zrl/log',{headers:tttHeaders()}); if(r.ok) zrlLog=(await r.json()).entries; else zrlLog=[]; }catch(e){ zrlLog=[]; }
  if(zrlStaffTab==='setup') renderZrl2();
}
function zrlLogCard(){
  if(!zrlLog){ zrlLogLoad(); return `<div class="card" style="padding:14px 16px;margin-top:16px;font-size:13px;color:#9ca3af">Loading recent changes…</div>`; }
  const when=iso=>new Date(iso).toLocaleString('en-GB',{timeZone:tzZone(),day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  const who=e=>e.role==='admin'||e.role==='mod'?(e.role==='admin'?'Admin':'Moderator')+(e.who?' · <b>'+esc(e.who)+'</b>':''):e.role==='member'?esc(e.who||'Member'):'Guest';
  let me=''; try{ me=localStorage.getItem('cgStaffName')||''; }catch(e){}
  const q=zrlLogQ.toLowerCase(), shownLog=zrlLog.filter(e=>!q||(e.who+' '+e.route+' '+e.what+' '+e.role).toLowerCase().includes(q));
  return `<details class="card" style="padding:12px 16px;margin-top:16px"><summary style="cursor:pointer;font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5">Recent changes (staff) · ${zrlLog.length}</summary>
    <div style="font-size:11px;color:#8b95a5;margin:6px 0">The latest 100 changes made in the dashboard: who, when and what (names and IDs only, never passwords). UK time. Staff share a password, so enter your name here and it is written next to every change you make on this device.</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px"><input class="inp" value="${esc(me)}" placeholder="Your name for the log" maxlength="40" onchange="try{localStorage.setItem('cgStaffName',this.value.trim())}catch(e){}" style="width:190px"/><input class="inp" value="${esc(zrlLogQ)}" placeholder="Filter: a rider, team, name…" oninput="zrlLogQ=this.value;zrlLogRefilter()" style="width:220px"/></div>
    <div id="zrl-log-body" style="max-height:320px;overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:12px">${shownLog.map(e=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:4px 8px 4px 0;white-space:nowrap;color:#9ca3af">${esc(when(e.ts))}</td><td style="padding:4px 8px 4px 0;white-space:nowrap">${who(e)}</td><td style="padding:4px 8px 4px 0;white-space:nowrap;font-weight:700">${esc(e.route.replace(/^zrl\//,''))}</td><td style="padding:4px 0;color:#9ca3af;word-break:break-word">${esc(e.what)}</td></tr>`).join('')||'<tr><td style="padding:8px;color:#8b95a5">Nothing yet.</td></tr>'}</table></div>
    <button onclick="zrlLog=null;renderZrl2()" style="margin-top:8px;padding:4px 10px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer">Refresh</button></details>`;
}
function zrlPastCard(d){
  if(!zrlPast){ zrlPastLoad(); return `<div class="card" style="padding:14px 16px;margin-top:16px;font-size:13px;color:#9ca3af">Loading past rounds…</div>`; }
  const admin=role==='admin', btn='padding:4px 10px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  const label=x=>`<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 8px">${x}</div>`;
  const rows=zrlPast.map(r=>`<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:6px 0;border-top:1px solid rgba(255,255,255,0.05)"><div style="flex:1;min-width:160px;font-size:13px"><b>${esc(r.name)}</b> <span style="color:#8b95a5">· from ${esc(seasonDay(r.start))} · ${r.teams} teams · ${r.riders} riders</span></div>
    <button onclick="zrlPastLoad('${esc(r.id)}')" style="${btn}">View</button><button onclick="zrlPastRename('${esc(r.id)}','${esc(r.name).replace(/'/g,'&#39;')}')" style="${btn}">Rename</button>${admin?`<button onclick="zrlPastDelete('${esc(r.id)}','${esc(r.name).replace(/'/g,'&#39;')}')" style="${btn};color:#f87171;border-color:rgba(239,68,68,0.3)">Delete</button>`:''}</div>`).join('');
  let detail='';
  if(zrlPastOpen){
    const o=zrlPastOpen, s=o.standings, byTeam=Object.fromEntries(o.teams.map(t=>[t.id,t])), entry=t=>(s.entries||{})[zrlPastWeek+':'+t.id]||{};
    detail=`<div style="margin-top:12px;padding:12px;border:1px solid rgba(var(--accent-rgb),0.3);border-radius:10px"><div style="display:flex;justify-content:space-between;align-items:center"><div style="font-weight:800">${esc(o.name)}</div><button onclick="zrlPastOpen=null;renderZrl2()" style="${btn}">✕ Close</button></div>
      ${o.teams.map(t=>`<div style="font-size:12px;padding:3px 0"><b>${esc(t.name.replace(/^CRYO-GEN\s+/,''))}</b>${t.captainName?' · ⭐ '+esc(t.captainName):''} <span style="color:#8b95a5">${t.riders.length?esc(t.riders.join(', ')):'no riders'}</span></div>`).join('')}
      <div style="margin-top:10px">${label('Correct the results')}<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">${s.dates.map((dt,i)=>`<button onclick="zrlPastWeek=${i};renderZrl2()" style="${btn};${zrlPastWeek===i?'border-color:rgba(var(--accent-rgb),0.6);color:var(--accent)':''}">Race ${i+1}</button>`).join('')}</div>
      <table style="border-collapse:collapse">${o.teams.filter(t=>t.riders.length).map(t=>`<tr class="zrl-pres-row" data-team="${esc(t.id)}"><td style="padding:3px 8px 3px 0;font-size:13px">${esc(t.name.replace(/^CRYO-GEN\s+/,''))}</td><td style="padding:3px"><input class="inp rp" type="number" min="1" placeholder="Pos" value="${esc(entry(t).pos||'')}" style="width:70px"/></td><td style="padding:3px"><input class="inp rs" type="number" min="0" step="any" placeholder="Points" value="${esc(entry(t).pts??'')}" style="width:90px"/></td></tr>`).join('')}</table>
      <button onclick="zrlPastResultsSave()" style="${btn};margin-top:8px">Save race ${zrlPastWeek+1}</button></div>
      ${s.groups.length?`<div style="margin-top:10px;font-size:12px;color:#9ca3af">Standings: ${s.groups.map(g=>esc(g.name)+': '+g.teams.map(t=>t.rank+'. '+esc(t.name.replace(/^CRYO-GEN\s+/,''))+' '+t.total).join(', ')).join(' · ')}</div>`:''}</div>`;
  }
  return `<div class="card" style="padding:14px 16px;margin-top:16px">${label('Past rounds (staff)')}<div data-filterable>${rows||'<div style="font-size:13px;color:#8b95a5">No past rounds yet. A round is archived when the next one starts.</div>'}</div>${detail}
    ${admin?`<div style="margin-top:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.08)"><button onclick="zrlRoundDelete()" style="${btn};color:#f87171;border-color:rgba(239,68,68,0.3)">Delete the current round…</button><div style="font-size:11px;color:#9aa3b2;margin-top:4px">For a test round started by mistake. You have to type its first race date to confirm.</div></div>`:''}</div>`;
}
function zrlWeeksTab(){
  const w=zrlWeekly;
  if(!w){ zrlWeeklyLoad(); return `<div class="card" style="padding:16px;font-size:13px;color:#9ca3af">Loading…</div>`; }
  const th='padding:6px 8px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5';
  const cell=(t)=>`<td style="padding:6px 8px;font-size:12px;white-space:nowrap;color:${t.lineup>=w.racing?'#10B981':'#FBBF24'}">${t.lineup}/${w.racing} <span style="color:#8b95a5">· ✅${t.yes} 🤔${t.maybe} ❌${t.no}</span></td>`;
  const teams=(w.weeks[0]||{teams:[]}).teams;
  return `<div class="card" style="padding:14px 16px;overflow-x:auto"><div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Line-up picked by each captain (green = full), then how many riders said yes, maybe or no. The health panel warns when a race is within three days and a team has no full line-up.</div>
    <table style="width:100%;border-collapse:collapse"><thead><tr><th style="${th}">Team</th>${w.weeks.map(x=>`<th style="${th}">Race ${x.i+1} · ${esc(seasonDay(x.date))}</th>`).join('')}</tr></thead>
    <tbody>${teams.map((t,k)=>`<tr style="border-top:1px solid rgba(255,255,255,0.06)"><td style="padding:6px 8px;font-size:13px;font-weight:700">${esc(t.name.replace(/^CRYO-GEN\s+/,''))}</td>${w.weeks.map(x=>cell(x.teams[k])).join('')}</tr>`).join('')||`<tr><td style="padding:10px;color:#8b95a5;font-size:13px">No teams have riders yet.</td></tr>`}</tbody></table>
    <button onclick="zrlWeekly=null;renderZrl2()" style="margin-top:10px;padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer">Refresh</button></div>${zrlAnswersCard()}`;
}
// Every rider's answer for every race, one row per rider and team (a rider on two teams answers for each), with a search box and filters.
let zrlGrid={q:'',team:'',week:'',ans:'',picked:''};
function zrlAnswersCard(){
  const d=zrlData; if(!d||!d.round||!d.weekly||!d.placements) return '';
  const r=d.round, w=d.weekly, rows=[];
  for(const x of d.signups){ if(!x.in||!x.zwid) continue;
    for(const id of (d.placements[x.key]||[])){ const t=r.teams.find(tt=>tt.id===id); if(!t) continue;
      rows.push({x,t,a:Array.from({length:r.weeks},(_,i)=>w.avail[i+':'+x.zwid+':'+t.id]||w.avail[i+':'+x.zwid]||''),p:Array.from({length:r.weeks},(_,i)=>(w.lineup[i+':'+t.id]||[]).includes(x.zwid))}); } }
  rows.sort((a,b)=>a.x.name.localeCompare(b.x.name)||a.t.name.localeCompare(b.t.name));
  const th='padding:6px 8px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;white-space:nowrap';
  const sel=(id,opts,cur)=>`<select id="${id}" class="inp" onchange="zrlGridSet()" style="width:auto;font-size:12px">${opts.map(([v,l])=>`<option value="${esc(v)}" ${String(cur)===String(v)?'selected':''}>${esc(l)}</option>`).join('')}</select>`;
  const body=rows.map(o=>`<tr data-s="${esc((o.x.name+' '+o.x.zwid).toLowerCase())}" data-team="${esc(o.t.id)}" data-a="${esc(o.a.join(','))}" data-p="${o.p.map(v=>v?1:0).join(',')}" style="border-top:1px solid rgba(255,255,255,0.06)">
    <td style="padding:5px 8px;font-size:13px"><b>${esc(o.x.name)}</b> <span style="color:#8b95a5;font-size:11px">${esc(o.x.cat||'')}</span></td><td style="padding:5px 8px;font-size:12px;color:#9ca3af;white-space:nowrap">${esc(o.t.name.replace(/^CRYO-GEN\s+/,''))}</td>
    ${o.a.map((v,i)=>`<td style="padding:3px 6px;white-space:nowrap">${o.p[i]?'🏁 ':''}<select class="inp" onchange="zrlAvail(${i},this.value,'${esc(o.x.zwid)}','${esc(o.t.id)}')" style="width:auto;font-size:12px;padding:3px 6px"><option value="">—</option>${ZRL_AVAIL.map(([k,l])=>`<option value="${k}" ${v===k?'selected':''}>${l}</option>`).join('')}</select></td>`).join('')}</tr>`).join('');
  return `<div class="card" style="padding:14px 16px;margin-top:16px"><div style="font-weight:800;margin-bottom:2px">Who can race</div>
    <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Each rider's answer for each race and team. 🏁 means picked in that team's line-up. A rider on two teams has a row for each.</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
      <input id="zg-q" class="inp" placeholder="Search name or Zwift ID…" value="${esc(zrlGrid.q)}" oninput="zrlGridSet()" style="width:210px"/>
      ${sel('zg-team',[['','All teams'],...r.teams.filter(t=>rows.some(o=>o.t.id===t.id)).map(t=>[t.id,t.name.replace(/^CRYO-GEN\s+/,'')])],zrlGrid.team)}
      ${sel('zg-week',[['','All races'],...Array.from({length:r.weeks},(_,i)=>[String(i),'Race '+(i+1)])],zrlGrid.week)}
      ${sel('zg-ans',[['','Any answer'],['yes','Yes'],['maybe','Maybe'],['no','No'],['none','No answer']],zrlGrid.ans)}
      ${sel('zg-picked',[['','Picked or not'],['in','In the line-up'],['out','Not picked']],zrlGrid.picked)}
      <button onclick="zrlGrid={q:'',team:'',week:'',ans:'',picked:''};renderZrl2()" style="padding:5px 10px;background:none;border:1px solid rgba(255,255,255,0.15);border-radius:6px;color:#9ca3af;font-size:12px">Clear</button>
      <span id="zg-count" style="font-size:12px;color:#8b95a5;margin-left:auto"></span></div>
    <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse"><thead><tr><th style="${th}">Rider</th><th style="${th}">Team</th>${Array.from({length:r.weeks},(_,i)=>`<th style="${th}">Race ${i+1} · ${esc(seasonDay(new Date(Date.parse(r.start+'T00:00:00Z')+7*i*864e5).toISOString().slice(0,10)))}</th>`).join('')}</tr></thead><tbody id="zg-body">${body||'<tr><td colspan="9" style="padding:10px;color:#8b95a5;font-size:13px">No riders are on a team yet.</td></tr>'}</tbody></table></div></div>`;
}
function zrlGridSet(){
  zrlGrid={ q:document.getElementById('zg-q').value, team:document.getElementById('zg-team').value, week:document.getElementById('zg-week').value, ans:document.getElementById('zg-ans').value, picked:document.getElementById('zg-picked').value };
  zrlGridApply();
}
function zrlGridApply(){
  const g=zrlGrid, q=g.q.trim().toLowerCase(), rows=[...document.querySelectorAll('#zg-body tr[data-s]')]; let shown=0;
  rows.forEach(tr=>{
    const a=tr.dataset.a.split(','), p=tr.dataset.p.split(',').map(v=>v==='1'), weeks=g.week===''?a.map((_,i)=>i):[Number(g.week)];
    const ok=(!q||tr.dataset.s.includes(q))&&(!g.team||tr.dataset.team===g.team)
      &&(!g.ans||weeks.some(i=>g.ans==='none'?!a[i]:a[i]===g.ans))
      &&(!g.picked||weeks.some(i=>g.picked==='in'?p[i]:!p[i]));
    tr.style.display=ok?'':'none'; if(ok) shown++;
  });
  const c=document.getElementById('zg-count'); if(c) c.textContent=rows.length?`Showing ${shown} of ${rows.length}`:'';
}
const ZRL_DOW=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
// The team's race start as a real moment: the race date plus the league's fixed "Tue 18:00 UTC" time, shown in the rider's own time zone.
function zrlRaceMoment(date,slot){
  const m=/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+(\d\d):(\d\d)\s+UTC/i.exec(slot||''); if(!m) return null;
  let t=Date.parse(date+'T'+m[2]+':'+m[3]+':00Z'); if(Number.isNaN(t)) return null;
  let diff=ZRL_DOW.indexOf(m[1][0].toUpperCase()+m[1].slice(1).toLowerCase())-new Date(t).getUTCDay(); if(diff>3) diff-=7; if(diff<-3) diff+=7;
  return t+diff*86400000;
}
function zrlNextRaceCard(m){
  const t=m.team, weeks=m.weeks||[]; if(!t||!weeks.length) return '';
  const today=new Date().toISOString().slice(0,10), w=weeks.find(x=>x.date>=today); if(!w) return '';
  const at=zrlRaceMoment(w.date,t.slot), now=Date.now();
  const when=at?new Date(at).toLocaleString(undefined,{timeZone:tzZone(),weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit',timeZoneName:'short'})+tzUtcSuffix(at):seasonDay(w.date);
  const left=at?at-now:null;
  const eta=left===null?'':left<0?(left>-5400000?'under way':'today'):left<3600000*20?'in '+Math.max(1,Math.round(left/3600000))+' hour'+(Math.round(left/3600000)===1?'':'s'):'in '+Math.ceil(left/86400000)+' day'+(Math.ceil(left/86400000)===1?'':'s');
  const btn=(v,l)=>`<button onclick="zrlAvail(${w.i},'${w.mine===v?'':v}','','${esc(w.team||'')}')" style="padding:10px 18px;font-size:14px;font-weight:700;border-radius:10px;cursor:pointer;border:1px solid ${w.mine===v?'rgba(var(--accent-rgb),0.7)':'rgba(255,255,255,0.18)'};background:${w.mine===v?'rgba(var(--accent-rgb),0.18)':'transparent'};color:${w.mine===v?'var(--accent)':'#d1d5db'}">${l}</button>`;
  const status=w.picked?'<span style="color:#10B981">🏁 You are in the line-up</span>':w.lineupSet?'<span style="color:#FBBF24">Line-up picked: you are not in it (yet)</span>':'<span style="color:#9ca3af">Your captain has not picked the line-up yet</span>';
  return `<div class="card" style="padding:16px;margin-bottom:12px;border-color:rgba(var(--accent-rgb),0.35)"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 6px">Your next race · race ${w.i+1}</div>
    <div style="font-size:18px;font-weight:800">${esc(when)}</div><div style="font-size:12px;color:#9ca3af;margin:2px 0 8px">${esc(t.name)}${eta?' · '+esc(eta):''}${at?'':' · race time not set yet'}</div>
    <div style="font-size:13px;margin-bottom:10px">${status}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">${ZRL_AVAIL.map(([v,l])=>btn(v,l)).join('')}</div>
    <div style="font-size:11px;color:#8b95a5;margin-top:8px">${w.mine?'Your answer is saved. Tap it again to clear.':'Tell your captain if you can race.'}</div></div>`;
}
function zrlMyCard(){
  const m=zrlMy; if(!m||!m.round) return '';
  const btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px';
  const lbl=x=>`<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:0 0 8px">${x}</div>`;
  const sub=t=>esc([t.division,t.grade,t.regionName,slotLocal(t.slot)].filter(Boolean).join(' · '));
  const out=[];
  m.captainOf.forEach((t,i)=>{
    const a='mt'+i, b='mi'+i; zrlCopies[a]=t.text; zrlCopies[b]=t.ids;
    out.push(`<div class="card" style="padding:14px 16px;margin-bottom:12px;box-shadow:inset 5px 0 0 ${window.uiTeamColor?uiTeamColor(t.id):'transparent'};border-color:rgba(var(--accent-rgb),0.3)">${lbl('⭐ You captain this team')}
      <div style="font-size:15px;font-weight:800">${esc(t.name)}</div><div style="font-size:12px;color:#8b95a5;margin-bottom:8px">${sub(t)}</div>
      <table style="width:100%;border-collapse:collapse;font-size:13px">${t.riders.map((r,j)=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:5px 6px;color:#8b95a5;width:24px">${j+1}</td><td style="padding:5px 6px">${rn(r.name,r.zwid,r.key)}${r.isCaptain?' ⭐':''}${r.reserve?' <span style="color:#9ca3af">(reserve)</span>':''}</td><td style="padding:5px 6px;color:#9ca3af">${esc(r.zwid||'no Zwift ID')}</td><td style="padding:5px 6px">${esc(r.cat||'—')}</td></tr>`).join('')}</table>
      ${zrlLineupHtml(t,m.round.racing)}
      ${t.issues.length?`<div style="font-size:12px;color:#fbbf24;margin-top:8px">To sort out: ${esc(t.issues.join(', '))}. Tell the staff in Discord.</div>`:''}
      <div style="margin-top:10px"><button onclick="zrlCopy('${a}',this)" style="${btn}">Copy team details</button> <button onclick="zrlCopy('${b}',this)" style="${btn}" ${t.ids?'':'disabled'}>Copy Zwift IDs</button></div>
      <div style="margin-top:10px;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button onclick="zrlWtrlMark('${esc(t.id)}',${!t.registered})" style="${btn};${t.registered?'border-color:rgba(16,185,129,0.5);color:#10B981':''}">${t.registered?'✅ Registered on WTRL (tap to undo)':'☐ I have registered on WTRL'}</button>${m.round.wtrlDeadline&&!t.registered?`<span style="font-size:12px;color:#FBBF24">Deadline ${esc(zrlDeadlineText(m.round.wtrlDeadline))}</span>`:''}</div>
      <div style="font-size:11px;color:#9aa3b2;margin-top:8px">Register this team on WTRL (wtrl.racing/zrl) before the deadline: paste the details above. Only you and the staff see Zwift IDs.</div></div>`);
  });
  if((m.teams||[]).length){
    (m.teams).forEach(t=>{
      const mm={...m,team:t,weeks:t.weeks};
      out.push(zrlNextRaceCard(mm));
      out.push(`<div class="card" style="padding:14px 16px;margin-bottom:12px;box-shadow:inset 5px 0 0 ${window.uiTeamColor?uiTeamColor(t.id):'transparent'}">${lbl(m.teams.length>1?'Your team '+(m.teams.indexOf(t)+1)+' of '+m.teams.length:'Your team')}
      <div style="font-size:15px;font-weight:800">${esc(t.name)}</div><div style="font-size:12px;color:#8b95a5;margin-bottom:6px">${sub(t)}${t.captainName?' · captain '+esc(t.captainName):''}</div>
      <div style="font-size:13px;color:#d1d5db">${t.riders.map(r=>esc(r.name)+(r.isCaptain?' ⭐':'')+(r.cat?' ('+esc(r.cat)+')':'')+(r.reserve?' · reserve':'')).join(', ')}</div>${zrlAvailHtml(mm)}</div>`);
    });
  } else if(m.placed&&!m.captainOf.length){
    out.push(`<div class="card" style="padding:14px 16px;margin-bottom:12px;font-size:13px;color:#9ca3af">${lbl('Your team')}You have a place on a team. It will show here when the club publishes the rosters.</div>`);
  } else if(m.signup&&m.signup.in){
    out.push(`<div class="card" style="padding:14px 16px;margin-bottom:12px;font-size:13px;color:#9ca3af">${lbl('Your team')}✅ You're signed up. Nothing more to do right now. The captains form the teams, then your team appears right here (check back after the sign-up deadline). Questions? Ask in Discord.</div>`);
  }
  return out.join('');
}
function zrlTimeline(r){
  const t0=Date.parse(String(r.start||'').slice(0,10)+'T00:00:00Z'); if(!(t0>0)||!(r.weeks>0)) return '';
  const now=Date.now(), day=864e5, ends=i=>t0+i*7*day+day;
  const next=Array.from({length:r.weeks},(_,i)=>i).find(i=>ends(i)>now);
  const ords=n=>n+(n===1?'st':n===2?'nd':n===3?'rd':'th');
  const best=i=>{ let b=null; try{ ((typeof zrlStand!=='undefined'&&zrlStand&&zrlStand.groups)||[]).forEach(g=>g.teams.forEach(t=>{ const w=t.weeks&&t.weeks[i]; if(w&&w.pos&&(b===null||w.pos<b)) b=w.pos; })); }catch(e){} return b; };
  const dots=Array.from({length:r.weeks},(_,i)=>{
    const done=ends(i)<=now, isNext=i===next, c=done?'#22c55e':isNext?'var(--accent)':'#4b5563';
    const when=new Date(t0+i*7*day).toLocaleDateString('en-GB',{timeZone:'UTC',day:'numeric',month:'short'});
    return `<div style="flex:1;min-width:46px;text-align:center"><div style="height:4px;background:${c};border-radius:2px;margin-bottom:6px"></div><div style="font-size:11px;font-weight:${isNext?800:600};color:${isNext?'var(--accent)':done?'#22c55e':'#9ca3af'}">${done?'✓ ':''}Race ${i+1}</div><div style="font-size:10px;color:#6b7280">${when}</div>${best(i)?`<div style="font-size:10px;color:#22c55e;margin-top:2px">🏁 best ${ords(best(i))}</div>`:''}</div>`;
  }).join('');
  const left=next===undefined?'Season complete':next===0&&now<t0?'First race '+Math.max(0,Math.ceil((t0-now)/day))+' days away':'Race '+(next+1)+' of '+r.weeks+' is next';
  return `<div class="card" style="padding:12px 14px;margin-bottom:14px"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#9ca3af;margin-bottom:8px">Season timeline · ${esc(left)}</div><div style="display:flex;gap:4px;overflow-x:auto">${dots}</div></div>`;
}
function renderZrl(d){
  const staff=role==='admin'||role==='mod';
  if(!d.round) return `<div class="card" style="padding:20px;font-size:14px;color:#9ca3af">${window.uiEmpty?uiEmpty('🚀','No ZRL round yet',"We'll announce the next round in Discord when sign-ups open.",'Back to the dashboard',"showTab('dashboard',document.querySelector('.navbtn'))"):"No ZRL round is open right now. We'll announce it in Discord when the next one starts."}</div>${staff?zrlStaffPanel(d):''}`;
  if(staff) return zrlTimeline(d.round)+renderZrlStaff(d);
  const r=d.round, dem=d.demand;
  const closes=r.closesAt?` · sign-ups close ${new Date(r.closesAt).toLocaleString('en-GB',{timeZone:tzZone(),weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})} ${tzLabel()}`:'';
  const h3=x=>`<div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#9ca3af;margin:6px 0 8px">${x}</div>`;
  return `<div style="margin-bottom:16px"><div style="font-size:16px;font-weight:800">${esc(r.name)}</div>
      <div style="font-size:12px;color:#8b95a5">${r.weeks} races from ${esc(seasonDay(r.start))} · ${r.rosterSize} riders a team, ${r.racing} race each week${esc(closes)}</div></div>
    ${zrlTimeline(r)}${zrlHelpCard(zrlMy&&zrlMy.captainOf&&zrlMy.captainOf.length?'captain':'rider')}${zrlMyCard()}<div id="zrl-standings">${zrlStandingsHtml()}</div>${zrlSignupCard(d)}
    ${h3('Where we need riders')}<div class="stat4" style="grid-template-columns:repeat(3,1fr);margin-bottom:16px">${dem.regions.map(x=>zrlDemandCard(x,r)).join('')}</div>
    ${h3('Who is in ('+dem.riders+')'+(staff?' <button onclick="zrlEditStart(\'new\')" style="margin-left:8px;padding:2px 10px;font-size:11px;background:rgba(var(--accent-rgb),0.1);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.3);border-radius:6px;cursor:pointer;text-transform:none">+ Add a rider</button>':''))}${staff?zrlEditorCard(d):''}${zrlPoolTable(d,staff)}
    ${staff?zrlStaffPanel(d):''}`;
}
async function zrlPost(path,body){
  let res,d;
  try{ res=await fetch(path,{method:'POST',headers:tttHeaders(),body:JSON.stringify(body)}); d=await res.json(); }
  catch(e){ alert('Could not reach the server. Please try again.'); return false; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return false; }
  zrlReady=null; loadZrl(); return true;
}
function zrlSubmit(inFlag){
  const regions=[...document.querySelectorAll('.zrl-region:checked')].map(x=>x.value);
  if(inFlag&&!regions.length){ alert('Tick at least one time zone you can race in.'); return; }
  const pref=document.getElementById('zrl-pref');
  zrlPost('/api/zrl/signup',{ in:inFlag, regions, cat:document.getElementById('zrl-cat').value, preferred:pref?pref.value:'', also:[...document.querySelectorAll('.zrl-also:checked')].map(x=>x.value),
    captain:document.getElementById('zrl-captain').checked, comments:document.getElementById('zrl-comments').value,
    name:memberRider.name, zwid:memberRider.id });
}
function zrlWithdraw(){ if(confirm('Withdraw from this round?')) zrlPost('/api/zrl/withdraw',{ name:memberRider.name, zwid:memberRider.id }); }
function zrlStartRound(){
  const name=document.getElementById('zrl-new-name').value.trim(), start=document.getElementById('zrl-new-start').value, closes=document.getElementById('zrl-new-closes').value;
  if(!name||!start){ alert('Enter a round name and the date of the first race.'); return; }
  const carry=!!(document.getElementById('zrl-new-carry')||{}).checked;
  const n=zrlData.round?(zrlData.signups||[]).filter(x=>x.in&&(zrlData.assign||{})[x.key]).length:0;
  if(zrlData.round&&!confirm('Archive "'+zrlData.round.name+'" and start "'+name+'"?\n\n'+(carry?n+' riders stay on their teams.':'Riders start afresh; teams carry over empty.')+'\nThe club channel is told sign-ups are open.')) return;
  zrlPost('/api/zrl/round',{ name, start, closes, carryRiders:carry });
}
function zrlEditRound(){
  const g=id=>document.getElementById(id).value;
  if(!g('zrl-ed-name').trim()||!g('zrl-ed-start')){ alert('Enter a round name and the date of the first race.'); return; }
  zrlPost('/api/zrl/round-edit',{ name:g('zrl-ed-name').trim(), start:g('zrl-ed-start'), closes:g('zrl-ed-closes'), weeks:g('zrl-ed-weeks') });
}
function zrlPublish(on){
  if(!on){ if(confirm('Hide the rosters from riders again?')) zrlPost('/api/zrl/status',{ published:false }); return; }
  if(confirm('Publish the rosters and tell the club in Discord?\n\nOK = publish and announce.\nCancel = choose not to announce.')) zrlPost('/api/zrl/status',{ published:true });
  else if(confirm('Publish the rosters WITHOUT a Discord announcement?')) zrlPost('/api/zrl/status',{ published:true, announce:false });
}
function zrlSetOpen(open){ zrlPost('/api/zrl/status',{ open }); }
function zrlAddTeam(){
  const box=document.getElementById('zrl-teams'); if(!box||!zrlData||!zrlData.round) return;
  const tmp=document.createElement('div'); tmp.innerHTML=zrlStaffPanel({round:{...zrlData.round,teams:[{name:'',region:zrlData.round.regions[0].id,slot:'',captain:''}]}});
  box.appendChild(tmp.querySelector('#zrl-teams .zt-row'));
}
function zrlSaveTeams(){
  const teams=[...document.querySelectorAll('#zrl-teams .zt-row')].map(row=>({
    name:row.querySelector('.zt-name').value.trim(), region:row.querySelector('.zt-region').value,
    slot:row.querySelector('.zt-slot').value.trim(), captain:row.querySelector('.zt-cap').value.trim() })).filter(t=>t.name||t.slot||t.captain);
  zrlPost('/api/zrl/teams',{ teams });
}
async function loadZrl(){
  const el=document.getElementById('zrl-root'); if(!el) return;
  try{
    const res=await fetch('/api/zrl',{headers:tttHeaders()});
    const d=await res.json();
    if(!res.ok) throw new Error(d.error||('HTTP '+res.status));
    zrlMy=null;
    if(role==='member'&&sessionStorage.getItem('token')){
      try{ const r2=await fetch('/api/zrl/mine',{headers:tttHeaders()}); if(r2.ok) zrlMy=await r2.json(); }catch(e){ /* the page works without it */ }
    }
    zrlData=d; el.innerHTML=renderZrl(d); if(document.getElementById('zg-body')) zrlGridApply(); if(!(role==='admin'||role==='mod')) zrlStandLoad();
  }catch(e){ el.innerHTML=`<div class="card" style="padding:16px;font-size:13px;color:#f87171">Could not load ZRL: ${esc(e.message)}</div>`; }
}

// ── TTT Season page ────────────────────────────────────────
function renderSeasonBody(d){
  const t=d.totals;
  if(!t.weeks) return `<div class="card" style="padding:20px;font-size:14px;color:#9ca3af">${d.season.id==='all'?'No finished weeks yet. The season builds up as each week\'s line-ups and results are entered.':'No finished weeks in this season yet.'}</div>`;
  const me=(memberRider&&memberRider.name||'').toLowerCase();
  const stat=(label,val)=>`<div class="card" style="padding:14px 16px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:6px">${label}</div><div style="font-size:24px;font-weight:900;color:var(--accent)">${esc(val)}</div></div>`;
  const th=(h,right)=>`<th style="padding:8px 10px;text-align:${right?'right':'left'};font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;white-space:nowrap">${h}</th>`;
  const td=(v,right,extra='')=>`<td style="padding:8px 10px;text-align:${right?'right':'left'};font-size:13px;${extra}">${v}</td>`;
  const table=(head,rows)=>`<div class="card" style="margin-bottom:20px;overflow-x:auto"><table style="width:100%;border-collapse:collapse"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
  const h3=x=>`<div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#9ca3af;margin:6px 0 8px">${x}</div>`;
  const teamRows=d.teams.map(x=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)">${td('<b>'+esc(x.name)+'</b>')}${td(x.weeks,true)}${td(x.best?ordinal(x.best):'—',true)}${td(x.avgPosition==null?'—':x.avgPosition,true)}${td(x.podiums||'—',true,x.podiums?'color:#FBBF24;font-weight:700':'')}${td(x.dnfs||'—',true)}</tr>`).join('');
  const riderRows=d.riders.map(x=>`<tr style="border-top:1px solid rgba(255,255,255,0.05);${x.name.toLowerCase()===me?'background:rgba(var(--accent-rgb),0.08)':''}">${td(rnName(x.name)+(x.name.toLowerCase()===me?' ★':''))}${td(x.weeks,true)}${td(x.captain||'—',true)}${td(x.podiums||'—',true,x.podiums?'color:#FBBF24;font-weight:700':'')}</tr>`).join('');
  const weekCards=d.weeks.map(w=>`<div class="card" style="padding:14px 16px;margin-bottom:10px">
      <div style="font-weight:700;font-size:14px;margin-bottom:6px">${esc(w.title)}</div>
      ${w.teams.map(x=>`<div style="padding:6px 0;border-top:1px solid rgba(255,255,255,0.05);font-size:13px">
        <div><b>${esc(x.name)}</b> <span style="color:#8b95a5">${esc([x.zone,x.level].filter(Boolean).join(' · '))}</span> — ${x.result?`<span style="color:#10B981;font-weight:700">${esc(tttResultText(x.result))}</span>`:'<span style="color:#8b95a5">no result entered</span>'}</div>
        <div style="color:#9ca3af;font-size:12px;margin-top:2px">${x.riders.map(n=>(n===x.captain?'⭐ ':'')+(n.toLowerCase()===me?'<b style="color:var(--accent)">'+esc(n)+'</b>':esc(n))).join(', ')||'—'}</div></div>`).join('')}
    </div>`).join('');
  return `<div class="stat4" style="margin-bottom:20px">${stat('Weeks',t.weeks)}${stat('Riders',t.riders)}${stat('Avg riders / week',t.avgPerWeek)}${stat('Podiums',t.podiums)}</div>
    ${h3('Teams')}${table(th('Team')+th('Weeks',1)+th('Best',1)+th('Avg place',1)+th('Podiums',1)+th('DNF',1),teamRows)}
    ${h3('Riders'+(t.riders>d.riders.length?` (top ${d.riders.length} of ${t.riders})`:''))}${table(th('Rider')+th('Weeks',1)+th('Captain',1)+th('Podiums',1),riderRows)}
    ${h3('Week by week')}${weekCards}`;
}
// A season is a name and a start date; it runs until the next one starts.
let seasonId=null; // null = the latest season
const seasonDay=iso=>new Date(iso+'T12:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
const dayBefore=iso=>new Date(Date.parse(iso+'T12:00:00Z')-86400000).toISOString().slice(0,10);
function renderSeason(d){
  const s=d.season;
  const range=s.id==='all'?'Every week so far':`${s.start?seasonDay(s.start):'The beginning'} – ${s.end?seasonDay(dayBefore(s.end)):'now'}`;
  const picker=d.seasons.length>1?`<select onchange="loadSeason(this.value)" style="width:auto;padding:6px 10px;font-size:13px;background:#0f1623;color:white;border:1px solid rgba(255,255,255,0.15);border-radius:8px">${d.seasons.map(x=>`<option value="${esc(x.id)}" ${x.id===s.id?'selected':''}>${esc(x.name)}</option>`).join('')}</select>`:'';
  const head=`<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px"><div style="font-size:16px;font-weight:800">${esc(s.name)}</div>${picker}<div style="font-size:12px;color:#8b95a5">${esc(range)}</div></div>`;
  const staff=role==='admin'||role==='mod';
  const defined=d.seasons.filter(x=>x.id!=='all'&&x.id!=='before');
  const weekDate=(typeof tttData!=='undefined'&&tttData&&tttData.week&&tttData.week.date)||new Date().toISOString().slice(0,10);
  const manage=staff?`<div class="card" style="padding:14px 16px;margin-top:20px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5">Seasons (staff)</div><button onclick="tttExport('results',seasonId||'')" class="tab" style="font-size:12px">⬇ This season's results (CSV)</button></div>
      ${defined.length?defined.map(x=>`<div style="display:flex;align-items:center;gap:10px;font-size:13px;padding:4px 0"><span style="flex:1"><b>${esc(x.name)}</b> <span style="color:#8b95a5">from ${esc(seasonDay(x.start))}</span></span><button data-id="${esc(x.id)}" data-name="${esc(x.name)}" onclick="removeSeasonUi(this.dataset.id,this.dataset.name)" style="padding:4px 10px;font-size:11px;background:rgba(239,68,68,0.1);color:#f87171;border:1px solid rgba(239,68,68,0.25);border-radius:6px">Remove</button></div>`).join(''):'<div style="font-size:12px;color:#8b95a5;margin-bottom:6px">No seasons yet, so this page covers every week.</div>'}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
        <input id="season-name" class="inp" maxlength="40" placeholder="e.g. Season ${defined.length+(d.seasons.some(x=>x.id==='before')?2:1)}" style="flex:1;min-width:150px"/>
        <input id="season-start" type="date" class="inp" value="${esc(weekDate)}" style="width:auto"/>
        <button class="btn-cyan" style="width:auto;padding:8px 16px" onclick="addSeasonUi()">Start new season</button>
      </div>
      <div style="font-size:11px;color:#9aa3b2;margin-top:8px">A season runs until the next one starts. Weeks before the first season show as "Earlier weeks". Nothing is deleted when you add or remove a season.</div>
    </div>`:'';
  return head+renderSeasonBody(d)+manage;
}
async function seasonCall(path,body){
  let res,d;
  try{ res=await fetch(path,{method:'POST',headers:tttHeaders(),body:JSON.stringify(body)}); d=await res.json(); }
  catch(e){ alert('Could not reach the server. Please try again.'); return false; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return false; }
  return true;
}
async function addSeasonUi(){
  const name=document.getElementById('season-name').value.trim(), start=document.getElementById('season-start').value;
  if(!name||!start){ alert('Enter a season name and a start date.'); return; }
  if(await seasonCall('/api/ttt/seasons',{name,start})){ seasonId=start; loadSeason(); }
}
async function removeSeasonUi(id,name){
  if(!confirm('Remove "'+name+'"? Its weeks move into the season before it. No results are deleted.')) return;
  if(await seasonCall('/api/ttt/seasons/remove',{id})){ seasonId=null; loadSeason(); }
}
async function loadSeason(id){
  if(id!==undefined) seasonId=id;
  const el=document.getElementById('season-root'); if(!el) return;
  try{
    const res=await fetch('/api/ttt/season'+(seasonId?'?season='+encodeURIComponent(seasonId):''),{headers:tttHeaders()});
    const d=await res.json();
    if(!res.ok) throw new Error(d.error||('HTTP '+res.status));
    el.innerHTML=renderSeason(d);
  }catch(e){ el.innerHTML=`<div class="card" style="padding:16px;font-size:13px;color:#f87171">Could not load the season: ${esc(e.message)}</div>`; }
}

// ── My TTT (profile page) ──────────────────────────────────
function myTttLine(label,html){return `<div style="display:flex;gap:10px;font-size:13px;margin-top:6px"><div style="width:110px;flex:none;color:#8b95a5">${label}</div><div>${html}</div></div>`;}
function renderMyTtt(m){
  const w=m.week;
  const card=(inner)=>`<div class="card" style="padding:16px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:10px">🏁 My TTT</div>${inner}</div>`;
  const goBtn=(t)=>`<button class="btn-cyan" style="width:auto;padding:8px 16px;margin-top:12px" onclick="showTab('ttt',[...document.querySelectorAll('#main-nav .navbtn')].find(b=>b.textContent.includes('TTT Week')))">${t}</button>`;
  let body='';
  if(!w) body=window.uiEmpty?uiEmpty('🏁','No TTT week is open yet','Sign-ups open each week; we will tell you in Discord. Meanwhile there is a social ride to join.','Find a ride',"showTab('rides',[...document.querySelectorAll('.navbtn')].find(b=>/Social Rides/.test(b.textContent)))"):'<div style="font-size:13px;color:#9ca3af">No TTT week is open yet.</div>';
  else{
    const closes=w.open&&w.closesAt?` · sign-ups close ${esc(new Date(w.closesAt).toLocaleString('en-GB',{timeZone:tzZone(),weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))} ${tzLabel()}`:'';
    body+=`<div style="font-size:14px;font-weight:700">${esc(w.title)}<span style="font-weight:400;color:#9ca3af;font-size:12px">${closes}</span></div>`;
    const s=m.signup;
    if(!s){
      body+=`<div style="font-size:13px;color:#FBBF24;margin-top:8px">You haven't signed up for this week.</div>`+(w.open?(m.repeat?`<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;align-items:center"><button class="btn-cyan" style="width:auto;padding:8px 16px" onclick="tttRunItBack()">🔁 Run it back</button><span style="font-size:12px;color:#9ca3af">${esc(tttRepeatText(m.repeat))}</span></div>`:'')+goBtn(m.repeat?'Or sign up fresh →':'Sign up →'):`<div style="font-size:12px;color:#8b95a5;margin-top:6px">Sign-ups are closed.</div>`);
    }else if(!s.available){
      body+=`<div style="font-size:13px;color:#9ca3af;margin-top:8px">You've told us you're <b>not available</b> this week.</div>`+(w.open?goBtn('Change my sign-up →'):'');
    }else if(m.teams.length){
      body+=m.teams.map(t=>`<div style="margin-top:10px;padding:10px 12px;border:1px solid rgba(16,185,129,0.3);border-radius:8px;background:rgba(16,185,129,0.06)">
        <div style="font-weight:700">✅ ${esc(t.name)}${t.iAmCaptain?' · ⭐ You are captain':''}</div>
        ${myTttLine('Zone / level',esc([t.zone,t.level].filter(Boolean).join(' · ')||'—'))}
        ${myTttLine('Captain',t.iAmCaptain?'You':esc(t.captain||'Not chosen yet'))}
        ${myTttLine('Teammates',t.mates.length?t.mates.map(esc).join(', '):'—')}
        ${t.result?myTttLine('Result','🏁 '+esc(tttResultText(t.result))):''}
      </div>`).join('');
    }else if(m.waitlist){
      body+=`<div style="font-size:13px;color:#FBBF24;margin-top:8px">⏳ You're <b>#${m.waitlist}</b> on the waitlist. If a place opens up you'll be moved in automatically.</div>`;
    }else{
      body+=`<div style="font-size:13px;color:#10B981;margin-top:8px">✅ You're signed up.${w.published?'':' Line-ups are published after sign-ups close.'}</div>`;
    }
    if(s){
      body+=`<div style="margin-top:10px">${myTttLine('Your picks',s.preferred.length?s.preferred.map(esc).join(', '):'No preference')}${myTttLine('Style',esc(TTT_STYLE_LABEL[s.style]||s.style||'—'))}${s.captain?myTttLine('Volunteer','⭐ Happy to captain'):''}</div>`;
      if(w.open&&s.available) body+=goBtn('Update my sign-up →');
    }
  }
  if(m.history.length){
    body+=`<div style="margin-top:16px;font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5">Previous weeks</div>
      <table style="width:100%;font-size:12px;margin-top:6px"><tbody>${m.history.map(h=>`<tr style="border-top:1px solid rgba(255,255,255,0.05)"><td style="padding:6px 8px 6px 0;color:#9ca3af;white-space:nowrap">${esc(h.date)}</td><td style="padding:6px 8px">${h.teams.map(t=>esc(t.name)+(t.result?' — '+esc(tttResultText(t.result)):'')).join('<br>')}</td></tr>`).join('')}</tbody></table>`;
  }
  return card(body);
}
// "Your season": the ZRL, TTT, social-ride and ride-cover record in one card at the top of the profile.
async function loadMySeason(){
  const el=document.getElementById('my-season'); if(!el) return;
  if(!sessionStorage.getItem('sso')){ el.innerHTML=''; return; }   // My TTT already tells guests to sign in
  try{
    const res=await fetch('/api/me/season',{headers:tttHeaders()}); const d=await res.json();
    if(!res.ok) throw new Error(d.error||('HTTP '+res.status));
    el.innerHTML=renderMySeason(d);
  }catch(e){ el.innerHTML=''; }   // the profile works without it
}
async function shareSeason(btn){
  btn.disabled=true;
  try{ const res=await fetch('/api/me/season/share',{method:'POST',headers:{...tttHeaders(),'Content-Type':'application/json'},body:'{}'}); const d=await res.json(); if(!res.ok) throw new Error(d.error||('HTTP '+res.status)); btn.textContent=d.ok?'✅ Shared':'Could not post, try later'; }
  catch(e){ alert(e.message); btn.disabled=false; }
}
function renderMySeason(d){
  const z=d.zrl, t=d.ttt, r=d.rides, c=d.cover;
  const tile=(label,big,sub,col)=>`<div class="card" style="padding:14px 16px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:${col};margin-bottom:6px">${label}</div><div style="font-size:24px;font-weight:900">${big}</div><div style="font-size:12px;color:#9ca3af;margin-top:4px">${sub}</div></div>`;
  const plural=(n,w)=>n+' '+w+(n===1?'':'s');
  const zrlTile=!z?tile('🚀 ZRL','—','No round yet','var(--accent)')
    :!z.placed?tile('🚀 ZRL','—','Not on a team this round','var(--accent)')
    :tile('🚀 ZRL',`${z.picked}<span style="font-size:14px;color:#8b95a5"> of ${z.races}</span>`,`${z.races?'races picked for':'No races yet'}${z.answered?` · said yes ${z.yes}×`:''}${z.points?` · team ${z.points} pts`:''}`,'var(--accent)');
  const tttTile=tile('🏁 TTT',t?t.weeks:0,t&&t.weeks?`${plural(t.weeks,'week')} raced${t.podiums?` · ${plural(t.podiums,'podium')}`:''}${t.captain?` · captain ${t.captain}×`:''}`:'No weeks yet this season','#FBBF24');
  const rideTile=tile('🚴 Social rides',r?r.attended:0,r&&r.rsvps?`${plural(r.rsvps,'RSVP')}${r.rsvps>r.attended?` · ${r.rsvps-r.attended} coming up`:''}`:'RSVP to a ride to start','#10B981');
  const next=c&&c.upcoming&&c.upcoming[0];
  const coverTile=tile('🧭 Ride cover',c?c.past:0,c&&c.past?`${plural(c.led,'ride')} led · ${c.swept} swept`:(next?'None yet':'Lead or sweep a ride'),'#A78BFA')
    .replace('</div></div>',next?`</div><div style="font-size:11px;color:#A78BFA;margin-top:4px">Next: ${esc(next.role)} · ${esc(next.title)} · ${esc(new Date(next.startMs).toLocaleDateString(undefined,{timeZone:tzZone(),weekday:'short',day:'numeric',month:'short'}))}</div></div>`:'</div></div>');
  const hl=d.highlights&&d.highlights.length?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">${d.highlights.map(h=>`<span style="font-size:12px;padding:3px 10px;border-radius:99px;background:rgba(var(--accent-rgb),0.08);border:1px solid rgba(var(--accent-rgb),0.25)">${esc(h)}</span>`).join('')}</div>`:'';
  return `<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;letter-spacing:.08em;margin-bottom:8px">⭐ Your season</div>
    ${window.uiSeasonVisual?uiSeasonVisual(d):''}<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px">${zrlTile}${tttTile}${rideTile}${coverTile}</div>${hl}
    <div style="margin-top:10px"><button onclick="shareSeason(this)" style="padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer">📣 Share my season in Discord</button></div>`;
}
async function loadMyTtt(){
  const el=document.getElementById('my-ttt'); if(!el) return;
  if(!sessionStorage.getItem('sso')){
    el.innerHTML='<div class="card" style="padding:16px;font-size:13px;color:#9ca3af">🔒 Sign out and use <b>Sign in with your cryogen.team account</b> to see your personal TTT status here.</div>';
    return;
  }
  el.innerHTML='<div class="card" style="padding:16px;font-size:13px;color:#8b95a5">Loading your TTT status…</div>';
  try{
    const res=await fetch('/api/ttt/mine',{headers:tttHeaders()});
    const d=await res.json();
    if(!res.ok) throw new Error(d.error||('HTTP '+res.status));
    el.innerHTML=renderMyTtt(d);
  }catch(e){ el.innerHTML=`<div class="card" style="padding:16px;font-size:13px;color:#f87171">Could not load your TTT status: ${esc(e.message)}</div>`; }
}

function renderMyZrl(m){
  const card=inner=>`<div class="card" style="padding:16px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:10px">🚀 My ZRL</div>${inner}</div>`;
  const goBtn=t=>`<button class="btn-cyan" style="width:auto;padding:8px 16px;margin-top:12px" onclick="showTab('zrl',[...document.querySelectorAll('#main-nav .navbtn')].find(b=>b.textContent.includes('ZRL')))">${t}</button>`;
  if(!m.round) return card('<div style="font-size:13px;color:#9ca3af">No ZRL round is open right now. We\'ll announce the next one in Discord.</div>');
  const r=m.round, s=m.signup, zone=ids=>(ids||[]).map(id=>({eu:'Europe',am:'Americas',ap:'Asia-Pacific'}[id]||id)).join(', ')||'—';
  let body=`<div style="font-size:14px;font-weight:700">${esc(r.name)}<span style="font-weight:400;color:#9ca3af;font-size:12px"> · ${r.weeks} races from ${esc(seasonDay(r.start))}</span></div>`;
  (m.captainOf||[]).forEach(t=>{
    body+=`<div style="margin-top:10px;padding:10px 12px;border:1px solid rgba(var(--accent-rgb),0.3);border-radius:8px;background:rgba(var(--accent-rgb),0.06)"><div style="font-weight:700">⭐ You captain ${esc(t.name)}</div>
      ${myTttLine('Team',esc([t.division,t.grade,t.regionName,slotLocal(t.slot)].filter(Boolean).join(' · ')||'—'))}${myTttLine('Riders',t.riders.length+' of '+r.rosterSize)}
      <div style="font-size:12px;color:#9ca3af;margin-top:6px">Open ZRL to copy your team's details for WTRL registration.</div></div>`;
  });
  if(m.team){
    const t=m.team;
    body+=`<div style="margin-top:10px;padding:10px 12px;border:1px solid rgba(16,185,129,0.3);border-radius:8px;background:rgba(16,185,129,0.06)"><div style="font-weight:700">✅ ${esc(t.name)}</div>
      ${myTttLine('Team',esc([t.division,t.grade,t.regionName].filter(Boolean).join(' · ')||'—'))}${myTttLine('Race time',esc(t.slot?slotLocal(t.slot):'To be confirmed'))}
      ${myTttLine('Captain',esc(t.captainName||'Not chosen yet'))}${myTttLine('Teammates',t.riders.length?t.riders.map(x=>rnName(x.name)+(x.reserve?' (reserve)':'')).join(', '):'—')}</div>`;
  } else if(m.placed&&!(m.captainOf||[]).length){
    body+=`<div style="font-size:13px;color:#10B981;margin-top:10px">✅ You have a place on a team. It will show here when the club publishes the rosters.</div>`;
  } else if(s&&s.in&&!m.placed){
    body+=`<div style="font-size:13px;color:#10B981;margin-top:10px">✅ You're signed up. Teams are still being formed, so yours will show here soon.</div>`;
  }
  if(!s){
    body+=`<div style="font-size:13px;color:#FBBF24;margin-top:10px">You haven't signed up for this round.</div>`+(r.open?goBtn('Sign up →'):`<div style="font-size:12px;color:#8b95a5;margin-top:6px">Sign-ups are closed.</div>`);
  } else if(!s.in){
    body+=`<div style="font-size:13px;color:#9ca3af;margin-top:10px">You've told us you're <b>not racing</b> this round.</div>`+(r.open?goBtn('Change my sign-up →'):'');
  } else {
    body+=`<div style="margin-top:10px">${myTttLine('Time zones',esc(zone(s.regions)))}${myTttLine('Category',esc(s.cat||'—'))}${myTttLine('Commitment',s.commit==='reserve'?'Reserve / rotation rider':'Full season')}</div>`;
    if(r.open) body+=goBtn('Update my sign-up →');
  }
  return card(body);
}
async function loadMyZrl(){
  const el=document.getElementById('my-zrl'); if(!el) return;
  if(!sessionStorage.getItem('sso')){ el.innerHTML=''; return; }   // My TTT already tells guests to sign in
  el.innerHTML='<div class="card" style="padding:16px;font-size:13px;color:#8b95a5">Loading your ZRL status…</div>';
  try{
    const res=await fetch('/api/zrl/mine',{headers:tttHeaders()});
    const d=await res.json();
    if(!res.ok) throw new Error(d.error||('HTTP '+res.status));
    el.innerHTML=renderMyZrl(d);
  }catch(e){ el.innerHTML=`<div class="card" style="padding:16px;font-size:13px;color:#f87171">Could not load your ZRL status: ${esc(e.message)}</div>`; }
}

// ── Club results (ZwiftRacing.app, CRYO-GEN riders only; see lib/clubresults.js) ──
async function loadResults(){
  const el=document.getElementById('results-body'), hdr=document.getElementById('results-header');
  if(!el) return;
  try{
    const r=await fetch('/api/results',{headers:tttHeaders()});
    if(r.status===401){ el.innerHTML='<div style="padding:14px 18px;font-size:13px;color:#8b95a5">Sign in to see club results.</div>'; return; }
    const d=await r.json(); if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
    if(hdr) hdr.textContent='Recent results · CRYO-GEN riders';
    const staff=role==='admin'||role==='mod', canAdd=staff||d.canAdd;
    const fmtT=t=>{ if(t==null) return ''; const s=Math.round(Number(t)); return Math.floor(s/3600)?`${Math.floor(s/3600)}:${String(Math.floor(s%3600/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`:`${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`; };
    const ev=d.events.map(e=>`<div style="padding:12px 18px;border-bottom:1px solid rgba(255,255,255,0.06)">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><b style="font-size:13px">${esc(e.title)} <span title="Results read straight from ZwiftRacing.app, not typed in" style="font-size:10px;font-weight:700;color:#22c55e;border:1px solid rgba(34,197,94,0.4);border-radius:8px;padding:0 6px;margin-left:4px">✓ Verified</span></b><span style="font-size:11px;color:#8b95a5">${e.time?new Date(e.time*1000).toISOString().slice(0,10):''} · ${e.riders.length} of ${e.field} ours</span></div>
        ${e.riders.length?`<div style="margin-top:6px;display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:4px">${e.riders.map(x=>`<div style="font-size:12px"><span style="color:${catColor(x.cat)};font-weight:700">${x.catPos?('#'+x.catPos+' '+esc(x.cat||'')):x.pos?('#'+x.pos):'✓'}</span> ${esc(x.name)} <span style="color:#8b95a5">${fmtT(x.time)}</span>${kudosBtn(e,x)}</div>`).join('')}</div>`:'<div style="font-size:12px;color:#8b95a5;margin-top:4px">No CRYO-GEN finishers.</div>'}
        <div style="font-size:11px;margin-top:4px"><a href="https://www.zwiftracing.app/events/${esc(e.id)}" target="_blank" rel="noopener">Full results ↗</a>${staff?` · <a href="#" onclick="resultsRemove('${esc(e.id)}');return false" style="color:#8b95a5">remove</a>`:''}</div></div>`).join('');
    const add=canAdd?`<div style="padding:12px 18px;border-top:1px solid rgba(255,255,255,0.07)">
        ${d.keySet?'':'<div style="font-size:12px;color:#f87171;margin-bottom:6px">ZWIFTRACING_API_KEY is not set in Hostinger, so results cannot be fetched.</div>'}
        <div style="display:flex;gap:8px;flex-wrap:wrap"><input id="results-add" placeholder="Paste a Zwift, ZwiftPower or ZwiftRacing.app event link" style="flex:1;min-width:220px"><button class="btn" onclick="resultsAdd(this)">Add results</button></div>
        <div id="results-msg" style="font-size:12px;color:#8b95a5;margin-top:6px">${d.queue&&d.queue.length?`Waiting for results: ${d.queue.map(q=>esc(q.id)).join(', ')} (fetched automatically).`:'Ladder and DIRT races with an event link are added by themselves after the race.'}</div>
        ${role==='admin'?`<label style="font-size:12px;display:block;margin-top:6px"><input type="checkbox" ${d.settings&&d.settings.post?'checked':''} onchange="resultsPost(this.checked)"> Post new results to the club's Discord channel</label>`:''}</div>`:'';
    let lb='';
    try{ const lr=await fetch('/api/results/leaderboard',{headers:tttHeaders()}); if(lr.ok){ const L=await lr.json();
      const col=(t,rows,k)=>`<div style="flex:1;min-width:160px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:4px">${t}</div>${rows.length?rows.slice(0,5).map((x,i)=>`<div style="font-size:12px">${i+1}. ${esc(x.name)} <b>${x[k]}</b></div>`).join(''):'<div style="font-size:12px;color:#8b95a5">–</div>'}</div>`;
      const mo=L.month&&L.month.length?`<div style="margin-bottom:10px"><div style="font-size:12px;font-weight:700;margin-bottom:4px">📅 ${esc(L.monthName||'This month')} points <span style="font-weight:400;color:#8b95a5">· 3 a finish, +1 top 10, +4/+6/+10 for a podium</span></div>${L.month.slice(0,10).map((x,i)=>`<div style="font-size:12px;${typeof memberRider!=='undefined'&&memberRider&&String(memberRider.id)===String(x.zwid)?'color:var(--accent);font-weight:700':''}">${i===0?'🥇':i===1?'🥈':i===2?'🥉':(i+1)+'.'} ${esc(x.name)} <b>${x.points}</b> <span style="color:#8b95a5">(${x.races} race${x.races===1?'':'s'})</span></div>`).join('')}</div>`:'';
      if(L.riders) lb=`<div style="padding:12px 18px;border-bottom:1px solid rgba(255,255,255,0.07)"><div style="font-size:12px;font-weight:700;margin-bottom:6px">🏆 Season leaderboard <span style="font-weight:400;color:#8b95a5">since ${esc(L.since)} · ${L.riders} riders</span></div>${mo}<div style="display:flex;gap:16px;flex-wrap:wrap">${col('Most races',L.races,'races')}${col('Podiums',L.podiums,'podiums')}${col('Wins',L.wins,'wins')}</div></div>`; } }catch(e){}
    let me='';
    try{ const mr=await fetch('/api/me/results',{headers:tttHeaders()}); if(mr.ok){ const M=(await mr.json()).results; if(M.length) me=`<div style="padding:10px 18px;border-bottom:1px solid rgba(255,255,255,0.07);font-size:12px"><b>My results</b> · ${M.length} race${M.length===1?'':'s'}: ${M.slice(0,4).map(x=>`${x.catPos?('#'+x.catPos+' '+esc(x.cat||'')):x.pos?('#'+x.pos):'✓'} ${esc(x.title)}`).join(' · ')}</div>`; } }catch(e){}
    el.innerHTML=lb+me+(ev||'<div style="padding:14px 18px;font-size:13px;color:#8b95a5">No results yet.</div>')+add;
  }catch(e){ el.innerHTML=`<div style="padding:14px 18px;font-size:13px;color:#f87171">Could not load results: ${esc(e.message)}</div>`; }
}
function kudosBtn(e,x){ const k=(e.kudos||{})[x.zwid]||{n:0,mine:false}, me=typeof memberRider!=='undefined'&&memberRider&&String(memberRider.id)===String(x.zwid);
  if(role!=='member'&&!k.n) return ''; if(role!=='member'||me) return k.n?` <span title="Kudos" style="font-size:11px">👏 ${k.n}</span>`:'';
  return ` <button type="button" class="kudos-btn" data-e="${esc(e.id)}" data-z="${esc(x.zwid)}" aria-pressed="${k.mine}" title="${k.mine?'Take your kudos back':'Give kudos'}" onclick="kudosGive(this)" style="font-size:11px;padding:0 6px;border-radius:10px;border:1px solid ${k.mine?'var(--accent)':'rgba(255,255,255,0.15)'};background:${k.mine?'rgba(var(--accent-rgb),0.15)':'transparent'};color:inherit;cursor:pointer">👏 ${k.n||''}</button>`; }
async function kudosGive(b){ b.disabled=true; try{ const r=await fetch('/api/results/kudos',{method:'POST',headers:{...tttHeaders(),'Content-Type':'application/json'},body:JSON.stringify({event:b.dataset.e,zwid:b.dataset.z})}); const d=await r.json(); if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
    b.setAttribute('aria-pressed',d.mine); b.textContent='👏 '+(d.n||''); b.style.borderColor=d.mine?'var(--accent)':'rgba(255,255,255,0.15)'; b.style.background=d.mine?'rgba(var(--accent-rgb),0.15)':'transparent'; b.title=d.mine?'Take your kudos back':'Give kudos'; }catch(e){ alert(e.message); } finally{ b.disabled=false; } }
// 💪 Ride On: after a social ride, members cheer the riders they shared it with (like the 👏 kudos on results). The server decides who may
// (you must have been going, within 30 days) and sends only counts and your own ticks, never anyone's Zwift ID.
let rideOnData=null,rideOnLoading=false;
async function loadRideOn(force){
  if(role!=='member'){ rideOnData=null; renderRideOn(); return; }
  if(rideOnData&&!force){ renderRideOn(); return; }
  if(rideOnLoading) return; rideOnLoading=true;
  try{ const r=await fetch('/api/rides/rideon',{headers:tttHeaders()}); if(r.ok) rideOnData=await r.json(); }catch(e){} finally{ rideOnLoading=false; }
  renderRideOn();
}
function renderRideOn(){
  const list=document.getElementById('rides-list'); if(!list) return;
  let el=document.getElementById('rideon-card');
  const d=rideOnData, ids=d?Object.keys(d.rides).sort((a,b)=>String(d.rides[b].date).localeCompare(String(d.rides[a].date))):[];
  if(!ids.length){ if(el) el.remove(); return; }
  if(!el){ el=document.createElement('div'); el.id='rideon-card'; list.parentNode.insertBefore(el,list); }
  el.className='card'; el.style.cssText='padding:16px;margin-bottom:16px';
  el.innerHTML=`<div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:baseline;margin-bottom:8px"><div style="font-size:14px;font-weight:700">💪 Ride On</div>${d.received?`<div style="font-size:12px;color:#8b95a5">You got <b>${d.received}</b> Ride On${d.received===1?'':'s'} in the last 30 days</div>`:''}</div>
    <div style="font-size:12px;color:#8b95a5;margin-bottom:10px">Tap a rider you shared a ride with to say Ride On. Tap again to take it back.</div>`
    +ids.map(id=>{ const r=d.rides[id]; return `<div style="margin-bottom:10px"><div style="font-size:12px;font-weight:700;margin-bottom:5px">${esc(r.title)} <span style="color:#8b95a5;font-weight:400">· ${esc(new Date(r.date+'T00:00:00').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'}))}</span></div>
      <div style="display:flex;flex-wrap:wrap;gap:5px">${r.riders.length?r.riders.map(x=>`<button type="button" class="rideon-btn" data-ride="${esc(id)}" data-name="${esc(x.name)}" aria-pressed="${x.mine}" title="${x.mine?'Take your Ride On back':'Give a Ride On'}" onclick="rideOnGive(this)" style="font-size:11px;padding:2px 10px;border-radius:99px;border:1px solid ${x.mine?'var(--accent)':'rgba(255,255,255,0.15)'};background:${x.mine?'rgba(var(--accent-rgb),0.15)':'transparent'};color:inherit;cursor:pointer">💪 ${esc(x.name)}${x.n?` · ${x.n}`:''}</button>`).join(''):'<span style="font-size:12px;color:#8b95a5">You were the only rider on this one.</span>'}</div></div>`; }).join('');
}
async function rideOnGive(b){
  b.disabled=true;
  try{
    const r=await fetch('/api/rides/rideon',{method:'POST',headers:{...tttHeaders(),'Content-Type':'application/json'},body:JSON.stringify({rideId:b.dataset.ride,name:b.dataset.name})});
    const d=await r.json(); if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
    const row=rideOnData&&rideOnData.rides[b.dataset.ride]&&rideOnData.rides[b.dataset.ride].riders.find(x=>x.name===b.dataset.name);
    if(row){ row.n=d.n; row.mine=d.mine; }
    renderRideOn();
  }catch(e){ alert(e.message); b.disabled=false; }
}
async function resultsAdd(b){ const i=document.getElementById('results-add'), m=document.getElementById('results-msg'); b.disabled=true; m.textContent='Fetching…';
  try{ const r=await fetch('/api/results/add',{method:'POST',headers:{...tttHeaders(),'Content-Type':'application/json'},body:JSON.stringify({event:i.value})}); const d=await r.json(); if(!r.ok) throw new Error(d.error||('HTTP '+r.status)); if(d.fetched) await loadResults(); else m.textContent=d.note; }
  catch(e){ m.textContent=e.message; } finally{ b.disabled=false; } }
async function resultsRemove(id){ if(!confirm('Remove this event from the results?')) return; await fetch('/api/results/remove',{method:'POST',headers:{...tttHeaders(),'Content-Type':'application/json'},body:JSON.stringify({event:id})}); loadResults(); }
async function resultsPost(on){ await fetch('/api/results/settings',{method:'POST',headers:{...tttHeaders(),'Content-Type':'application/json'},body:JSON.stringify({post:on})}); }

function renderAutoResults(results){
  const el=document.getElementById('results-body');
  const hdr=document.getElementById('results-header');
  if(!el) return;
  if(hdr) hdr.textContent='Recent Results — Live from ZwiftPower';
  el.innerHTML=results.map(ev=>{
    const type=ev.eventType||'';
    const icon=type.includes('TEAM_TIME')?'⏱️ TTT':type.includes('TIME_TRIAL')?'⏱️ TT':type.includes('RACE')?'🏁':'🚴';
    const cats=(ev.categories||[]).map(c=>{
      const col=catColor(c.cat);
      return '<span style="display:inline-flex;align-items:center;gap:4px;margin:1px 2px;padding:2px 7px;border-radius:4px;background:'+col+'18;border:1px solid '+col+'44;font-size:11px"><span style="color:'+col+';font-weight:700">'+c.cat+'</span><span style="color:#9ca3af">'+(c.pos<=3?'🏆 ':'')+c.pos+'/'+c.total+'</span><span style="font-family:monospace;color:#8b95a5">'+c.time+'</span><span style="color:var(--accent)">'+c.wkg+' w/kg</span></span>';
    }).join('');
    return '<tr><td><a href="'+ev.zpUrl+'" target="_blank" style="color:white;text-decoration:none;font-weight:600;border-bottom:1px dashed rgba(255,255,255,0.2)">'+ev.title+'</a></td><td style="color:#8b95a5;font-size:11px;white-space:nowrap">'+ev.date+'</td><td style="font-size:11px;color:#8b95a5">'+icon+'</td><td>'+cats+'</td><td style="font-size:11px;color:#9aa3b2">'+ev.riders+' riders</td></tr>';
  }).join('');
}

function renderHybridResults(sheet,derived){
  const el=document.getElementById('results-body');
  const hdr=document.getElementById('results-header');
  if(!el) return;
  if(hdr) hdr.textContent='Recent Results';
  let rows='';
  if(sheet.length>0){
    rows+=sheet.map(r=>{
      const col=catColor(r.Cat||r.cat||'?');
      const pos=parseInt(r.Pos||r.pos||'0');
      const podium=pos>0&&pos<=3;
      return '<tr><td><strong>'+(r.Event||r.event||'—')+'</strong>'+(r.ZPLink?'<a href="'+r.ZPLink+'" target="_blank" style="font-size:10px;color:var(--accent)"> ↗</a>':'')+'</td><td style="color:#8b95a5;font-size:11px">'+(r.Date||r.date||'—')+'</td><td><span style="padding:1px 6px;border-radius:3px;background:'+col+'18;color:'+col+';border:1px solid '+col+'44;font-size:11px;font-weight:700">'+(r.Cat||r.cat||'?')+'</span></td><td style="color:'+(podium?'#FBBF24':'#9ca3af')+';font-weight:700">'+(podium?'🏆 ':'')+(pos||'—')+'/'+(r.Total||r.total||'?')+'</td><td style="font-family:monospace;color:#9ca3af">'+(r.Time||r.time||'—')+'</td><td style="font-family:monospace;color:var(--accent);font-weight:700">'+(r['W/kg']||r.wkg||'—')+'</td></tr>';
    }).join('');
  }
  if(derived.length>0){
    rows+='<tr><td colspan="6" style="padding:6px 12px;font-size:10px;text-transform:uppercase;color:#374151;background:rgba(255,255,255,0.02)">Recent Rider Activity — ZwiftRacing.app</td></tr>';
    rows+=derived.slice(0,8).map(r=>{
      const col=catColor(r.category||'?');
      const dt=r.date?new Date(r.date*1000).toLocaleDateString('en-GB',{day:'numeric',month:'short'}):'—';
      return '<tr><td><a href="https://zwiftpower.com/profile.php?z='+r.id+'" target="_blank" style="color:white;text-decoration:none">'+r.name+'</a></td><td style="color:#8b95a5;font-size:11px">'+dt+'</td><td><span style="padding:1px 6px;border-radius:3px;background:'+col+'18;color:'+col+';border:1px solid '+col+'44;font-size:11px;font-weight:700">'+(r.category||'?')+'</span></td><td style="color:#9ca3af">vELO '+r.rating+'</td><td style="color:#10B981;font-size:11px">🏆 '+r.wins+'W / '+r.podiums+'P</td><td style="color:var(--accent);font-family:monospace">'+r.finishes+' races</td></tr>';
    }).join('');
  }
  el.innerHTML=rows||'<tr><td colspan="6" style="color:#9aa3b2;text-align:center;padding:20px">No results yet</td></tr>';
}

let ridesTab='cover'; try{ ridesTab=sessionStorage.getItem('ridesTab')||'cover'; }catch(e){}
function ridesTabGo(t){ ridesTab=t; try{ sessionStorage.setItem('ridesTab',t); }catch(e){} renderRidesTabs(); }
function coverUrgent(){
  if(!cover) return 0; const week=Date.now()+7*86400000;
  return cover.series.reduce((n,s)=>n+s.occurrences.filter(o=>!o.cancelled&&o.startMs<week&&o.gaps.some(g=>g==='leader'||g==='sweeper')).length,0);
}
function renderRidesTabs(){
  const el=document.getElementById('rides-tabs'); if(!el) return;
  const urgent=coverUrgent();
  const t=(id,l,badge)=>`<button onclick="ridesTabGo('${id}')" style="padding:7px 14px;font-size:13px;font-weight:700;border-radius:8px;cursor:pointer;border:1px solid ${ridesTab===id?'rgba(var(--accent-rgb),0.5)':'rgba(255,255,255,0.12)'};background:${ridesTab===id?'rgba(var(--accent-rgb),0.12)':'rgba(255,255,255,0.04)'};color:${ridesTab===id?'var(--accent)':'#e5e7eb'}">${l}${badge?` <span style="font-size:11px;margin-left:4px;padding:1px 7px;border-radius:99px;background:rgba(251,191,36,0.18);color:#FBBF24">${badge}</span>`:''}</button>`;
  if(isAssoc()&&ridesTab==='cover') ridesTab='rsvp';   // ride cover is for full members
  el.innerHTML=(isAssoc()?'':t('cover','🧭 Ride cover',urgent||'')+t('cal','🗓️ Calendar',''))+t('rsvp','📋 RSVP rides','');
  for(const [id,sec] of [['cover','rides-sec-cover'],['cal','rides-sec-cal'],['rsvp','rides-sec-rsvp']]){ const d=document.getElementById(sec); if(d) d.style.display=ridesTab===id?'block':'none'; }
  if(ridesTab==='cal'&&window.loadClubCal&&!window.__ccBusy){ window.__ccBusy=true; Promise.resolve(window.loadClubCal()).finally(()=>{ window.__ccBusy=false; }); }   // the club calendar loads when someone opens it
  const nb=document.getElementById('new-ride-btn'); if(nb) nb.style.display=(ridesTab==='rsvp'&&role!=='member')?'inline-block':'none';
}
// ── Ride cover: leaders and sweepers for the weekly rides ───────────────────────────────
let cover=null, coverErr='', coverMsg='';
async function loadCover(){
  try{
    const r=await fetch('/api/cover',{headers:tttHeaders()});
    if(r.status===401){ cover=null; coverErr='signin'; }
    else if(!r.ok){ cover=null; coverErr='Could not load ride cover.'; }
    else { cover=await r.json(); coverErr=''; }
  }catch(e){ cover=null; coverErr='Could not reach the server.'; }
  renderCover();
}
async function coverPost(path,body){
  let res,d; try{ res=await fetch('/api/cover/'+path,{method:'POST',headers:tttHeaders(),body:JSON.stringify(body)}); d=await res.json(); }catch(e){ alert('Could not reach the server. Please try again.'); return false; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return false; }
  if(d.series) cover=d; else await loadCover();
  if(d.series) renderCover();
  return d;
}
const coverWhen=(o)=>new Date(o.startMs).toLocaleString(undefined,{timeZone:tzZone(),weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZoneName:'short'})+tzUtcSuffix(o.startMs);
function coverSlot(s,o,roleDef){
  const slot=o.cover[roleDef.id], me=cover.me, base=roleDef.id.replace('2',''), isBackup=roleDef.id!==base;
  const open=!slot, col=slot?'#10B981':isBackup?'#FBBF24':'#f87171';
  const mine=!!(slot&&slot.mine);
  let act='';
  const approved=me&&me.approved&&me.approved[roleDef.kind];
  const btn='padding:2px 8px;font-size:11px;border-radius:5px;cursor:pointer;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.18)';
  const held=Object.values(o.cover).some(c=>c&&c.mine);
  if(open&&approved&&!held&&!o.cancelled&&(!isBackup||o.cover[base])) act=`<button onclick="coverVolunteer('${esc(s.id)}','${o.date}','${base}')" style="${btn};border-color:rgba(var(--accent-rgb),0.5);color:var(--accent)">${isBackup?'Back up':'I\'ll '+(roleDef.kind==='lead'?'lead':'sweep')}</button>`;
  if(slot&&(mine||s.canManage)) act+=`<button onclick="coverWithdraw('${esc(s.id)}','${o.date}','${roleDef.id}')" style="${btn}" title="${mine?'Take me off':'Remove'}">${mine?'Withdraw':'✕'}</button>`;
  if(open&&s.canManage&&!o.cancelled){
    const opts=(cover.approved||[]).filter(a=>a[roleDef.kind]);
    if(opts.length) act+=`<select onchange="if(this.value)coverAssign('${esc(s.id)}','${o.date}','${roleDef.id}',this.value);this.value=''" style="font-size:11px;background:#0f1623;color:#e5e7eb;border:1px solid rgba(255,255,255,0.18);border-radius:5px;max-width:110px"><option value="">Assign…</option>${opts.map(a=>`<option value="${esc(a.zwid)}|${esc(a.name)}">${esc(a.name)}</option>`).join('')}</select>`;
  }
  return `<div style="min-width:130px;flex:1;padding:6px 8px;border:1px solid ${col}55;border-radius:8px;background:${col}0f"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5">${esc(roleDef.label)}</div>
    <div style="font-size:13px;font-weight:700;color:${slot?'#e5e7eb':col}">${slot?esc(slot.name)+(slot.standing?' <span style="font-size:10px;font-weight:400;color:#8b95a5">(most weeks)</span>':''):(isBackup?'Back-up needed':'Needed')}</div>
    <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px">${act}</div></div>`;
}
let coverOpen=new Set(), coverOnlyGaps=false;
const coverPrimaryGaps=o=>o.gaps.filter(g=>g==='leader'||g==='sweeper');
function coverChip(o){
  if(!o) return '<span style="font-size:11px;color:#8b95a5">no dates</span>';
  const d=new Date(o.startMs).toLocaleDateString(undefined,{timeZone:tzZone(),weekday:'short',day:'numeric',month:'short'});
  if(o.cancelled) return `<span style="font-size:11px;color:#8b95a5">${esc(d)} · cancelled</span>`;
  const p=coverPrimaryGaps(o);
  if(p.length) return `<span style="font-size:11px;font-weight:700;color:#f87171">${esc(d)} · needs ${p.map(x=>x==='leader'?'leader':'sweeper').join(' + ')}</span>`;
  if(o.gaps.length) return `<span style="font-size:11px;font-weight:700;color:#FBBF24">${esc(d)} · needs back-up</span>`;
  return `<span style="font-size:11px;font-weight:700;color:#10B981">${esc(d)} · covered ✓</span>`;
}
function coverSeriesCard(s){
  const me=cover.me, st=me&&me.standing[s.id]||{};
  const dow=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][s.dow];
  const next=s.occurrences.find(o=>!o.cancelled)||s.occurrences[0];
  const tog=(k,l)=>me&&me.approved&&me.approved[k]?`<button onclick="coverStanding('${esc(s.id)}',${k==='lead'?!st.lead:!!st.lead},${k==='sweep'?!st.sweep:!!st.sweep})" style="padding:3px 10px;font-size:11px;border-radius:6px;cursor:pointer;border:1px solid ${st[k]?'rgba(16,185,129,0.6)':'rgba(255,255,255,0.18)'};background:${st[k]?'rgba(16,185,129,0.12)':'transparent'};color:${st[k]?'#10B981':'#9ca3af'}">${st[k]?'✓ ':''}I can ${l} most weeks</button>`:'';
  const standing=tog('lead','lead')+tog('sweep','sweep');
  return `<details class="card" ${coverOpen.has(s.id)?'open':''} ontoggle="coverToggle('${esc(s.id)}',this.open)" style="padding:0;margin-bottom:8px">
    <summary style="cursor:pointer;padding:11px 14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;list-style:none">
      <span style="font-size:14px;font-weight:800;flex:1;min-width:150px">${esc(s.title)} <span style="font-size:11px;font-weight:400;color:#8b95a5">${dow} ${esc(s.time)}${s.ownerName?' · '+esc(s.ownerName):''}</span></span>${coverChip(next)}<span style="color:#8b95a5;font-size:11px">▾</span></summary>
    <div style="padding:0 14px 12px">
      ${standing?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px">${standing}</div>`:''}
      ${s.occurrences.slice(0,4).map(o=>`<div style="margin-top:8px;${o.cancelled?'opacity:.55':''}"><div style="font-size:12px;font-weight:700;margin-bottom:4px">${esc(coverWhen(o))}${o.cancelled?' · <span style="color:#f87171">cancelled</span>':''}${s.canManage?` <button onclick="coverCancel('${esc(s.id)}','${o.date}',${!o.cancelled})" style="margin-left:6px;padding:1px 7px;font-size:10px;border-radius:5px;cursor:pointer;background:none;color:#9ca3af;border:1px solid rgba(255,255,255,0.15)">${o.cancelled?'Restore':'Cancel ride'}</button>`:''}</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:6px">${cover.roles.map(r=>coverSlot(s,o,r)).join('')}</div></div>`).join('')}</div></details>`;
}
function coverToggle(id,open){ if(open) coverOpen.add(id); else coverOpen.delete(id); }
function renderCover(){
  renderRidesTabs();
  const el=document.getElementById('cover-root'); if(!el) return;
  if(coverErr==='signin'){ el.innerHTML='<div class="card" style="padding:14px 16px;font-size:13px;color:#9ca3af">Sign in with your cryogen.team account to see who is leading and sweeping each ride, and to offer if you are an approved leader or sweeper.</div>'; return; }
  if(coverErr){ el.innerHTML=`<div class="card" style="padding:14px 16px;color:#FBBF24;font-size:13px">${esc(coverErr)}</div>`; return; }
  if(!cover){ el.innerHTML=''; return; }
  const staff=cover.staff, me=cover.me, urgent=coverUrgent();
  const soon=s=>{ const o=s.occurrences.find(x=>!x.cancelled); return o?o.startMs:Infinity; };
  let list=[...cover.series].sort((a,b)=>soon(a)-soon(b));
  if(coverOnlyGaps) list=list.filter(s=>{ const o=s.occurrences.find(x=>!x.cancelled); return o&&o.gaps.length; });
  const note=me&&!me.approved&&!staff?' Want to lead or sweep? Ask the ride owners in Discord to approve you.':'';
  el.innerHTML=`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px"><div style="flex:1;min-width:200px;font-size:13px;color:${urgent?'#FBBF24':'#10B981'}">${urgent?`⚠️ ${urgent} ride${urgent===1?'':'s'} in the next 7 days still need${urgent===1?'s':''} a leader or sweeper.`:'✅ Every ride in the next 7 days has a leader and sweeper.'}<span style="color:#8b95a5">${note}</span></div>
    <button onclick="coverOnlyGaps=!coverOnlyGaps;renderCover()" style="padding:5px 12px;font-size:12px;border-radius:6px;cursor:pointer;border:1px solid ${coverOnlyGaps?'rgba(var(--accent-rgb),0.5)':'rgba(255,255,255,0.15)'};background:${coverOnlyGaps?'rgba(var(--accent-rgb),0.12)':'rgba(255,255,255,0.05)'};color:${coverOnlyGaps?'var(--accent)':'#e5e7eb'}">${coverOnlyGaps?'✓ ':''}Only rides that need cover</button></div>
    ${list.length?list.map(coverSeriesCard).join(''):`<div class="card" style="padding:14px 16px;font-size:13px;color:#9ca3af">${cover.series.length?'Nothing needs cover right now.':'No regular rides have been set up yet.'+(staff?' Add them under <b>Manage ride cover</b> below.':'')}</div>`}
    ${staff?coverStaffPanel():''}`;
}
async function coverVolunteer(series,date,role){ await coverPost('volunteer',{series,date,role}); }
async function coverWithdraw(series,date,role){ if(confirm('Take this person off the ride?')) await coverPost('withdraw',{series,date,role}); }
async function coverAssign(series,date,role,v){ const [zwid,...n]=v.split('|'); await coverPost('assign',{series,date,role,zwid,name:n.join('|')}); }
async function coverCancel(series,date,cancelled){ if(!cancelled||confirm('Cancel this ride? Nobody will be chased for cover.')) await coverPost('cancel-date',{series,date,cancelled}); }
async function coverStanding(series,lead,sweep){ await coverPost('standing',{series,lead,sweep}); }

let coverEdit=null, coverPreview=null;
function coverStaffPanel(){
  const admin=role==='admin', inp='class="inp" style="padding:6px 8px;font-size:12px"', btn='padding:5px 12px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.15);border-radius:6px;cursor:pointer';
  const e=coverEdit||{ dow:2, time:'19:00', zone:'Europe/London' };
  const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  const lbl=x=>`<div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:12px 0 6px">${x}</div>`;
  return `<details class="card" style="padding:12px 16px;margin-top:6px"><summary style="cursor:pointer;font-size:13px;font-weight:800">⚙️ Manage ride cover (staff)</summary>
    <div style="font-size:12px;color:#9ca3af;margin-top:6px">${cover.webhook?'✅ Call-outs go to your WhatsApp webhook, and to Discord if it does not answer.':'Call-outs go to Discord. To send them to WhatsApp, set <b>RIDE_COVER_WEBHOOK_URL</b> in Hostinger (a Zapier or Make catch-hook that posts to WhatsApp), or use the buttons below to send by hand.'}</div>
    ${waCoverText()?`<div style="margin-top:8px">${waBtn('cover-callout',waCoverText(),'Share cover call-out')}</div>`:''}
    ${lbl('Weekly rides')}
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
      <input id="cv-title" class="inp" style="padding:6px 8px;font-size:12px;width:170px" placeholder="Ride name" maxlength="80" value="${esc(e.title||'')}"/>
      <select id="cv-dow" ${inp}>${days.map((d,i)=>`<option value="${i}" ${i==e.dow?'selected':''}>${d}</option>`).join('')}</select>
      <input id="cv-time" class="inp" style="padding:6px 8px;font-size:12px;width:70px" placeholder="19:00" maxlength="5" value="${esc(e.time)}"/>
      <input id="cv-zone" class="inp" style="padding:6px 8px;font-size:12px;width:130px" placeholder="Europe/London" value="${esc(e.zone)}"/>
      <input id="cv-pace" class="inp" style="padding:6px 8px;font-size:12px;width:110px" placeholder="Pace" maxlength="40" value="${esc(e.pace||'')}"/>
      <input id="cv-owner" class="inp" style="padding:6px 8px;font-size:12px;width:130px" list="cv-people" placeholder="Owner" maxlength="60" value="${esc(e.ownerName||'')}" oninput="coverOwnerPick(this)"/>
      <input id="cv-ownerid" class="inp" style="padding:6px 8px;font-size:12px;width:120px" placeholder="Owner Zwift ID" value="${esc(e.ownerZwid||'')}"/>
      <button onclick="coverSaveSeries()" style="${btn};background:rgba(var(--accent-rgb),0.12);color:var(--accent);border-color:rgba(var(--accent-rgb),0.4)">${e.id?'Save ride':'Add ride'}</button>${e.id?`<button onclick="coverEdit=null;renderCover()" style="${btn}">Cancel</button>`:''}
    </div>
    <datalist id="cv-people">${(riders||[]).slice(0,600).map(r=>`<option value="${esc(r.name)}"></option>`).join('')}</datalist>
    ${cover.series.map(s=>`<div style="display:flex;gap:8px;align-items:center;padding:5px 0;border-top:1px solid rgba(255,255,255,0.05);font-size:12px"><span style="flex:1">${esc(s.title)} · ${days[s.dow]} ${esc(s.time)}${s.ownerName?' · '+esc(s.ownerName):''}${s.source==='ical'?' <span style="color:#8b95a5">(calendar)</span>':''}</span><button onclick="coverEditSeries('${esc(s.id)}')" style="${btn}">Edit</button><button onclick="coverRemoveSeries('${esc(s.id)}')" style="${btn}">Remove</button></div>`).join('')}
    ${lbl('Approved leaders and sweepers')}
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
      <input id="cv-aname" class="inp" style="padding:6px 8px;font-size:12px;width:160px" list="cv-people" placeholder="Name" maxlength="60" oninput="coverApprovePick(this)"/><input id="cv-azwid" class="inp" style="padding:6px 8px;font-size:12px;width:110px" placeholder="Zwift ID"/>
      <label style="font-size:12px"><input type="checkbox" id="cv-alead" checked/> Lead</label><label style="font-size:12px"><input type="checkbox" id="cv-asweep" checked/> Sweep</label>
      <button onclick="coverApprove()" style="${btn}">Approve</button></div>
    ${cover.approved.map(a=>`<div style="display:flex;gap:8px;align-items:center;padding:4px 0;border-top:1px solid rgba(255,255,255,0.05);font-size:12px"><span style="flex:1">${esc(a.name)} <span style="color:#8b95a5">${esc(a.zwid)}</span></span><label><input type="checkbox" ${a.lead?'checked':''} onchange="coverApproveSet('${esc(a.zwid)}','${esc(a.name).replace(/'/g,'&#39;')}',this.checked,${!!a.sweep},this)"/> Lead</label><label><input type="checkbox" ${a.sweep?'checked':''} onchange="coverApproveSet('${esc(a.zwid)}','${esc(a.name).replace(/'/g,'&#39;')}',${!!a.lead},this.checked,this)"/> Sweep</label><button onclick="coverApproveSet('${esc(a.zwid)}','',false,false)" style="${btn}">Remove</button></div>`).join('')||'<div style="font-size:12px;color:#8b95a5;margin-top:6px">Nobody is approved yet.</div>'}
    ${lbl('Call-outs')}
    <div style="display:flex;gap:6px;flex-wrap:wrap"><button onclick="coverSend()" style="${btn}">📣 Send call-out now</button><button onclick="coverCopy()" style="${btn}">📋 Copy for WhatsApp</button><button onclick="coverWhatsApp()" style="${btn}">💬 Open WhatsApp</button></div>
    <div style="font-size:11px;color:#8b95a5;margin-top:6px">Automatic: a call-out every Monday for the next two weeks, a chase when a ride is a week away, an alert to the owner at three days, and the cover confirmed the day before. Only gaps are posted.</div>
    ${admin?`${lbl('Import from a calendar (admin)')}<div style="display:flex;gap:6px;flex-wrap:wrap"><input id="cv-ical" class="inp" style="padding:6px 8px;font-size:12px;flex:1;min-width:220px" placeholder="Calendar link (iCal / .ics / webcal://)"/><button onclick="coverIcal(false)" style="${btn}">Preview</button></div>${coverPreview?`<div style="font-size:12px;margin-top:6px">${coverPreview.map(p=>`<div>${esc(p.title)} · ${days[p.dow]} ${esc(p.time)} <span style="color:#8b95a5">(${p.count} in the calendar)</span></div>`).join('')}<button onclick="coverIcal(true)" style="${btn};margin-top:6px">Add these ${coverPreview.length} ride${coverPreview.length===1?'':'s'}</button></div>`:''}`:''}
  </details>`;
}
function coverOwnerPick(el){ const r=(riders||[]).find(x=>x.name===el.value); if(r) document.getElementById('cv-ownerid').value=r.id; }
function coverApprovePick(el){ const r=(riders||[]).find(x=>x.name===el.value); if(r) document.getElementById('cv-azwid').value=r.id; }
async function coverSaveSeries(){
  const g=id=>document.getElementById(id).value.trim();
  if(await coverPost('series',{ id:coverEdit&&coverEdit.id, title:g('cv-title'), dow:Number(g('cv-dow')), time:g('cv-time'), zone:g('cv-zone'), pace:g('cv-pace'), ownerName:g('cv-owner'), ownerZwid:g('cv-ownerid') })){ coverEdit=null; renderCover(); }
}
function coverEditSeries(id){ coverEdit=cover.series.find(s=>s.id===id)||null; renderCover(); const t=document.getElementById('cv-title'); if(t) t.scrollIntoView({block:'center'}); }
async function coverRemoveSeries(id){ if(confirm('Remove this ride and everyone signed up to cover it?')) await coverPost('series-remove',{ id }); }
async function coverApprove(){
  const g=id=>document.getElementById(id);
  if(await coverPost('approve',{ name:g('cv-aname').value.trim(), zwid:g('cv-azwid').value.trim(), lead:g('cv-alead').checked, sweep:g('cv-asweep').checked })) renderCover();
}
async function coverApproveSet(zwid,name,lead,sweep){ await coverPost('approve',{ zwid, name:name||'x', lead, sweep }); }
async function coverText(){
  const r=await fetch('/api/cover/callout',{headers:tttHeaders()}); const d=await r.json();
  if(!r.ok){ alert(d.error||'Request failed'); return null; }
  if(!d.text){ alert('Every ride in the next two weeks is fully covered: nothing to call out.'); return null; }
  return d.text;
}
async function coverSend(){ if(!confirm('Send the call-out to the club now?')) return; const r=await coverPost('send',{}); if(r) alert('Sent via '+(r.sent||'?')+'.'); }
async function coverCopy(){ const t=await coverText(); if(!t) return; try{ await navigator.clipboard.writeText(t); alert('Copied. Paste it into your WhatsApp group.'); }catch(e){ prompt('Copy this message:',t); } }
async function coverWhatsApp(){ const t=await coverText(); if(t) window.open('https://wa.me/?text='+encodeURIComponent(t),'_blank','noopener'); }
async function coverIcal(apply){
  const url=document.getElementById('cv-ical').value.trim();
  let res,d; try{ res=await fetch('/api/cover/import-ical',{method:'POST',headers:tttHeaders(),body:JSON.stringify({ url, apply })}); d=await res.json(); }catch(e){ alert('Could not reach the server.'); return; }
  if(!res.ok){ alert(d.error||('Request failed ('+res.status+')')); return; }
  if(apply){ coverPreview=null; cover=d; alert('Added '+d.added+' ride'+(d.added===1?'':'s')+'. Set an owner on each.'); } else coverPreview=d.preview;
  renderCover();
}

function catColor(c){
  return {A:'#f87171',B:'#f97316',C:'#eab308',D:'#a78bfa',E:'#8b95a5',F:'#ec4899'}[c]||'#8b95a5';
}

// ── Init ───────────────────────────────────────────────────
// Coming back from cryogen.team the server puts the result in the URL fragment (never sent to servers or logs).
const ssoParams=new URLSearchParams(location.hash.slice(1));
const ssoToken=ssoParams.get('sso'), ssoError=ssoParams.get('sso_error');
const sessionExpired=sessionStorage.getItem('expired')==='1';
if(sessionExpired) sessionStorage.removeItem('expired');
if(ssoToken||ssoError) history.replaceState(null,'',location.pathname+location.search);
if(ssoToken) ssoLogin(ssoToken);
else if(!role && window.Stay && Stay.has()) Stay.resume(d=>{ sessionStorage.setItem('token',d.token); if(d.role==='member'){ ssoLogin(d.token,true); return; } sessionStorage.setItem('role',d.role); if(d.owner) sessionStorage.setItem('owner','1'); else sessionStorage.removeItem('owner'); location.reload(); }).then(ok=>{ if(!ok) loginScreenSetup(''); });
else if(!role) loginScreenSetup(ssoError||(sessionExpired?'Your session has expired. Please log in again.':''));
if(!role && !ssoToken) loadLive();
if(role && !ssoToken){
  document.getElementById('login-screen').style.display='none';
  document.getElementById('app').style.display='flex';
  memberRider=JSON.parse(sessionStorage.getItem('memberRider')||'null');
  setupRole();
  renderAll();
  loadLive();
  loadShared();
  loadTttSummary();
  if(role==='admin'||role==='mod') loadWeek();
  if(role==='member') loadMyWeek();
}
