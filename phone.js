const el = id => document.getElementById(id);
const inviteKey = new URLSearchParams(location.hash.slice(1)).get('key');
let cameraId;
try { cameraId=sessionStorage.getItem('pro-live-camera-id'); } catch {}
if(!cameraId){cameraId='phone-'+(crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+Math.random().toString(36).slice(2));try{sessionStorage.setItem('pro-live-camera-id',cameraId);}catch{}}
const profiles={
  fast:{long:720,fps:12,quality:.58,label:'Fast'},
  standard:{long:960,fps:15,quality:.65,label:'Standard'},
  hd:{long:1280,fps:20,quality:.70,label:'HD'}
};
let stream=null,socket=null,studioOnline=false,authenticated=false,stopping=false,retry=0,retryTimer,frameTimer,pingTimer;
let audioCtx=null,audioInput=null,audioNode=null,silent=null,voiceMeter=null,voiceTimer=null,frames=0,bytes=0,lastStats=0,lastRtt=0,adaptive=false,slowSince=0,goodSince=0;
const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{alpha:false});
function setPhoneStatus(text,state='waiting'){el('phone-status').dataset.state=state;el('phone-status').querySelector('span').textContent=text;}
function error(text){el('phone-error').textContent=text||'';}
function profile(){return profiles[el('phone-quality').value]||profiles.fast;}
function send(data){if(socket?.readyState===WebSocket.OPEN&&authenticated&&studioOnline&&socket.bufferedAmount<400000){socket.send(data);if(data.byteLength)bytes+=data.byteLength;return true;}return false;}
function cameraConstraints(facing){
  const p=profile();return {facingMode:{ideal:facing},width:{ideal:p.long},height:{ideal:Math.round(p.long*9/16)},frameRate:{ideal:p.fps,max:Math.max(p.fps,15)}};
}
function setButtons(connected){
  el('phone-start').hidden=connected;el('phone-stop').hidden=!connected;el('phone-switch').hidden=!connected;
  for(const id of ['phone-facing','phone-name','phone-mic'])el(id).disabled=connected;
}
function openSocket(){
  if(stopping||!stream)return;
  const ws=new WebSocket(location.origin.replace(/^http/,'ws')+'/api/camera/relay');socket=ws;authenticated=false;studioOnline=false;
  setPhoneStatus('Connecting securely…');
  ws.onopen=()=>ws.send(JSON.stringify({role:'phone',key:inviteKey,id:cameraId,name:el('phone-name').value.trim()||'Phone camera'}));
  ws.onmessage=e=>{
    let m;try{m=JSON.parse(e.data);}catch{return;}
    if(m.type==='ready'){authenticated=true;studioOnline=m.studioOnline;retry=0;setPhoneStatus(studioOnline?'Connected to studio':'Waiting for studio',studioOnline?'connected':'waiting');}
    if(m.type==='studio-ready'){studioOnline=true;setPhoneStatus('Connected to studio','connected');}
    if(m.type==='studio-offline'){studioOnline=false;setPhoneStatus('Waiting for studio');}
    if(m.type==='pong')lastRtt=Math.max(0,Date.now()-Number(m.at));
  };
  ws.onerror=()=>{};
  ws.onclose=e=>{
    if(socket!==ws)return;authenticated=false;studioOnline=false;
    if(stopping)return;
    if(e.code===1008){setPhoneStatus('Invitation rejected','error');error('This invite expired or the camera limit was reached. Ask the host for a new link.');return;}
    setPhoneStatus('Reconnecting…');retryTimer=setTimeout(openSocket,Math.min(5000,300*2**retry++));
  };
}
function captureFrame(){
  if(stopping||!stream)return;
  const video=el('phone-video'),p=profile(),now=performance.now();
  if(authenticated&&studioOnline&&video.readyState>=2&&video.videoWidth){
    const backlog=socket?.bufferedAmount||0;
    if(backlog>250000){if(!slowSince)slowSince=now;if(now-slowSince>1800)adaptive=true;goodSince=0;}
    else {slowSince=0;if(!goodSince)goodSince=now;if(now-goodSince>10000)adaptive=false;}
    if(backlog<180000){
      const max=adaptive?Math.min(p.long,640):p.long,ratio=Math.min(1,max/Math.max(video.videoWidth,video.videoHeight));
      const w=Math.max(2,Math.round(video.videoWidth*ratio)),h=Math.max(2,Math.round(video.videoHeight*ratio));
      if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
      try{
        ctx.drawImage(video,0,0,w,h);
        canvas.toBlob(async blob=>{
          if(!blob||stopping)return;
          const jpeg=new Uint8Array(await blob.arrayBuffer()),packet=new Uint8Array(jpeg.length+1);packet[0]=1;packet.set(jpeg,1);
          if(send(packet.buffer))frames++;
        },'image/jpeg',adaptive ? .48 : p.quality);
      }catch{}
    }
  }
  frameTimer=setTimeout(captureFrame,1000/(adaptive?Math.min(p.fps,10):p.fps));
}
function sendAudio(samples,rate){
  if(!authenticated||!studioOnline||stopping)return;
  const packet=new ArrayBuffer(5+samples.length*2),v=new DataView(packet);v.setUint8(0,2);v.setUint32(1,rate);
  for(let i=0;i<samples.length;i++){const x=Math.max(-1,Math.min(1,samples[i]));v.setInt16(5+i*2,x<0?x*32768:x*32767,true);}
  send(packet);
}
async function startAudio(){
  if(!stream.getAudioTracks().length)return;
  try{
    audioCtx=new AudioContext();audioCtx.resume().catch(()=>{});audioInput=audioCtx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
    silent=audioCtx.createGain();silent.gain.value=0;silent.connect(audioCtx.destination);
    voiceMeter=audioCtx.createAnalyser();voiceMeter.fftSize=256;audioInput.connect(voiceMeter);
    const levels=new Uint8Array(256);
    voiceTimer=setInterval(()=>{
      if(!audioCtx)return;voiceMeter.getByteTimeDomainData(levels);
      const rms=Math.sqrt(levels.reduce((sum,v)=>sum+((v-128)/128)**2,0)/levels.length);
      el('phone-voice-level').style.width=Math.max(0,Math.min(100,(20*Math.log10(rms||.00001)+60)/60*100))+'%';
      const running=audioCtx.state==='running';el('phone-enable-audio').hidden=running;
      el('phone-voice-status').textContent=running?'Speak to check the level.':'Tap Enable voice to start the microphone relay.';
    },250);
    try{
      await audioCtx.audioWorklet.addModule('/pcm-worklet.js');
      audioNode=new AudioWorkletNode(audioCtx,'pro-live-pcm');audioNode.port.onmessage=e=>sendAudio(e.data,audioCtx.sampleRate);
    }catch{
      audioNode=audioCtx.createScriptProcessor(2048,1,1);audioNode.onaudioprocess=e=>sendAudio(e.inputBuffer.getChannelData(0),audioCtx.sampleRate);
    }
    audioInput.connect(audioNode);audioNode.connect(silent);
  }catch{error('Microphone relay could not start. Video will continue.');}
}
el('phone-enable-audio').onclick=()=>audioCtx?.resume().catch(()=>error('Allow audio in browser settings.'));
function stats(){
  if(stopping||!stream)return;
  const now=performance.now();
  if(authenticated&&socket?.readyState===WebSocket.OPEN){
    socket.send(JSON.stringify({type:'ping',at:Date.now()}));
    socket.send(JSON.stringify({type:'stats',rtt:lastRtt,quality:adaptive?'Auto low':profile().label}));
  }
  const seconds=lastStats?(now-lastStats)/1000:1;
  el('phone-stats').textContent=studioOnline
    ? Math.round(frames/seconds)+' fps · '+Math.round(bytes*8/seconds/1000)+' kbps · '+(lastRtt||'—')+' ms round trip'+(adaptive?' · Reduced quality for connection':'')
    : 'Waiting for the studio relay. Keep Pro Live open on the host computer.';
  frames=0;bytes=0;lastStats=now;pingTimer=setTimeout(stats,3000);
}
el('phone-start').onclick=async()=>{
  if(!inviteKey)return error('Missing invite. Scan the QR code from Pro Live.');
  if(!window.isSecureContext||!navigator.mediaDevices)return error('Camera access requires the HTTPS invite link. Ask the host for a new link.');
  el('phone-start').disabled=true;error('');setPhoneStatus('Requesting camera permission…');
  try{
    const facing=el('phone-facing').value,wantMic=el('phone-mic').checked;
    try{stream=await navigator.mediaDevices.getUserMedia({video:cameraConstraints(facing),audio:wantMic?{echoCancellation:true,noiseSuppression:true,autoGainControl:true,channelCount:{ideal:1}}:false});}
    catch(e){
      if(!wantMic)throw e;
      stream=await navigator.mediaDevices.getUserMedia({video:cameraConstraints(facing),audio:false});
      el('phone-mic').checked=false;error('Microphone unavailable. Video is connected without audio.');
    }
    stopping=false;retry=0;el('phone-video').srcObject=stream;el('phone-placeholder').hidden=true;
    await el('phone-video').play().catch(()=>{});setButtons(true);
    openSocket();captureFrame();stats();startAudio();
  }catch(e){setPhoneStatus('Camera unavailable','error');error(e.name==='NotAllowedError'?'Camera permission was denied. Allow it in your browser settings.':e.message);}
  finally{el('phone-start').disabled=false;}
};
el('phone-switch').onclick=async()=>{
  if(!stream)return;const nextFacing=el('phone-facing').value==='environment'?'user':'environment';
  const old=stream.getVideoTracks()[0];old?.stop();
  try{
    const next=await navigator.mediaDevices.getUserMedia({video:cameraConstraints(nextFacing),audio:false}),track=next.getVideoTracks()[0];
    if(old)stream.removeTrack(old);stream.addTrack(track);el('phone-facing').value=nextFacing;el('phone-video').srcObject=stream;await el('phone-video').play();error('');
  }catch{error('Could not switch cameras. Disconnect and reconnect to restore video.');}
};
el('phone-stop').onclick=()=>{
  stopping=true;clearTimeout(frameTimer);clearTimeout(pingTimer);clearTimeout(retryTimer);
  socket?.close(1000,'Disconnected');socket=null;authenticated=false;studioOnline=false;
  stream?.getTracks().forEach(t=>t.stop());stream=null;audioNode?.disconnect();audioInput?.disconnect();silent?.disconnect();audioCtx?.close().catch(()=>{});
  clearInterval(voiceTimer);voiceMeter?.disconnect();voiceMeter=null;el('phone-voice-level').style.width='0%';el('phone-enable-audio').hidden=true;
  audioCtx=null;audioNode=null;audioInput=null;silent=null;el('phone-video').srcObject=null;el('phone-placeholder').hidden=false;setButtons(false);
  setPhoneStatus('Disconnected');el('phone-stats').textContent='Ready to reconnect.';error('');
};
el('phone-quality').onchange=async()=>{
  const track=stream?.getVideoTracks()[0];if(!track)return;
  try{await track.applyConstraints(cameraConstraints(el('phone-facing').value));}catch{}
};
window.addEventListener('pagehide',()=>{stopping=true;socket?.close();stream?.getTracks().forEach(t=>t.stop());});
if(!inviteKey)error('Open this page using a Pro Live phone invite.');
