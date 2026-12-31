const { WebSocketServer, WebSocket } = require('ws');

function createCameraRelay(server, getOwner, getInvite) {
  const wss = new WebSocketServer({ noServer:true, maxPayload:600000, perMessageDeflate:false });
  const phones = new Map();
  let studio = null;
  const send = (ws, data, binary=false) => {
    if (ws?.readyState === WebSocket.OPEN && ws.bufferedAmount < 1000000) ws.send(data, {binary}, () => {});
  };
  const event = (ws, type, data={}) => send(ws, JSON.stringify({type,...data}));
  const describe = p => ({id:p.id,name:p.name});
  function forward(p, packet) {
    if (!studio) return;
    const id = Buffer.from(p.id);
    send(studio, Buffer.concat([Buffer.from([id.length]),id,packet]), true);
  }
  function upgrade(req, socket, head) {
    let pathname; try { pathname=new URL(req.url,'http://localhost').pathname; } catch { socket.destroy(); return; }
    if (pathname!=='/api/camera/relay') { socket.destroy(); return; }
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req));
  }
  server.on('upgrade',upgrade);
  wss.on('connection',ws=>{
    ws.alive=true;ws.on('pong',()=>ws.alive=true);ws.on('error',()=>{});
    const authTimer=setTimeout(()=>ws.close(1008,'Authentication required'),8000);
    let role='', id='', phone=null;
    ws.on('message',(raw,binary)=>{
      if(!role) {
        if(binary||raw.length>2048)return ws.close(1008,'Invalid handshake');
        let hello;try{hello=JSON.parse(raw.toString());}catch{return ws.close(1008,'Invalid handshake');}
        if(hello.role==='studio'&&hello.key===getOwner()) {
          clearTimeout(authTimer);role='studio';
          const previous=studio;studio=ws;if(previous&&previous!==ws)previous.close(1000,'Studio replaced');
          event(ws,'ready',{role});
          for(const p of phones.values()){event(ws,'camera-joined',describe(p));if(p.frame)forward(p,p.frame);event(p.ws,'studio-ready');}
        } else if(hello.role==='phone'&&hello.key===getInvite()&&/^phone-[a-zA-Z0-9-]{8,75}$/.test(hello.id||'')) {
          if(!phones.has(hello.id)&&phones.size>=12)return ws.close(1008,'Camera limit reached');
          clearTimeout(authTimer);role='phone';id=hello.id;
          const old=phones.get(id);if(old)old.ws.close(1000,'Camera replaced');
          phone={id,ws,name:String(hello.name||'Phone camera').slice(0,60),frame:null,windowAt:Date.now(),video:0,audio:0};
          phones.set(id,phone);event(ws,'ready',{role,studioOnline:!!studio});
          event(studio,'camera-joined',describe(phone));
        } else return ws.close(1008,'Invalid invitation');
        return;
      }
      if(!binary) {
        if(raw.length>2048)return;
        try{
          const msg=JSON.parse(raw.toString());
          if(msg.type==='ping')event(ws,'pong',{at:msg.at});
          if(role==='phone'&&msg.type==='stats'&&phones.get(id)===phone){
            event(studio,'camera-stats',{id,rtt:Math.max(0,Math.min(60000,Number(msg.rtt)||0)),quality:String(msg.quality||'Fast').slice(0,20)});
          }
        }catch{}
        return;
      }
      if(role!=='phone'||!phone||phones.get(id)!==phone||raw.length<2)return;
      const now=Date.now();if(now-phone.windowAt>1000){phone.windowAt=now;phone.video=0;phone.audio=0;}
      const kind=raw[0];
      if(kind===1&&raw.length>4&&raw[1]===0xff&&raw[2]===0xd8) {
        if(++phone.video>25)return;
        phone.frame=Buffer.from(raw);forward(phone,phone.frame);
      } else if(kind===2&&raw.length>=7&&raw.length<=20000) {
        if(++phone.audio>80)return;forward(phone,raw);
      }
    });
    ws.on('close',()=>{
      clearTimeout(authTimer);
      if(role==='studio'&&studio===ws){studio=null;for(const p of phones.values())event(p.ws,'studio-offline');}
      if(role==='phone'&&phones.get(id)?.ws===ws){phones.delete(id);event(studio,'camera-left',{id});}
    });
  });
  const heartbeat=setInterval(()=>{
    for(const ws of wss.clients){if(!ws.alive){ws.terminate();continue;}ws.alive=false;ws.ping();}
  },15000);heartbeat.unref();
  function disconnectPhones(){for(const p of phones.values())p.ws.close(1008,'Invitation changed');}
  function close(){clearInterval(heartbeat);server.off('upgrade',upgrade);for(const ws of wss.clients)ws.terminate();wss.close();}
  return {disconnectPhones,close};
}
module.exports={createCameraRelay};
