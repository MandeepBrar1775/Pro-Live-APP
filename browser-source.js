// Browser sources use a separate, temporary Chromium profile and the DevTools protocol.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const entries = new Map();
const candidates = [
  process.env.BROWSER_PATH,
  path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  '/usr/bin/chromium', '/usr/bin/google-chrome'
];
const executable = candidates.find(p => p && fs.existsSync(p));
const available = !!executable && typeof WebSocket !== 'undefined';
function cleanupDir(dir) {
  const absolute = path.resolve(dir), parent = path.resolve(os.tmpdir());
  if (path.dirname(absolute) === parent && path.basename(absolute).startsWith('relay-browser-')) {
    fs.rm(absolute, {recursive:true, force:true, maxRetries:5, retryDelay:250}, () => {});
  }
}
function stop(id) {
  const e = entries.get(id); if (!e) return;
  entries.delete(id); try { e.ws?.send(JSON.stringify({id:999999,method:'Browser.close'})); } catch {}
  const timer = setTimeout(() => { if (e.child.exitCode === null) e.child.kill(); }, 1500); timer.unref();
  e.child.once('close', () => cleanupDir(e.dir));
}
async function start(id, address) {
  if (!available) throw new Error('A Chromium browser and Node.js 22 or newer are required.');
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(id || '')) throw new Error('Invalid source ID.');
  let url; try { url = new URL(address); } catch { throw new Error('Enter a valid website URL.'); }
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an HTTP or HTTPS URL.');
  if (entries.has(id)) { if (entries.get(id).url === url.href) return; stop(id); }
  if (entries.size >= 3) throw new Error('Up to three browser sources can run at once.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-browser-'));
  const child = spawn(executable, ['--headless=new','--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+dir,'about:blank'], {windowsHide:true,stdio:['ignore','ignore','pipe']});
  const entry = {child,dir,url:url.href,frame:null,ws:null}; entries.set(id,entry);
  child.on('close', () => { if(entries.get(id)===entry)entries.delete(id); cleanupDir(dir); });
  try {
    const endpoint = await new Promise((resolve,reject) => {
      let out=''; const timer=setTimeout(()=>reject(new Error('Browser startup timed out.')),15000);
      child.stderr.on('data', b=>{out=(out+b).slice(-12000);const m=out.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)/);if(m){clearTimeout(timer);resolve(m[1]);}});
      child.on('error',e=>{clearTimeout(timer);reject(e);}); child.on('close',()=>{clearTimeout(timer);reject(new Error('Browser exited during startup.'));});
    });
    const ws = new WebSocket(endpoint); entry.ws=ws;
    await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',()=>reject(new Error('DevTools connection failed.')),{once:true});});
    let counter=0; const pending=new Map();
    function command(method,params={},sessionId) {
      return new Promise((resolve,reject)=>{
        const n=++counter, timer=setTimeout(()=>{pending.delete(n);reject(new Error('Browser command timed out: '+method));},12000);
        pending.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params,...(sessionId?{sessionId}:{})}));
      });
    }
    ws.addEventListener('message', event=>{
      let msg;try{msg=JSON.parse(event.data);}catch{return;}
      if(msg.id&&pending.has(msg.id)){const p=pending.get(msg.id);pending.delete(msg.id);clearTimeout(p.timer);msg.error?p.reject(new Error(msg.error.message)):p.resolve(msg.result);return;}
      if(msg.method==='Page.screencastFrame'){
        entry.frame=Buffer.from(msg.params.data,'base64');
        command('Page.screencastFrameAck',{sessionId:msg.params.sessionId},msg.sessionId).catch(()=>{});
      }
    });
    const target=await command('Target.createTarget',{url:'about:blank'});
    const attached=await command('Target.attachToTarget',{targetId:target.targetId,flatten:true});
    const sid=attached.sessionId;
    await command('Page.enable',{},sid);
    await command('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false},sid);
    await command('Page.startScreencast',{format:'jpeg',quality:75,maxWidth:1280,maxHeight:720,everyNthFrame:2},sid);
    const nav=await command('Page.navigate',{url:url.href},sid);
    if(nav.errorText)throw new Error('Website could not be loaded: '+nav.errorText);
  } catch(e) { stop(id); throw e; }
}
function frame(id) { return entries.get(id)?.frame || null; }
function has(id) { return entries.has(id); }
function close() { for(const id of [...entries.keys()])stop(id); }
module.exports={available,start,stop,frame,has,close};
