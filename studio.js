const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
const clone = v => JSON.parse(JSON.stringify(v));
const types = {
  camera:['Camera','camera'], screen:['Screen / window','monitor'], mic:['Microphone','mic'],
  image:['Image','layers'], video:['Video file','film'], audio:['Audio file','volume'],
  text:['Text','edit'], color:['Color source','grid'], phone:['Phone camera','phone'], browser:['Browser source','globe']
};
const initial = () => ({ scenes:[{id:uid(),name:'Main scene',items:[]}], sources:[], outputs:[
  {id:uid(),name:'YouTube 1',url:'rtmp://a.rtmp.youtube.com/live2'},
  {id:uid(),name:'YouTube 2',url:'rtmp://a.rtmp.youtube.com/live2'},
  {id:uid(),name:'YouTube 3',url:'rtmp://a.rtmp.youtube.com/live2'}
] });
let project = initial(), active = project.scenes[0].id, selected = null, program = null;
let session = null, db = null, saveTimer, audioCtx, audioOut, recording = null, live = null, orphaned = false;
const mobileKey = new URLSearchParams(location.hash.slice(1)).get('studio');
async function getSession() {
  const r=await fetch(mobileKey?'/api/mobile/session':'/api/session',mobileKey?{method:'POST',headers:{'X-Mobile-Studio-Key':mobileKey}}:{});
  const data=await r.json();if(!r.ok)throw new Error(data.error||'Studio unavailable.');return data;
}
let audioMaster, masterLimiter, masterLevel;
const masterSamples=new Uint8Array(256);
let fadeFrom = null, fadeStart = 0, feed = null, pendingPhoneScene = null, pendingPhoneSource = null;
const runtime = new Map(), keys = new Map(), peers = new Map(), ice = new Map();
const current = () => project.scenes.find(s => s.id === active) || project.scenes[0];
const source = id => project.sources.find(s => s.id === id);
const item = () => current().items.find(i => i.sourceId === selected);
const label = type => types[type]?.[0] || type;
let toastTimerId;
let filterMonitor=null,filterFrame=0;
const filterRenderer=ProLiveFilters.createRenderer();
function toast(s) { $('toast').textContent = s; $('toast').classList.add('show'); clearTimeout(toastTimerId); toastTimerId = setTimeout(() => $('toast').classList.remove('show'), 5000); }
function dialog(title, html, wide = false) {
  filterMonitor=null;
  $('dialog-title').textContent = title; $('dialog-body').innerHTML = html;
  $('studio-dialog').classList.toggle('wide-dialog', wide);
  if (!$('studio-dialog').open) $('studio-dialog').showModal();
}
function closeDialog() { filterMonitor=null;$('studio-dialog').close(); }
$('dialog-close').onclick = closeDialog;
$('studio-dialog').addEventListener('click', e => { if (e.target === $('studio-dialog')) closeDialog(); });
$('studio-dialog').addEventListener('close',()=>{filterMonitor=null;});
const action = (text,id,primary=false) => `<button type="button" class="btn ${primary?'primary':'secondary'}" id="${id}">${text}</button>`;
async function api(path, data = {}) {
  if (!session) throw new Error('Studio is not connected.');
  const r = await fetch(path, {method:'POST',headers:{'Content-Type':'application/json','X-Studio-Key':session.owner},body:JSON.stringify(data),signal:AbortSignal.timeout(55000)});
  const result = await r.json(); if (!r.ok) throw new Error(result.error || 'Request failed'); return result;
}
function openDB() {
  return new Promise((resolve,reject) => {
    const req = indexedDB.open('relay-studio-project',1);
    req.onupgradeneeded = () => { req.result.createObjectStore('project'); req.result.createObjectStore('assets'); };
    req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
  });
}
function store(table, key, value, read=false) {
  return new Promise((resolve,reject) => {
    if (!db) return reject(new Error('Local storage unavailable'));
    const tx = db.transaction(table, read?'readonly':'readwrite'), st = tx.objectStore(table);
    const req = read ? st.get(key) : st.put(value,key); let result;
    req.onsuccess = () => { result = req.result; }; tx.oncomplete = () => resolve(result); tx.onerror = () => reject(tx.error);
  });
}
function save() {
  $('save-status').textContent = 'Saving…'; clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try { await store('project','current', {project:clone(project),active,program:program?clone(program):null}); $('save-status').textContent = 'Project saved locally'; }
    catch { $('save-status').textContent = 'Session only'; }
  }, 350);
}
function ensureAudio() {
  if (!audioCtx) {
    audioCtx = new AudioContext(); audioOut = audioCtx.createMediaStreamDestination();
    audioMaster=audioCtx.createGain();audioMaster.gain.value=(project.masterVolume??85)/100;
    masterLimiter=audioCtx.createDynamicsCompressor();masterLimiter.threshold.value=-3;masterLimiter.knee.value=3;masterLimiter.ratio.value=12;masterLimiter.attack.value=.003;masterLimiter.release.value=.12;
    masterLevel=audioCtx.createAnalyser();masterLevel.fftSize=256;
    audioMaster.connect(masterLimiter);masterLimiter.connect(masterLevel);masterLevel.connect(audioOut);
  }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
}
function makeChannel(r,s) {
  r.gain=audioCtx.createGain();r.analyser=audioCtx.createAnalyser();r.analyser.fftSize=256;r.samples=new Uint8Array(256);
  if(['mic','phone','camera'].includes(s.type)){
    r.voice=audioCtx.createDynamicsCompressor();r.voice.threshold.value=-22;r.voice.knee.value=18;r.voice.ratio.value=3;r.voice.attack.value=.01;r.voice.release.value=.18;
    r.makeup=audioCtx.createGain();r.makeup.gain.value=1.25;
    r.gain.connect(r.voice);r.voice.connect(r.makeup);r.makeup.connect(r.analyser);
  }else r.gain.connect(r.analyser);
  r.analyser.connect(audioMaster);
}
function attachAudio(id, input) {
  if (!input) return; const r = runtime.get(id); if (!r || r.gain) return;
  try { ensureAudio(); r.input = input(audioCtx); makeChannel(r,source(id)); r.input.connect(r.gain); updateAudio(); }
  catch (e) { console.warn('Audio input unavailable', e); }
}
function bindStream(id, stream) {
  const r = runtime.get(id) || {}; r.stream = stream;
  if (stream.getVideoTracks().length) { r.element = document.createElement('video'); r.element.autoplay = true; r.element.muted = true; r.element.playsInline = true; r.element.srcObject = stream; r.element.play().catch(() => {}); }
  runtime.set(id,r);
  if (stream.getAudioTracks().length) attachAudio(id, ctx => ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks())));
  stream.getTracks().forEach(t => t.addEventListener('ended', () => { if (t.kind === 'video' || !stream.getVideoTracks().length) { r.offline = true; renderDocks(); toast('A source disconnected. Reconnect it in Properties.'); } }));
  r.offline = false;
}
async function bindFile(s, file) {
  const url = URL.createObjectURL(file), r = {url}; runtime.set(s.id,r);
  if (s.type === 'image') { const im = new Image(); r.element = im; im.src = url; await new Promise((ok,bad) => { im.onload=ok; im.onerror=bad; }); }
  else {
    const media = document.createElement(s.type === 'audio' ? 'audio' : 'video'); r.element = media;
    media.loop = s.loop !== false; media.playsInline = true; media.preload = 'auto';
    const loaded = new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Media metadata timed out.')),12000);
      media.addEventListener('loadedmetadata',()=>{clearTimeout(timer);resolve();},{once:true});
      media.addEventListener('error',()=>{clearTimeout(timer);reject(new Error('Unsupported media format.'));},{once:true});
    });
    media.src = url; await loaded;
    try { attachAudio(s.id, ctx => ctx.createMediaElementSource(media)); } catch {}
    media.play().catch(() => { r.paused = true; });
  }
  return r;
}
function dimensions(s) {
  const e = runtime.get(s.id)?.element;
  return [e?.videoWidth || e?.naturalWidth || e?.width || 1280, e?.videoHeight || e?.naturalHeight || e?.height || 720];
}
function transform(s) {
  const [w,h] = dimensions(s); let width = 1280, height = 720;
  if (s.type === 'text') { width=600; height=140; }
  else if (s.type === 'color') { width=1280; height=720; }
  else if (!['mic','audio'].includes(s.type)) { const k = Math.min(1280/w,720/h); width=w*k; height=h*k; }
  return {x:Math.round((1280-width)/2),y:Math.round((720-height)/2),w:Math.round(width),h:Math.round(height),rotation:0,opacity:100,cropL:0,cropR:0,cropT:0,cropB:0};
}
function insert(s, sceneId = active) {
  const sc = project.scenes.find(x => x.id === sceneId) || current();
  if (sc.items.some(i => i.sourceId === s.id)) { active=sc.id; selected=s.id; renderDocks(); return; }
  sc.items.push({sourceId:s.id,visible:true,locked:false,t:transform(s)}); active=sc.id; selected=s.id;
  save(); renderDocks();
}
function addMetadata(type, name, extra = {}) {
  const s = {id:uid(),type,name,volume:100,muted:false,loop:true,...extra}; project.sources.push(s); return s;
}
async function addDevice(type, deviceId = '') {
  try {
    if(!navigator.mediaDevices)throw new Error('Open Pro Live on localhost or HTTPS to use devices.');
    let stream;
    if (type === 'screen') stream = await navigator.mediaDevices.getDisplayMedia({video:true,audio:true});
    else if (type === 'mic') stream = await navigator.mediaDevices.getUserMedia({audio:{...voiceConstraints(),...(deviceId?{deviceId:{exact:deviceId}}:{})}});
    else {
      const video=deviceId?{deviceId:{exact:deviceId}}:{facingMode:{ideal:'user'},width:{ideal:1280},height:{ideal:720},frameRate:{ideal:24,max:30}};
      try{stream=await navigator.mediaDevices.getUserMedia({video,audio:voiceConstraints()});}
      catch{stream=await navigator.mediaDevices.getUserMedia({video,audio:false});toast('Camera connected without microphone. Add a Microphone source for voice.');}
    }
    const s = addMetadata(type,label(type),{deviceId,withMic:type==='camera'&&!!stream.getAudioTracks().length}); bindStream(s.id,stream); insert(s); closeDialog(); if(type!=='camera'||s.withMic)toast(label(type) + ' added.');
  } catch (e) { toast(e.name === 'NotAllowedError' ? 'Permission denied. Check browser camera or screen permissions.' : e.message || 'Could not open the device.'); }
}
function voiceConstraints(){return {echoCancellation:true,noiseSuppression:true,autoGainControl:true,channelCount:{ideal:1}};}
function chooseFile(type) {
  const picker = $('file-picker'); picker.accept = type === 'image'?'image/*':type === 'video'?'video/*':'audio/*'; picker.value='';
  picker.onchange = async () => {
    const f = picker.files[0]; if (!f) return;
    const s = addMetadata(type,f.name,{assetId:uid()});
    try { await store('assets',s.assetId,f); await bindFile(s,f); insert(s); closeDialog(); toast('File added to the scene.'); }
    catch (e) { project.sources = project.sources.filter(x => x.id !== s.id); toast('Could not load or save this file. Check browser storage and format.'); }
  };
  picker.click();
}
function addSourceDialog() {
  const list = Object.entries(types).map(([type,[name,ic]]) => `<button class="type-btn" data-type="${type}">${icon(ic)} ${name}</button>`).join('');
  const existing = project.sources.filter(s => !current().items.some(i => i.sourceId === s.id));
  dialog('Add source', `<p class="modal-copy">Choose a source type or reuse a source from another scene.</p><div class="source-types">${list}</div>${existing.length? `<label class="field">Existing source<select id="existing-source">${existing.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label>${action('Add existing source','add-existing')}`:''}`);
  document.querySelectorAll('[data-type]').forEach(b => b.onclick = () => {
    const type = b.dataset.type;
    if (['image','video','audio'].includes(type)) return chooseFile(type);
    if (['camera','screen','mic'].includes(type)) return addDevice(type);
    if (type === 'phone') { pendingPhoneScene=active; pendingPhoneSource=null; return phoneDialog(); }
    if (type === 'browser') return browserDialog();
    const s = addMetadata(type, type === 'text'?'Text':'Color source', type === 'text'?{text:'Your text'}:{color:'#7955ed'});
    insert(s); propertiesDialog(); 
  });
  if (existing.length) $('add-existing').onclick = () => { insert(source($('existing-source').value)); closeDialog(); };
}
async function startBrowser(s) {
  await api('/api/browser/start',{id:s.id,url:s.url});
  const old=runtime.get(s.id);if(old)old.running=false;
  const r={running:true,offline:false};runtime.set(s.id,r);
  async function poll(){
    if(!r.running)return;
    try{
      const response=await fetch('/api/browser/frame?id='+encodeURIComponent(s.id),{headers:{'X-Studio-Key':session.owner},cache:'no-store'});
      if(response.status===200){const bmp=await createImageBitmap(await response.blob());r.element?.close?.();r.element=bmp;}
      else if(response.status!==204)throw new Error('Browser source disconnected.');
    }catch{r.offline=true;r.running=false;renderDocks();toast('Browser source disconnected.');}
    if(r.running)setTimeout(poll,120);
  }
  poll();
}
async function stopBrowser(s) {
  await api('/api/browser/stop',{id:s.id});const r=runtime.get(s.id);
  if(r){r.running=false;r.offline=true;r.element?.close?.();}
}
function browserDialog() {
  if(!session?.hasBrowserSource)return toast('Browser sources need Node.js 22 and Edge or Chrome installed.');
  dialog('Add browser source',`<form id="browser-form"><label class="field">Source name<input id="browser-name" required value="Browser source"></label>
    <label class="field">Website URL<input id="browser-url" type="url" required placeholder="https://example.com/overlay"></label>
    <p class="hint">The page runs in a separate browser profile. Browser source audio is not captured.</p><p class="error-text" id="browser-error"></p>
    <div class="dialog-actions"><button class="btn primary" type="submit">Add browser source</button></div></form>`);
  $('browser-form').onsubmit=async e=>{
    e.preventDefault();const s=addMetadata('browser',$('browser-name').value.trim()||'Browser source',{url:$('browser-url').value.trim()});
    try{await startBrowser(s);insert(s);closeDialog();toast('Browser source added.');}
    catch(err){project.sources=project.sources.filter(x=>x.id!==s.id);if($('browser-error'))$('browser-error').textContent=err.message;}
  };
}
function updateAudio() {
  const audible = new Set((program?.items || []).filter(i=>i.visible).map(i=>i.sourceId));
  for (const [id,r] of runtime) if (r.gain) { const s=source(id); r.gain.gain.value = s && audible.has(id) && !s.muted ? s.volume/100 : 0; }
}
function transition(kind = $('transition-type').value) {
  const sc = current();
  if (kind === 'fade' && program) { fadeFrom=clone(program); fadeStart=performance.now(); }
  else fadeFrom=null;
  program={id:sc.id,name:sc.name,items:clone(sc.items)};
  updateAudio(); renderDocks(); save();
}
$('transition').onclick = () => { ensureAudio(); transition(); toast('Preview sent to program.'); };
function rotate(x,y,angle) { const a=angle*Math.PI/180; return [x*Math.cos(a)-y*Math.sin(a),x*Math.sin(a)+y*Math.cos(a)]; }
function sourceDimensions(s) {
  const e=runtime.get(s.id)?.element;
  if (s.type==='image') return [e?.naturalWidth||0,e?.naturalHeight||0];
  if (s.type==='browser') return [e?.width||0,e?.height||0];
  if (runtime.get(s.id)?.relay) return [e?.width||0,e?.height||0];
  if (['camera','screen','phone','video'].includes(s.type)) return [e?.videoWidth||0,e?.videoHeight||0];
  return [0,0];
}
function filterable(s){return !!s&&['camera','screen','phone','video','image','browser'].includes(s.type);}
function filteredSource(s,r,w,h){
  if(!filterable(s)||!r?.element||!w||!h)return r?.element;
  const f={...ProLiveFilters.defaults(),...s.filters};
  if(!ProLiveFilters.active(f))return r.element;
  if(r.filterFrame===filterFrame)return r.filteredElement;
  try{r.filteredElement=filterRenderer(r.element,w,h,f,r);r.filterFrame=filterFrame;return r.filteredElement;}
  catch(e){console.warn('Video filter unavailable',e);return r.element;}
}
function drawScene(c, sc) {
  c.fillStyle='#090a0e'; c.fillRect(0,0,1280,720);
  if (!sc) return;
  for (const i of sc.items) {
    if (!i.visible) continue;
    const s=source(i.sourceId), r=runtime.get(i.sourceId), t=i.t; if (!s || ['mic','audio'].includes(s.type)) continue;
    c.save(); c.globalAlpha=Math.max(0,Math.min(1,t.opacity/100)); c.translate(t.x+t.w/2,t.y+t.h/2); c.rotate(t.rotation*Math.PI/180); c.translate(-t.w/2,-t.h/2);
    if (s.type==='color') { c.fillStyle=s.color||'#7955ed'; c.fillRect(0,0,t.w,t.h); }
    else if (s.type==='text') {
      const size=s.fontSize||48; c.fillStyle=s.color||'#ffffff'; c.font=`600 ${size}px ${s.font||'Arial'}`; c.textBaseline='top';
      const lines=String(s.text||'').split('\n'); let y=0;
      for (const line of lines) { let currentLine=''; for (const word of line.split(' ')) { const next=currentLine?currentLine+' '+word:word; if (c.measureText(next).width>t.w && currentLine) { c.fillText(currentLine,0,y,t.w); y+=size*1.18; currentLine=word; } else currentLine=next; } c.fillText(currentLine,0,y,t.w); y+=size*1.18; }
    } else if (r?.element) {
      const [w,h]=sourceDimensions(s), l=w*t.cropL/100, top=h*t.cropT/100, sw=w*(1-(t.cropL+t.cropR)/100), sh=h*(1-(t.cropT+t.cropB)/100);
      if (w && h && sw>0 && sh>0 && (r.relay || ['image','browser'].includes(s.type) || r.element.readyState>=2)) {
        try {
          const image=filteredSource(s,r,w,h),fw=image===r.element?w:image.width,fh=image===r.element?h:image.height;
          c.drawImage(image,l*fw/w,top*fh/h,sw*fw/w,sh*fh/h,0,0,t.w,t.h);
        } catch {}
      }
    }
    c.restore();
  }
}
const previewCtx=$('preview-canvas').getContext('2d'), programCtx=$('program-canvas').getContext('2d');
const fadeCanvas=document.createElement('canvas'); fadeCanvas.width=1280; fadeCanvas.height=720;
const fadeCtx=fadeCanvas.getContext('2d');
let lastDraw=0;
function frame(time) {
  if (time-lastDraw>=30) {
    lastDraw=time;filterFrame++; drawScene(previewCtx,current()); drawScene(programCtx,program);
    if (fadeFrom) { const a=Math.min(1,(time-fadeStart)/350); if (a<1) { drawScene(fadeCtx,fadeFrom); programCtx.globalAlpha=1-a; programCtx.drawImage(fadeCanvas,0,0); programCtx.globalAlpha=1; } else fadeFrom=null; }
    if(filterMonitor&&$('studio-dialog').open)drawFilterMonitor();
    for (const [id,r] of runtime) if (r.analyser) {
      r.analyser.getByteTimeDomainData(r.samples); let sum=0; for (const v of r.samples) sum+=((v-128)/128)**2;
      const level=Math.max(0,Math.min(100,(20*Math.log10(Math.sqrt(sum/r.samples.length)||.00001)+60)/60*100));
      const el=document.querySelector(`[data-level="${id}"]`); if (el) el.style.width=level+'%';
    }
    if(masterLevel){
      masterLevel.getByteTimeDomainData(masterSamples);
      const rms=Math.sqrt(masterSamples.reduce((sum,v)=>sum+((v-128)/128)**2,0)/masterSamples.length);
      $('master-meter').style.width=Math.max(0,Math.min(100,(20*Math.log10(rms||.00001)+60)/60*100))+'%';
      $('audio-status').textContent=audioCtx.state==='running'?'Voice leveling and peak protection on':'Tap Enable audio to activate sound';
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
function visual(sc) { return (sc?.items||[]).some(i=>{const s=source(i.sourceId);return i.visible&&s&&!['mic','audio'].includes(s.type)&&!runtime.get(s.id)?.offline;}); }
function selectionBox() {
  const box=$('selection-box'), i=item(), s=i&&source(i.sourceId);
  if (!i || !i.visible || i.locked || !s || ['mic','audio'].includes(s.type)) { box.hidden=true; return; }
  const t=i.t; box.hidden=false;
  Object.assign(box.style,{left:t.x/1280*100+'%',top:t.y/720*100+'%',width:t.w/1280*100+'%',height:t.h/720*100+'%',transform:`rotate(${t.rotation}deg)`});
}
function renderDocks() {
  $('preview-name').textContent=current().name; $('program-name').textContent=program?.name||'No scene live';
  $('preview-empty').hidden=visual(current()); $('program-empty').hidden=visual(program);
  $('scenes-list').innerHTML=project.scenes.map(s=>`<button class="dock-row ${s.id===active?'selected':''}" data-scene="${s.id}"><span class="row-icon">${icon('layers')}</span><span class="row-text">${esc(s.name)}${s.id===program?.id?'<small>In program</small>':''}</span></button>`).join('');
  document.querySelectorAll('[data-scene]').forEach(b=>b.onclick=()=>{active=b.dataset.scene;selected=null;renderDocks();save();});
  const items=current().items;
  $('sources-list').innerHTML=items.length?[...items].reverse().map(i=>{
    const s=source(i.sourceId); if (!s) return '';
    const rt=runtime.get(s.id);
    const offline=(['camera','screen','mic','phone'].includes(s.type)&&(!rt?.stream&&!rt?.relay||rt?.offline))||(s.type==='browser'&&!rt?.running);
    const detail=offline?'<small>Offline · reconnect in Properties</small>':rt?.relay?'<small data-camera-stats="'+s.id+'">Connecting frames…</small>':'';
    return `<div class="dock-row ${selected===s.id?'selected':''}" data-select="${s.id}" tabindex="0" role="button"><span class="row-icon">${icon(types[s.type]?.[1])}</span><span class="row-text">${esc(s.name)}${detail}</span><button class="mini ${i.visible?'':'off'}" data-eye="${s.id}" title="Toggle visibility" aria-label="Toggle visibility">${icon('eye')}</button><button class="mini ${i.locked?'':'off'}" data-lock="${s.id}" title="Toggle lock" aria-label="Toggle lock">${icon('lock')}</button></div>`;
  }).join(''):'<div class="dock-empty">Add a source with +</div>';
  document.querySelectorAll('[data-select]').forEach(b=>{ b.onclick=()=>{selected=b.dataset.select;renderDocks();}; b.ondblclick=()=>{selected=b.dataset.select;propertiesDialog();}; b.onkeydown=e=>{if(e.key==='Enter'){selected=b.dataset.select;renderDocks();}}; });
  document.querySelectorAll('[data-eye]').forEach(b=>b.onclick=e=>{e.stopPropagation();const i=items.find(x=>x.sourceId===b.dataset.eye);i.visible=!i.visible;renderDocks();save();});
  document.querySelectorAll('[data-lock]').forEach(b=>b.onclick=e=>{e.stopPropagation();const i=items.find(x=>x.sourceId===b.dataset.lock);i.locked=!i.locked;renderDocks();save();});
  for (const id of ['source-properties','source-up','source-down','source-remove','fit-source']) $(id).disabled=!item();
  $('source-filters').disabled=!filterable(item()&&source(item().sourceId));
  selectionBox(); renderMixer(); renderOutputs();
}
function renderMixer() {
  const ids=new Set([...(program?.items||[]),...current().items].map(i=>i.sourceId));
  const audio=[...ids].map(source).filter(s=>s&&runtime.get(s.id)?.gain);
  $('mixer-list').innerHTML=audio.length?audio.map(s=>`<div class="mixer-entry"><div><strong>${esc(s.name)}</strong><button class="mini" data-mute="${s.id}" title="Toggle mute">${s.muted?'Unmute':'Mute'}</button></div><div class="level"><i data-level="${s.id}"></i></div><input type="range" min="0" max="150" value="${s.volume}" data-volume="${s.id}" aria-label="Volume for ${esc(s.name)}"></div>`).join(''):'<div class="dock-empty">Audio inputs appear here.</div>';
  document.querySelectorAll('[data-mute]').forEach(b=>b.onclick=()=>{const s=source(b.dataset.mute);s.muted=!s.muted;updateAudio();renderMixer();save();});
  document.querySelectorAll('[data-volume]').forEach(b=>b.oninput=()=>{source(b.dataset.volume).volume=+b.value;updateAudio();save();});
}
function requireItem() { if (!item()) { toast('Select a source first.'); return null; } return item(); }
function reorder(delta) {
  const i=requireItem(); if (!i) return; const a=current().items,n=a.indexOf(i),m=n+delta;
  if(m>=0&&m<a.length){[a[n],a[m]]=[a[m],a[n]];renderDocks();save();}
}
$('source-up').onclick=()=>reorder(1); $('source-down').onclick=()=>reorder(-1);
$('source-remove').onclick=()=>{const i=requireItem();if(!i)return;current().items=current().items.filter(x=>x!==i);selected=null;renderDocks();save();};
$('fit-source').onclick=()=>{const i=requireItem();if(!i)return;i.t=transform(source(i.sourceId));selectionBox();save();};
$('new-source').onclick=addSourceDialog;
function sceneForm(rename=false) {
  dialog(rename?'Rename scene':'Add scene',`<form id="scene-form"><label class="field">Scene name<input id="scene-value" required maxlength="60" value="${esc(rename?current().name:'Scene '+(project.scenes.length+1))}"></label><div class="dialog-actions"><button class="btn primary" type="submit">${rename?'Save':'Create scene'}</button></div></form>`);
  $('scene-form').onsubmit=e=>{e.preventDefault();const name=$('scene-value').value.trim();if(!name)return;if(rename){current().name=name;if(program?.id===active)program.name=name;}else{const sc={id:uid(),name,items:[]};project.scenes.push(sc);active=sc.id;selected=null;}closeDialog();renderDocks();save();};
}
$('new-scene').onclick=()=>sceneForm(); $('rename-scene').onclick=()=>sceneForm(true);
$('delete-scene').onclick=()=>{
  if(project.scenes.length===1)return toast('Keep at least one scene.');
  dialog('Remove scene',`<p class="modal-copy">Remove ${esc(current().name)}? Its sources remain in the source library.</p><div class="dialog-actions">${action('Cancel','cancel-remove')}${action('Remove scene','confirm-remove',true)}</div>`);
  $('cancel-remove').onclick=closeDialog; $('confirm-remove').onclick=()=>{project.scenes=project.scenes.filter(s=>s.id!==active);active=project.scenes[0].id;selected=null;closeDialog();renderDocks();save();};
};
function propertiesDialog() {
  const i=requireItem(); if(!i)return; const s=source(i.sourceId), r=runtime.get(s.id)||{}, t=i.t;
  const fields=[['x','Position X'],['y','Position Y'],['w','Width'],['h','Height'],['rotation','Rotation °'],['opacity','Opacity %'],['cropL','Crop left %'],['cropR','Crop right %'],['cropT','Crop top %'],['cropB','Crop bottom %']];
  const device=['camera','mic','screen'].includes(s.type), media=['video','audio'].includes(s.type);
  dialog('Source properties',`<form id="properties-form"><label class="field">Source name<input id="prop-name" value="${esc(s.name)}" required maxlength="80"></label>
    ${s.type==='text'?`<label class="field">Text<textarea id="prop-text" rows="3">${esc(s.text)}</textarea></label><div class="form-grid"><label class="field">Font size<input id="prop-size" type="number" min="8" max="240" value="${s.fontSize||48}"></label><label class="field">Font<select id="prop-font">${['Arial','Segoe UI','Verdana','Georgia','monospace'].map(f=>`<option ${f===s.font?'selected':''}>${f}</option>`).join('')}</select></label></div>`:''}
    ${['text','color'].includes(s.type)?`<label class="field">Color<input id="prop-color" type="color" value="${esc(s.color||'#ffffff')}"></label>`:''}
    ${media?`<label class="field"><input id="prop-loop" type="checkbox" ${s.loop?'checked':''}> Loop media</label><div class="dialog-actions">${action(r.element?.paused?'Play media':'Pause media','media-play')}${action('Restart','media-restart')}</div>`:''}
    ${device?`<label class="field">Device<select id="prop-device"><option value="">Default device</option></select></label><div class="dialog-actions">${action('Reconnect source','reconnect-device')}</div>`:''}
    ${s.type==='phone'?`<div class="dialog-actions">${action('Reconnect phone','reconnect-phone')}</div>`:''}
    ${s.type==='browser'?`<label class="field">Website URL<input id="prop-browser-url" type="url" value="${esc(s.url)}"></label><div class="dialog-actions">${action(r.running?'Stop browser':'Start browser','browser-toggle')}</div>`:''}
    <p class="hint">Transform values use the 1280 × 720 canvas. Crop values are percentages of the original source.</p>
    <div class="form-grid">${fields.map(([k,n])=>`<label class="field">${n}<input type="number" step="1" id="prop-${k}" value="${Math.round(t[k])}" required></label>`).join('')}</div>
    <div id="prop-error" class="error-text"></div><div class="dialog-actions">${action('Fit to screen','prop-fit')}<button type="submit" class="btn primary">Apply</button></div></form>`,true);
  $('prop-fit').onclick=()=>{const fit=transform(s);for(const [k] of fields) $('prop-'+k).value=fit[k];};
  if(media){
    $('media-play').onclick=()=>{ensureAudio();const e=r.element;if(!e)return;if(e.paused)e.play().catch(()=>toast('Playback failed.'));else e.pause();$('media-play').textContent=e.paused?'Play media':'Pause media';};
    $('media-restart').onclick=()=>{if(r.element){r.element.currentTime=0;r.element.play().catch(()=>{});}};
  }
  if(s.type==='phone')$('reconnect-phone').onclick=()=>{pendingPhoneSource=s.id;pendingPhoneScene=active;showPhoneDialog();};
  if(s.type==='browser')$('browser-toggle').onclick=async()=>{
    try{
      if(runtime.get(s.id)?.running){await stopBrowser(s);toast('Browser source stopped.');}
      else{s.url=$('prop-browser-url').value.trim();await startBrowser(s);toast('Browser source started.');}
      save();renderDocks();propertiesDialog();
    }catch(e){$('prop-error').textContent=e.message;}
  };
  if(device){
    navigator.mediaDevices?.enumerateDevices().then(devices=>{
      const kind=s.type==='camera'?'videoinput':'audioinput';
      if(s.type!=='screen') for(const d of devices.filter(d=>d.kind===kind&&d.deviceId&&d.deviceId!=='default')){
        const opt=document.createElement('option');opt.value=d.deviceId;opt.textContent=d.label||'Device';opt.selected=d.deviceId===s.deviceId;$('prop-device')?.append(opt);
      }
    }).catch(()=>{});
    $('reconnect-device').onclick=async()=>{
      try{
        const deviceId=$('prop-device').value;
        let stream;
        if(s.type==='screen')stream=await navigator.mediaDevices.getDisplayMedia({video:true,audio:true});
        else if(s.type==='mic')stream=await navigator.mediaDevices.getUserMedia({audio:{...voiceConstraints(),...(deviceId?{deviceId:{exact:deviceId}}:{})}});
        else stream=await navigator.mediaDevices.getUserMedia({video:deviceId?{deviceId:{exact:deviceId}}:true,audio:s.withMic?voiceConstraints():false});
        const old=runtime.get(s.id);old?.stream?.getTracks().forEach(t=>t.stop());old?.input?.disconnect();old?.gain?.disconnect();old?.analyser?.disconnect();
        runtime.delete(s.id);bindStream(s.id,stream);s.deviceId=deviceId;closeDialog();renderDocks();save();toast('Source reconnected.');
      }catch(e){$('prop-error').textContent=e.message||'Could not reconnect.';}
    };
  }
  $('properties-form').onsubmit=e=>{
    e.preventDefault();const vals=Object.fromEntries(fields.map(([k])=>[k,Number($('prop-'+k).value)]));
    if(vals.w<1||vals.h<1||vals.w>10000||vals.h>10000||vals.opacity<0||vals.opacity>100||['cropL','cropR','cropT','cropB'].some(k=>vals[k]<0||vals[k]>=100)||vals.cropL+vals.cropR>=100||vals.cropT+vals.cropB>=100){$('prop-error').textContent='Use positive sizes, opacity 0–100, and crop totals below 100%.';return;}
    Object.assign(t,vals);s.name=$('prop-name').value.trim()||s.name;
    if(s.type==='text'){s.text=$('prop-text').value;s.fontSize=Number($('prop-size').value)||48;s.font=$('prop-font').value;}
    if(['text','color'].includes(s.type))s.color=$('prop-color').value;
    if(media){s.loop=$('prop-loop').checked;if(r.element)r.element.loop=s.loop;}
    if(s.type==='browser'&&$('prop-browser-url').value.trim()!==s.url){stopBrowser(s).catch(()=>{});s.url=$('prop-browser-url').value.trim();}
    closeDialog();renderDocks();save();
  };
}
$('source-properties').onclick=propertiesDialog;
function drawFilterMonitor(){
  const m=filterMonitor,canvas=$('filter-preview');if(!m||!canvas)return;
  const s=source(m.id),r=runtime.get(m.id),ctx=canvas.getContext('2d');
  ctx.clearRect(0,0,canvas.width,canvas.height);m.bounds=null;
  if(!s||!r?.element)return;
  const [w,h]=sourceDimensions(s);if(!w||!h)return;
  const k=Math.min(canvas.width/w,canvas.height/h),dw=w*k,dh=h*k,x=(canvas.width-dw)/2,y=(canvas.height-dh)/2;
  const image=m.original||m.picking?r.element:filteredSource(s,r,w,h);
  try{ctx.drawImage(image,x,y,dw,dh);m.bounds={x,y,w:dw,h:dh,sourceW:w,sourceH:h};}catch{}
}
function filtersDialog(){
  const i=requireItem();if(!i)return;const s=source(i.sourceId);if(!filterable(s))return;
  const f={...ProLiveFilters.defaults(),...s.filters};
  const sliders=[
    ['similarity','Similarity',0,100,'How closely a pixel must match the key color.'],
    ['smoothness','Edge softness',0,100,'Softens the transition around edges.'],
    ['spill','Spill reduction',0,100,'Reduces color spill near the keyed area.'],
    ['brightness','Brightness',-50,50,''],
    ['contrast','Contrast',-50,50,''],
    ['saturation','Saturation',0,200,'']
  ];
  const slider=(n)=>{const [key,name,min,max,hint]=n;return `<label class="filter-range"><span>${name} <output id="value-${key}">${f[key]}%</output></span><input type="range" id="filter-${key}" min="${min}" max="${max}" value="${f[key]}">${hint?`<small>${hint}</small>`:''}</label>`;};
  dialog('Filters · '+s.name,`<p class="modal-copy">Filters apply to this source in every scene, including the live Program output.</p>
    <div class="filter-monitor"><canvas id="filter-preview" width="480" height="270" aria-label="Live source filter preview"></canvas></div>
    <div class="filter-preview-actions"><label><input type="checkbox" id="filter-original"> Show original</label><button type="button" class="tool-button" id="pick-color">Pick key color</button></div>
    <p class="hint" id="pick-hint">Pick a color from the original image or use a preset.</p>
    <fieldset class="filter-group"><legend>Chroma key</legend>
      <label class="field"><input type="checkbox" id="filter-keyEnabled" ${f.keyEnabled?'checked':''}> Remove background color</label>
      <div class="filter-preview-actions"><label class="field">Key color <input type="color" id="filter-keyColor" value="${esc(f.keyColor)}"></label>
        <button type="button" class="tool-button" id="preset-green">Green</button><button type="button" class="tool-button" id="preset-blue">Blue</button></div>
      ${sliders.slice(0,3).map(slider).join('')}
    </fieldset>
    <fieldset class="filter-group"><legend>Color correction</legend>${sliders.slice(3).map(slider).join('')}</fieldset>
    <div class="dialog-actions">${action('Reset filters','reset-filters')}${action('Done','done-filters',true)}</div>`,true);
  filterMonitor={id:s.id,original:false,picking:false,bounds:null};
  const commit=()=>{s.filters={...f};save();};
  const stopPicking=()=>{if(!filterMonitor)return;filterMonitor.picking=false;$('pick-color').textContent='Pick key color';$('pick-hint').textContent='Pick a color from the original image or use a preset.';};
  const setColor=color=>{f.keyColor=color;f.keyEnabled=true;$('filter-keyColor').value=color;$('filter-keyEnabled').checked=true;stopPicking();commit();};
  $('filter-keyEnabled').onchange=e=>{f.keyEnabled=e.target.checked;commit();};
  $('filter-keyColor').oninput=e=>setColor(e.target.value);
  $('preset-green').onclick=()=>setColor('#00ff00');$('preset-blue').onclick=()=>setColor('#0000ff');
  for(const [key] of sliders)$('filter-'+key).oninput=e=>{f[key]=+e.target.value;$('value-'+key).textContent=f[key]+'%';commit();};
  $('filter-original').onchange=e=>{if(filterMonitor)filterMonitor.original=e.target.checked;};
  $('pick-color').onclick=()=>{
    if(!filterMonitor)return;
    if(filterMonitor.picking){stopPicking();return;}
    filterMonitor.picking=true;$('pick-color').textContent='Cancel picking';$('pick-hint').textContent='Tap the background color in the preview.';
  };
  $('filter-preview').onclick=e=>{
    const m=filterMonitor;if(!m?.picking||!m.bounds)return;
    const canvas=e.currentTarget,rect=canvas.getBoundingClientRect(),b=m.bounds;
    const x=(e.clientX-rect.left)/rect.width*canvas.width,y=(e.clientY-rect.top)/rect.height*canvas.height;
    if(x<b.x||y<b.y||x>=b.x+b.w||y>=b.y+b.h)return;
    try{
      const r=runtime.get(s.id),sample=document.createElement('canvas');sample.width=sample.height=1;
      const ctx=sample.getContext('2d',{willReadFrequently:true}),sx=(x-b.x)/b.w*b.sourceW,sy=(y-b.y)/b.h*b.sourceH;
      ctx.drawImage(r.element,sx,sy,1,1,0,0,1,1);
      const p=ctx.getImageData(0,0,1,1).data;
      setColor('#'+[...p].slice(0,3).map(v=>v.toString(16).padStart(2,'0')).join(''));
    }catch{toast('Could not sample this source. Choose a preset or color.');}
  };
  $('reset-filters').onclick=()=>{delete s.filters;save();filtersDialog();};
  $('done-filters').onclick=closeDialog;
  drawFilterMonitor();
}
$('source-filters').onclick=filtersDialog;
const surface=$('preview-surface'); let drag=null;
function canvasPoint(e) { const b=surface.getBoundingClientRect();return [(e.clientX-b.left)/b.width*1280,(e.clientY-b.top)/b.height*720]; }
function hit(x,y) {
  return [...current().items].reverse().find(i=>{
    const s=source(i.sourceId),t=i.t;if(!i.visible||i.locked||!s||['mic','audio'].includes(s.type))return false;
    const [lx,ly]=rotate(x-t.x-t.w/2,y-t.y-t.h/2,-t.rotation);
    return Math.abs(lx)<=t.w/2&&Math.abs(ly)<=t.h/2;
  });
}
surface.addEventListener('pointerdown',e=>{
  if(e.button!==0)return; const p=canvasPoint(e), handle=e.target.closest('[data-handle]')?.dataset.handle;
  let i=handle?item():hit(...p);if(!i){selected=null;renderDocks();return;}
  selected=i.sourceId;drag={pointer:e.pointerId,start:p,t:clone(i.t),i,handle};surface.setPointerCapture(e.pointerId);renderDocks();e.preventDefault();
});
surface.addEventListener('pointermove',e=>{
  if(!drag||drag.pointer!==e.pointerId)return;const p=canvasPoint(e),t=drag.i.t,orig=drag.t;
  if(!drag.handle){t.x=Math.round(orig.x+p[0]-drag.start[0]);t.y=Math.round(orig.y+p[1]-drag.start[1]);}
  else{
    const sx=drag.handle.includes('e')?1:-1,sy=drag.handle.includes('s')?1:-1;
    const [ax,ay]=rotate(-sx*orig.w/2,-sy*orig.h/2,orig.rotation);
    const anchor=[orig.x+orig.w/2+ax,orig.y+orig.h/2+ay];
    const [lx,ly]=rotate(p[0]-anchor[0],p[1]-anchor[1],-orig.rotation);
    let w=Math.max(20,Math.min(10000,lx*sx)),h=Math.max(20,Math.min(10000,ly*sy));
    if(!e.shiftKey){const ratio=orig.w/orig.h;h=w/ratio;if(h<20){h=20;w=h*ratio;}}
    const [cx,cy]=rotate(sx*w/2,sy*h/2,orig.rotation);
    Object.assign(t,{w:Math.round(w),h:Math.round(h),x:Math.round(anchor[0]+cx-w/2),y:Math.round(anchor[1]+cy-h/2)});
  }
  selectionBox();
});
function endDrag(e){if(drag&&drag.pointer===e.pointerId){drag=null;save();}}
surface.addEventListener('pointerup',endDrag);surface.addEventListener('pointercancel',endDrag);
document.addEventListener('keydown',e=>{
  if($('studio-dialog').open||/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName))return;
  const i=item();if(!i||i.locked)return;
  if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){
    e.preventDefault();const n=e.shiftKey?10:1;if(e.key==='ArrowLeft')i.t.x-=n;if(e.key==='ArrowRight')i.t.x+=n;if(e.key==='ArrowUp')i.t.y-=n;if(e.key==='ArrowDown')i.t.y+=n;selectionBox();save();
  }
});
function showPhoneDialog() {
  const base=session?.tunnelUrl, link=base?base+'/phone#key='+session.invite:'';
  dialog('Connect a phone camera',`<p class="modal-copy">Pro Live uses a fast secure relay for phone video and audio. Scan the QR code with your phone, open the link in its browser, then tap Connect camera.</p>
    ${link?`<div class="pair-qr" id="phone-qr"></div><label class="field">Phone invite link<input id="phone-url" value="${esc(link)}" readonly></label><p class="hint">Use Fast mode first. Allow camera access on the phone. Microphone access is optional. If the link fails, try mobile data or another browser. Anyone with the link can connect while it is active.</p><div class="dialog-actions">${action('Stop tunnel','stop-tunnel')}${action('Copy link','copy-link',true)}</div>`:
    `<p class="hint">${session?.hasTunnel?'The link uses a free Cloudflare Quick Tunnel. No domain is required.':'Cloudflared is missing. Place cloudflared in the tools folder or install it on PATH.'}</p><p class="hint">Starting the tunnel makes the phone invite page reachable over the internet.</p><div class="dialog-actions">${action('Start phone link','start-tunnel',true)}</div>`}`);
  if(link){
    try{$('phone-qr').innerHTML=makeQr(link);}catch{$('phone-qr').textContent='Copy the link';}
    $('copy-link').onclick=async()=>{try{await navigator.clipboard.writeText(link);toast('Phone invite copied.');}catch{$('phone-url').select();toast('Copy the selected link.');}};
    $('stop-tunnel').onclick=async()=>{try{const r=await api('/api/tunnel/stop');session.tunnelUrl='';session.invite=r.invite;showPhoneDialog();toast('Phone link stopped.');}catch(e){toast(e.message);}};
  }else{
    $('start-tunnel').disabled=!session?.hasTunnel;
    $('start-tunnel').onclick=async()=>{
      const b=$('start-tunnel');b.disabled=true;b.textContent='Starting secure link…';
      try{const r=await api('/api/tunnel/start');session.tunnelUrl=r.url;session.invite=r.invite;showPhoneDialog();}
      catch(e){toast(e.message);if($('start-tunnel')){$('start-tunnel').disabled=false;$('start-tunnel').textContent='Start phone link';}}
    };
  }
}
function showMobileDialog(){
  const link=session?.tunnelUrl?session.tunnelUrl+'/#studio='+session.mobileAccess:'';
  dialog('Open Pro Live on your phone',`<p class="modal-copy">This private link opens the full studio on a phone, including scenes, camera, microphone and live outputs.</p>
    ${link?`<div class="pair-qr" id="mobile-qr"></div><label class="field">Private studio link<input id="mobile-url" value="${esc(link)}" readonly></label>
    <p class="hint">Anyone with this link can control your studio and broadcasts. Keep it private. The server must remain running. For Android-only hosting, see the phone setup guide in the download.</p>
    <div class="dialog-actions">${action('Copy private link','copy-mobile',true)}</div>`:
    `<p class="hint">Start the free HTTPS tunnel to open the studio on another device.</p><div class="dialog-actions">${action('Start secure link','start-mobile',true)}</div>`}`);
  if(link){
    try{$('mobile-qr').innerHTML=makeQr(link);}catch{$('mobile-qr').hidden=true;}
    $('copy-mobile').onclick=async()=>{try{await navigator.clipboard.writeText(link);toast('Private studio link copied.');}catch{$('mobile-url').select();toast('Copy the selected link.');}};
  }else{
    $('start-mobile').disabled=!session?.hasTunnel;
    $('start-mobile').onclick=async()=>{const b=$('start-mobile');b.disabled=true;b.textContent='Starting secure link…';try{await api('/api/tunnel/start');session=await getSession();showMobileDialog();}catch(e){toast(e.message);b.disabled=false;b.textContent='Start secure link';}};
  }
}
$('mobile-link').onclick=showMobileDialog;
$('mobile-camera').onclick=()=>addDevice('camera');
$('enable-audio').onclick=()=>{ensureAudio();audioCtx.resume().then(()=>toast('Audio enabled. Check the master meter while speaking.')).catch(()=>toast('Allow audio playback in your browser.'));};
$('master-volume').oninput=()=>{project.masterVolume=+$('master-volume').value;$('master-value').textContent=project.masterVolume+'%';if(audioMaster)audioMaster.gain.value=project.masterVolume/100;save();};
function phoneDialog(){showPhoneDialog();}
$('phone-link').onclick=()=>{pendingPhoneScene=active;pendingPhoneSource=null;showPhoneDialog();};
async function signal(to,data){return api('/api/signal',{from:'studio',to,key:session.owner,data});}
function peer(id) {
  if(peers.has(id))return peers.get(id);
  const pc=new RTCPeerConnection({iceServers:session.iceServers});peers.set(id,pc);ice.set(id,[]);
  pc.onicecandidate=e=>{if(e.candidate)signal(id,{candidate:e.candidate.toJSON()}).catch(()=>{});};
  pc.ontrack=e=>{
    const stream=e.streams[0];if(!stream)return;
    let s=project.sources.find(x=>x.peerId===id);
    if(!s){
      s=pendingPhoneSource&&source(pendingPhoneSource);
      if(s){
        const old=runtime.get(s.id);old?.input?.disconnect();old?.gain?.disconnect();old?.analyser?.disconnect();runtime.delete(s.id);
        s.peerId=id;pendingPhoneSource=null;bindStream(s.id,stream);renderDocks();toast('Phone camera reconnected.');
      }else{
        s=addMetadata('phone','Phone camera '+(project.sources.filter(x=>x.type==='phone').length+1),{peerId:id});
        bindStream(s.id,stream);insert(s,pendingPhoneScene||active);toast('Phone camera connected.');
      }
    }else{
      let r=runtime.get(s.id);
      if(!r?.stream||r.offline){
        r?.input?.disconnect();r?.gain?.disconnect();r?.analyser?.disconnect();runtime.delete(s.id);bindStream(s.id,stream);renderDocks();save();return;
      }
      if(r&&!r.element&&stream.getVideoTracks().length){r.element=document.createElement('video');r.element.srcObject=stream;r.element.muted=true;r.element.autoplay=true;r.element.playsInline=true;r.element.play().catch(()=>{});}
      if(r&&!r.gain&&stream.getAudioTracks().length)attachAudio(s.id,ctx=>ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks())));
      renderDocks();
    }
  };
  pc.onconnectionstatechange=()=>{if(pc.connectionState==='failed'){toast('Phone connection failed. Check the network or configure a TURN server.');pc.close();peers.delete(id);}};
  return pc;
}
function connectFeed(){
  feed=createSignalFeed('studio',session.owner,async(event,payload)=>{
    if(event==='peer-left'){
      const id=payload.id;peers.get(id)?.close();peers.delete(id);ice.delete(id);
      const s=project.sources.find(x=>x.peerId===id),r=s&&runtime.get(s.id);if(r){r.offline=true;r.stream?.getTracks().forEach(t=>t.stop());}
      renderDocks();return;
    }
    if(event!=='signal')return;
    const {from,data}=payload;
    if(data.description?.type==='offer'&&peers.get(from)?.remoteDescription){peers.get(from).close();peers.delete(from);ice.delete(from);}
    const pc=peer(from);
    try{
      if(data.description){
        await pc.setRemoteDescription(data.description);
        for(const candidate of ice.get(from)||[])await pc.addIceCandidate(candidate);ice.set(from,[]);
        if(data.description.type==='offer'){await pc.setLocalDescription(await pc.createAnswer());await signal(from,{description:pc.localDescription.toJSON()});}
      }else if(data.candidate){if(pc.remoteDescription)await pc.addIceCandidate(data.candidate);else ice.get(from).push(data.candidate);}
    }catch(e){toast('Phone connection: '+e.message);}
  },ok=>{$('connection-status').innerHTML=ok?'<i></i> Studio connected':'Reconnecting to studio';});
}
function renderOutputs(){
  $('outputs-list').innerHTML=project.outputs.map(d=>`<div class="output-entry"><span class="row-icon">${icon('broadcast')}</span><div style="flex:1;min-width:0"><strong>${esc(d.name)}</strong><div class="hint">${keys.get(d.id)?'Key configured':'Key required'}</div></div><button class="mini" data-output="${d.id}">Set up</button></div>`).join('');
  document.querySelectorAll('[data-output]').forEach(b=>b.onclick=()=>outputDialog(b.dataset.output));
}
function outputDialog(id){
  if(live)return toast('End the broadcast before editing outputs.');
  const existing=project.outputs.find(d=>d.id===id), d=existing||{id:uid(),name:'YouTube '+(project.outputs.length+1),url:'rtmp://a.rtmp.youtube.com/live2'};
  dialog(existing?'Configure stream output':'Add stream output',`<form id="output-form"><label class="field">Channel name<input id="out-name" required maxlength="60" value="${esc(d.name)}"></label>
    <label class="field">RTMP server URL<input id="out-url" required value="${esc(d.url)}"></label>
    <label class="field">Stream key<input id="out-key" type="password" autocomplete="off" value="${esc(keys.get(d.id)||'')}" placeholder="Paste this channel's stream key"></label>
    <p class="hint">Use the server URL and key from this channel’s YouTube Live Control Room. Keys stay in memory until this tab closes.</p><p id="out-error" class="error-text"></p>
    <div class="dialog-actions">${existing?action('Remove','out-remove'):''}<button class="btn primary" type="submit">Save output</button></div></form>`);
  if(existing)$('out-remove').onclick=()=>{project.outputs=project.outputs.filter(x=>x.id!==id);keys.delete(id);closeDialog();renderOutputs();save();};
  $('output-form').onsubmit=e=>{
    e.preventDefault();const url=$('out-url').value.trim(),name=$('out-name').value.trim();
    try{const u=new URL(url);if(!['rtmp:','rtmps:'].includes(u.protocol)||!u.hostname||u.username||u.password)throw 0;}catch{$('out-error').textContent='Enter a valid RTMP or RTMPS server URL.';return;}
    if(!name)return;Object.assign(d,{name,url});if(!existing)project.outputs.push(d);
    keys.set(d.id,$('out-key').value.trim());closeDialog();renderOutputs();save();toast('Output saved.');
  };
}
$('new-output').onclick=()=>outputDialog();
function outputStream(){
  if(!$('program-canvas').captureStream)throw new Error('This browser cannot stream a canvas. Use a browser with canvas capture support.');
  ensureAudio();return new MediaStream([...$('program-canvas').captureStream(30).getVideoTracks(),...audioOut.stream.getAudioTracks()]);
}
const recorderType=()=>window.MediaRecorder&&['video/webm;codecs=vp8,opus','video/webm;codecs=vp9,opus','video/webm','video/mp4;codecs=avc1,mp4a.40.2','video/mp4'].find(t=>MediaRecorder.isTypeSupported(t));
function recordUI(){ $('record-btn').classList.toggle('danger',!!recording);$('record-btn').innerHTML=icon('record')+(recording?' Stop recording':' Record'); }
$('record-btn').onclick=async()=>{
  if(recording){recording.stop();return;}
  if(!visual(program))return toast('Transition a video or image scene to Program first.');
  try{
    if(!recorderType())throw new Error('Recording is unavailable in this browser.');
    ensureAudio();await audioCtx.resume();const stream=outputStream(),rec=new MediaRecorder(stream,{mimeType:recorderType(),videoBitsPerSecond:3500000}),chunks=[];
    rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
    rec.onstop=()=>{const blob=new Blob(chunks,{type:rec.mimeType||'video/webm'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='pro-live-'+new Date().toISOString().replace(/[:.]/g,'-')+(blob.type.includes('mp4')?'.mp4':'.webm');a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);stream.getVideoTracks().forEach(t=>t.stop());recording=null;recordUI();toast('Recording downloaded.');};
    rec.onerror=()=>{toast('Recording failed.');if(rec.state!=='inactive')rec.stop();};
    rec.start(1000);recording=rec;recordUI();
  }catch(e){toast(e.message||'Recording unavailable.');}
};
function liveUI(){
  $('live-btn').classList.toggle('danger',!!live||orphaned);$('live-btn').innerHTML=icon('broadcast')+(live||orphaned?' End live':' Go live');$('on-air').hidden=!(live||orphaned);
}
function liveDialog(){
  if(!session?.hasFfmpeg){dialog('Encoder unavailable','<p class="modal-copy">FFmpeg is required. Check the tools folder or set FFMPEG_PATH and restart Studio.</p>');return;}
  const ready=project.outputs.filter(d=>keys.get(d.id));
  dialog('Go live to outputs',`<p class="modal-copy">Program output will be sent to every selected channel. Check each channel’s YouTube Live Control Room for reception.</p>
    ${ready.length?ready.map(d=>`<label class="field"><input type="checkbox" name="live-output" value="${d.id}" checked> ${esc(d.name)}</label>`).join(''):'<p class="hint">Configure stream keys in Stream outputs first.</p>'}
    <p id="live-error" class="error-text"></p><div class="dialog-actions">${action('Start broadcast','start-live',true)}</div>`);
  $('start-live').onclick=async()=>{
    const ids=[...document.querySelectorAll('[name="live-output"]:checked')].map(e=>e.value);
    if(!ids.length||!visual(program)){ $('live-error').textContent=!ids.length?'Select at least one configured output.':'Transition a scene to Program first.';return;}
    $('start-live').disabled=true;
    try{await startLive(ready.filter(d=>ids.includes(d.id)));closeDialog();}catch(e){if($('live-error'))$('live-error').textContent=e.message;if($('start-live'))$('start-live').disabled=false;}
  };
}
async function startLive(outputs){
  const mime=recorderType();if(!mime)throw new Error('This browser cannot encode live video. Try a current Chrome browser.');
  if(!$('program-canvas').captureStream)throw new Error('This browser cannot capture the studio canvas. Try Chrome on Android.');
  ensureAudio();await audioCtx.resume();
  const targets=outputs.map(d=>({url:d.url.replace(/\/$/,'')+'/'+keys.get(d.id).replace(/^\//,'')}));
  const result=await api('/api/stream/start',{targets,format:mime.includes('mp4')?'mp4':'webm'});
  let stream,rec;try{stream=outputStream();rec=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:2500000,audioBitsPerSecond:128000});}
  catch(e){await api('/api/stream/stop');throw e;}
  const l={rec,stream,id:result.id,queue:Promise.resolve(),stopping:false,warning:''};
  rec.ondataavailable=e=>{
    if(!e.data.size)return;
    l.queue=l.queue.then(async()=>{
      const r=await fetch('/api/stream/chunk',{method:'POST',headers:{'X-Studio-Key':session.owner,'X-Stream-Id':l.id},body:e.data,signal:AbortSignal.timeout(15000)});
      const data=await r.json();if(!r.ok)throw new Error(data.error||'Upload failed.');
      if(data.warnings?.length&&data.warnings[0]!==l.warning){l.warning=data.warnings[0];toast(l.warning);}
    }).catch(err=>{if(!l.stopping){toast(err.message);setTimeout(stopLive,0);}});
  };
  rec.onerror=()=>{toast('Broadcast encoding failed.');stopLive();};
  rec.onstop=async()=>{await l.queue;await api('/api/stream/stop').catch(()=>{});stream.getVideoTracks().forEach(t=>t.stop());live=null;liveUI();};
  try{rec.start(1000);}catch(e){await api('/api/stream/stop');throw e;}
  live=l;liveUI();toast('Sending program to selected outputs.');
}
function stopLive(){if(!live||live.stopping)return;live.stopping=true;if(live.rec.state!=='inactive')live.rec.stop();else{api('/api/stream/stop').catch(()=>{});live=null;liveUI();}}
$('live-btn').onclick=async()=>{
  if(orphaned){try{await api('/api/stream/stop');orphaned=false;liveUI();toast('Previous broadcast stopped.');}catch(e){toast(e.message);}return;}
  if(live)stopLive();else liveDialog();
};
let cameraSocket=null, cameraRetry=0, cameraTimer, cameraPing=0, relayOnline=false;
const relayIds=new Map();
function cameraHealth(){
  const count=relayIds.size,badge=$('camera-health');
  badge.className='connection-badge '+(relayOnline?'ready':'error');
  badge.textContent=relayOnline?(count?count+' connected':'Ready'):'Reconnecting';
  $('camera-health-detail').textContent=relayOnline
    ? (count?'Fast relay active · '+count+' phone camera'+(count===1?'':'s')+' · Select a source to arrange it.':'Fast relay ready · Open Connect phone for a secure QR invite.')
    : 'Camera relay is reconnecting to the local studio server.';
}
function relayJoined(id,name){
  let s=project.sources.find(x=>x.type==='phone'&&x.peerId===id);
  if(!s&&pendingPhoneSource){s=source(pendingPhoneSource);pendingPhoneSource=null;if(s)s.peerId=id;}
  if(!s){s=addMetadata('phone',name||'Phone camera',{peerId:id});insert(s,pendingPhoneScene||active);}
  let r=runtime.get(s.id);
  if(!r||!r.relay){r={relay:true};runtime.set(s.id,r);}
  r.offline=false;r.frameCount=0;r.lastCount=0;r.rtt=0;r.quality='Fast';r.autoFitId=s.id;
  relayIds.set(id,s.id);renderDocks();cameraHealth();toast('Phone camera connected.');
}
function relayLeft(id){
  const sid=relayIds.get(id),r=sid&&runtime.get(sid);relayIds.delete(id);
  if(r){r.offline=true;r.pendingFrame=null;r.element?.close?.();r.element=null;r.nextAudioTime=0;}
  renderDocks();cameraHealth();
}
function relayVideo(r,bytes){
  r.frameCount++;r.pendingFrame=bytes;
  if(r.decoding)return;
  r.decoding=true;
  (async()=>{
    while(r.pendingFrame&&!r.offline){
      const frame=r.pendingFrame;r.pendingFrame=null;
      try{
        const bmp=await createImageBitmap(new Blob([frame],{type:'image/jpeg'}));if(r.offline){bmp.close();break;}
        r.element?.close?.();r.element=bmp;
        if(r.autoFitId){
          const sid=r.autoFitId;r.autoFitId=null;const k=Math.min(1280/bmp.width,720/bmp.height),w=Math.round(bmp.width*k),h=Math.round(bmp.height*k);
          for(const sc of [...project.scenes,program].filter(Boolean))for(const i of sc.items.filter(i=>i.sourceId===sid)){
            const t=i.t;if(t.x===0&&t.y===0&&t.w===1280&&t.h===720&&t.rotation===0)Object.assign(t,{x:Math.round((1280-w)/2),y:Math.round((720-h)/2),w,h});
          }
          selectionBox();save();
        }
      }catch{}
    }
    r.decoding=false;
  })();
}
function relayAudio(r,buffer,offset){
  if(!audioCtx||audioCtx.state!=='running'||buffer.byteLength-offset<7)return;
  const view=new DataView(buffer),rate=view.getUint32(offset+1),length=Math.floor((buffer.byteLength-offset-5)/2);
  if(rate<8000||rate>96000||length<1||length>8192)return;
  try{
    if(!r.gain){makeChannel(r,{type:'phone'});updateAudio();renderMixer();}
    const b=audioCtx.createBuffer(1,length,rate),samples=b.getChannelData(0);
    for(let n=0;n<length;n++)samples[n]=view.getInt16(offset+5+n*2,true)/32768;
    const now=audioCtx.currentTime;if(!r.nextAudioTime||r.nextAudioTime<now+.005||r.nextAudioTime>now+.5)r.nextAudioTime=now+.10;
    const node=audioCtx.createBufferSource();node.buffer=b;node.connect(r.gain);node.start(r.nextAudioTime);r.nextAudioTime+=b.duration;
  }catch{}
}
function connectFastRelay(){
  clearTimeout(cameraTimer);
  const ws=new WebSocket(location.origin.replace(/^http/,'ws')+'/api/camera/relay');cameraSocket=ws;ws.binaryType='arraybuffer';
  ws.onopen=()=>ws.send(JSON.stringify({role:'studio',key:session.owner}));
  ws.onmessage=e=>{
    if(typeof e.data==='string'){
      let m;try{m=JSON.parse(e.data);}catch{return;}
      if(m.type==='ready'){relayOnline=true;cameraRetry=0;cameraHealth();return;}
      if(m.type==='camera-joined')return relayJoined(m.id,m.name);
      if(m.type==='camera-left')return relayLeft(m.id);
      if(m.type==='camera-stats'){const r=runtime.get(relayIds.get(m.id));if(r){r.rtt=m.rtt;r.quality=m.quality;}return;}
      if(m.type==='pong')cameraPing=Date.now()-m.at;
      return;
    }
    const b=e.data,view=new Uint8Array(b);if(view.length<4)return;
    const n=view[0],id=new TextDecoder().decode(view.subarray(1,1+n)),offset=1+n,r=runtime.get(relayIds.get(id));if(!r||r.offline)return;
    if(view[offset]===1)relayVideo(r,view.slice(offset+1));
    else if(view[offset]===2)relayAudio(r,b,offset);
  };
  ws.onerror=()=>{};
  ws.onclose=e=>{
    if(cameraSocket!==ws)return;relayOnline=false;
    for(const id of [...relayIds.keys()])relayLeft(id);cameraHealth();
    if(e.reason==='Studio replaced'){$('camera-health-detail').textContent='Another Pro Live tab is using the camera relay. Keep one studio tab open.';return;}
    cameraTimer=setTimeout(connectFastRelay,Math.min(5000,400*2**cameraRetry++));
  };
}
setInterval(()=>{
  if(cameraSocket?.readyState===WebSocket.OPEN)cameraSocket.send(JSON.stringify({type:'ping',at:Date.now()}));
  for(const [id,sid] of relayIds){
    const r=runtime.get(sid);if(!r)continue;
    const fps=r.frameCount-r.lastCount;r.lastCount=r.frameCount;
    const el=document.querySelector('[data-camera-stats="'+sid+'"]');
    if(el)el.textContent=(r.quality||'Fast')+' · '+fps+' fps'+(r.rtt?' · '+r.rtt+' ms':'');
  }
},1000);
function help(){
  dialog('Studio guide',`<ol class="guide-list"><li><strong>Create scenes.</strong> Use + in Scenes. Select a scene to edit its Preview.</li>
    <li><strong>Add sources.</strong> Use + in Sources for images, videos, text, colors, cameras, screens, microphones and phone cameras. Reuse an existing source in another scene.</li>
    <li><strong>Arrange layers.</strong> Select a source and drag it in Preview. Drag a corner to resize. Hold Shift for free resizing. Use Properties for precise position, size, crop, rotation and opacity. Use arrows to change layer order.</li>
    <li><strong>Send to Program.</strong> Choose Cut or Fade and click Transition to program. Recording and live outputs use Program.</li>
    <li><strong>Connect phones.</strong> Open Phone link and start the temporary HTTPS link. Scan the QR code on each phone and grant camera and microphone access.</li>
    <li><strong>Stream to YouTube.</strong> Set up each of the three outputs with its own channel’s server URL and stream key. Select outputs when going live. Keep this tab in the foreground.</li></ol>
    <p class="hint">Camera relay sends video and optional microphone audio through the HTTPS tunnel. Start with Fast quality, keep the phone screen awake, and check the FPS and round-trip time beside the source. Local cameras need browser permission. Add a separate Microphone source for local audio.</p>`);
}
$('help').onclick=help;
async function init(){
  let savedProgram=null;
  try{
    db=await openDB();const saved=await store('project','current',null,true);
    if(saved?.project?.scenes?.length){project=saved.project;active=project.scenes.some(s=>s.id===saved.active)?saved.active:project.scenes[0].id;savedProgram=saved.program;}
    for(const s of project.sources){
      if(['image','video','audio'].includes(s.type)){
        try{const file=await store('assets',s.assetId,null,true);if(file)await bindFile(s,file);else runtime.set(s.id,{offline:true});}
        catch{runtime.set(s.id,{offline:true});}
      }
      else if(['camera','screen','mic','phone'].includes(s.type))runtime.set(s.id,{offline:true});
      else if(s.type==='browser')runtime.set(s.id,{offline:true});
    }
  }catch{$('save-status').textContent='Session only';}
  $('master-volume').value=project.masterVolume??85;$('master-value').textContent=$('master-volume').value+'%';
  if(audioMaster)audioMaster.gain.value=Number($('master-volume').value)/100;
  program=savedProgram||{id:current().id,name:current().name,items:[]};updateAudio();renderDocks();
  try{
    const data=await getSession();
    session=data;connectFastRelay();$('encoder-status').textContent=data.hasFfmpeg?'FFmpeg ready':'FFmpeg unavailable';
    if(data.streaming){orphaned=true;liveUI();toast('A previous broadcast is active. Select End live to stop it.');}
  }catch(e){$('connection-status').textContent='Studio disconnected';$('encoder-status').textContent='Server unavailable';toast(e.message);}
}
setInterval(async()=>{
  if(!session)return;
  try{
    const data=await getSession();
    if(data.owner!==session.owner){$('connection-status').textContent='Server restarted · reload this page';return;}
    const changed=session.tunnelUrl!==data.tunnelUrl||session.invite!==data.invite;session=data;
    if(changed&&$('phone-url')){showPhoneDialog();toast('Phone link changed. Share the new link.');}
  }catch{}
},15000);
document.addEventListener('pointerdown',()=>{try{ensureAudio();}catch{}});
$('phone-quick').onclick=()=>{$('phone-link').click();};
window.addEventListener('beforeunload',e=>{if(live||recording){e.preventDefault();e.returnValue='';}});
init();
