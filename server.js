const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const browserSources = require('./browser-source');
const { createCameraRelay } = require('./camera-relay');

const port = Number(process.env.PORT || 3000);
const lowPower = process.env.PRO_LIVE_LOW_POWER === '1' || /com\.termux/i.test(process.env.PREFIX || '');
const owner = crypto.randomBytes(24).toString('hex');
let mobileAccess = crypto.randomBytes(24).toString('hex');
let invite = crypto.randomBytes(12).toString('hex');
const bundled = name => path.join(__dirname, 'tools', name + (process.platform === 'win32' ? '.exe' : ''));
const ffmpeg = process.env.FFMPEG_PATH || (fs.existsSync(bundled('ffmpeg')) ? bundled('ffmpeg') : 'ffmpeg');
const cloudflared = process.env.CLOUDFLARED_PATH || (fs.existsSync(bundled('cloudflared')) ? bundled('cloudflared') : 'cloudflared');
let tunnelProcess = null, tunnelUrl = '', tunnelStarting = null;
let iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
if (process.env.ICE_SERVERS) {
  try { const parsed = JSON.parse(process.env.ICE_SERVERS); if (!Array.isArray(parsed)) throw new Error(); iceServers = parsed; }
  catch { console.error('ICE_SERVERS must be a JSON array.'); process.exit(1); }
}
const ffmpegCheck = spawnSync(ffmpeg, ['-version'], { windowsHide: true, stdio: 'ignore' });
const hasFfmpeg = !ffmpegCheck.error && ffmpegCheck.status === 0;
const hasTunnel = !spawnSync(cloudflared, ['--version'], { windowsHide: true, stdio: 'ignore' }).error;
const clients = new Map();
let encoders = [];
let streaming = false;
let streamId = '';
let lastChunkAt = 0;
let lastErrors = [];
const publicDir = path.join(__dirname, 'public');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = (process.env.TLS_CERT && process.env.TLS_KEY)
  ? https.createServer({ cert: fs.readFileSync(process.env.TLS_CERT), key: fs.readFileSync(process.env.TLS_KEY) }, handler)
  : http.createServer(handler);
const cameraRelay = createCameraRelay(server, () => owner, () => invite);

function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
function studioSession() {
  return { owner, mobileAccess, invite, hasFfmpeg, streaming, iceServers, hasTunnel, tunnelUrl, hasBrowserSource:browserSources.available };
}
function localRequest(req) {
  if (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']) return false;
  const host = (req.headers.host || '').toLowerCase();
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) && /^(127\.|::1$|::ffff:127\.)/.test(req.socket.remoteAddress || '');
}
function authorized(req) { return req.headers['x-studio-key'] === owner; }
function body(req, max = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const parts = []; let length = 0;
    req.on('data', chunk => { length += chunk.length; if (length > max) { reject(new Error('Request too large')); req.destroy(); } else parts.push(chunk); });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}
function emit(id, event, data) {
  const client = clients.get(id);
  if (client) { client.queue.push({ event, data }); if (client.queue.length > 256) client.queue.shift(); }
}
function removeClient(id) {
  const client = clients.get(id); if (!client) return;
  clients.delete(id);
  if (!client.studio) emit('studio', 'peer-left', { id });
  else for (const [other] of clients) emit(other, 'studio-gone', {});
}
const expiry = setInterval(() => {
  for (const [id, c] of clients) if (Date.now() - c.seen > 30000) removeClient(id);
  if (streaming && Date.now() - lastChunkAt > 45000) stopStream();
}, 5000);
expiry.unref();
function stopStream() {
  streaming = false; streamId = '';
  for (const p of encoders) { if (p.stdin && !p.stdin.destroyed) p.stdin.end(); const timer = setTimeout(() => { if (p.exitCode === null) p.kill(); }, 5000); timer.unref(); }
  encoders = [];
}
function stopTunnel() {
  if (tunnelProcess) { tunnelProcess.kill(); tunnelProcess = null; }
  tunnelUrl = ''; tunnelStarting = null;
  invite = crypto.randomBytes(12).toString('hex');
  mobileAccess = crypto.randomBytes(24).toString('hex');
  cameraRelay.disconnectPhones();
  for (const [id, c] of clients) if (!c.studio) removeClient(id);
}
function startTunnel() {
  if (tunnelUrl) return Promise.resolve(tunnelUrl);
  if (tunnelStarting) return tunnelStarting;
  if (!hasTunnel) return Promise.reject(new Error('Cloudflared is missing. See the setup guide.'));
  tunnelStarting = new Promise((resolve, reject) => {
    const scheme = process.env.TLS_CERT && process.env.TLS_KEY ? 'https' : 'http';
    const args = ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', scheme + '://127.0.0.1:' + server.address().port];
    const child = spawn(cloudflared, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    tunnelProcess = child;
    let output = '', settled = false, candidateUrl = '';
    const timer = setTimeout(() => { if (!settled) { settled = true; child.kill(); tunnelProcess = null; tunnelStarting = null; reject(new Error('Tunnel timed out. Check internet access and try again.')); } }, 45000);
    const read = chunk => {
      output = (output + chunk.toString()).slice(-16000);
      const match = output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (match) candidateUrl = match[0];
      if (candidateUrl && /Registered tunnel connection/i.test(output) && !settled) { settled = true; clearTimeout(timer); tunnelUrl = candidateUrl; resolve(tunnelUrl); }
    };
    child.stdout.on('data', read); child.stderr.on('data', read);
    const fail = () => {
      clearTimeout(timer);
      if (!settled) { settled = true; reject(new Error('Could not start the tunnel. Check internet access and cloudflared configuration.')); }
      if (tunnelProcess === child) {
        const wasOnline = !!tunnelUrl; tunnelProcess = null; tunnelUrl = ''; tunnelStarting = null;
        if (wasOnline) { invite = crypto.randomBytes(12).toString('hex'); mobileAccess = crypto.randomBytes(24).toString('hex'); cameraRelay.disconnectPhones(); for (const [id,c] of clients) if (!c.studio) removeClient(id); }
      }
    };
    child.on('error', fail); child.on('close', fail);
  });
  return tunnelStarting;
}
function validRtmp(value) {
  try { const u = new URL(value); return ['rtmp:', 'rtmps:'].includes(u.protocol) && !!u.hostname && !u.username && !u.password; } catch { return false; }
}
async function handler(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self)');
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return json(res, 400, { error: 'Bad URL' }); }
  try {
    if (url.pathname === '/api/session' && req.method === 'GET') {
      if (!localRequest(req)) return json(res, 403, { error: 'Open the studio on the host computer.' });
      return json(res, 200, studioSession());
    }
    if (url.pathname === '/api/mobile/session' && req.method === 'POST') {
      if (req.headers['x-mobile-studio-key'] !== mobileAccess || !tunnelUrl) return json(res, 403, { error:'Mobile studio link expired. Get a new private link from the host.' });
      return json(res, 200, studioSession());
    }
    if (url.pathname.startsWith('/api/browser/')) {
      if (!authorized(req)) return json(res, 403, { error:'Unauthorized' });
      if (url.pathname==='/api/browser/start' && req.method==='POST') {
        const data=JSON.parse((await body(req)).toString());await browserSources.start(data.id,data.url);return json(res,200,{ok:true});
      }
      if (url.pathname==='/api/browser/stop' && req.method==='POST') {
        const data=JSON.parse((await body(req)).toString());browserSources.stop(data.id);return json(res,200,{ok:true});
      }
      if (url.pathname==='/api/browser/frame' && req.method==='GET') {
        const id=url.searchParams.get('id');
        if(!browserSources.has(id))return json(res,404,{error:'Browser source stopped.'});
        const frame=browserSources.frame(id);
        if(!frame){res.writeHead(204,{'Cache-Control':'no-store'});return res.end();}
        res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'no-store'});return res.end(frame);
      }
      return json(res,404,{error:'Not found'});
    }
    if (url.pathname.startsWith('/api/tunnel/') && req.method === 'POST') {
      if (!authorized(req)) return json(res, 403, { error: 'Unauthorized' });
      if (url.pathname === '/api/tunnel/start') return json(res, 200, { url: await startTunnel(), invite });
      if (url.pathname === '/api/tunnel/stop') { stopTunnel(); return json(res, 200, { invite }); }
      return json(res, 404, { error: 'Not found' });
    }
    if (url.pathname === '/api/ice' && req.method === 'POST') {
      const data = JSON.parse((await body(req)).toString());
      if (data.key !== invite) return json(res, 403, { error: 'Invalid invitation' });
      return json(res, 200, { iceServers });
    }
    if (url.pathname === '/api/poll' && req.method === 'GET') {
      const id = url.searchParams.get('id'); const key = url.searchParams.get('key');
      const instance = url.searchParams.get('instance');
      const studio = id === 'studio' && key === owner;
      const phone = /^phone-[a-zA-Z0-9-]{8,80}$/.test(id || '') && key === invite;
      if (!studio && !phone) return json(res, 403, { error: 'Invalid invitation' });
      if (!instance || instance.length > 100) return json(res, 400, { error: 'Invalid client instance' });
      if (clients.has(id) && clients.get(id).instance !== instance) removeClient(id);
      if (!clients.has(id)) {
        if (clients.size >= 20) return json(res, 429, { error: 'Too many connected devices' });
        clients.set(id, { studio, instance, seen: Date.now(), queue: [] });
        if (studio) {
          for (const [other, c] of clients) if (!c.studio) { emit('studio', 'peer-joined', { id: other }); emit(other, 'studio-ready', {}); }
        } else if (clients.has('studio')) { emit('studio', 'peer-joined', { id }); emit(id, 'studio-ready', {}); }
      }
      const client = clients.get(id); client.seen = Date.now();
      return json(res, 200, { events: client.queue.splice(0) });
    }
    if (url.pathname === '/api/leave' && req.method === 'POST') {
      const { id, key, instance } = JSON.parse((await body(req)).toString());
      if ((id === 'studio' && key === owner || /^phone-[a-zA-Z0-9-]{8,80}$/.test(id || '') && key === invite) && clients.get(id)?.instance === instance) removeClient(id);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/signal' && req.method === 'POST') {
      const msg = JSON.parse((await body(req)).toString());
      const from = msg.from, to = msg.to;
      const valid = (from === 'studio' && msg.key === owner && /^phone-[a-zA-Z0-9-]{8,80}$/.test(to || '')) ||
        (to === 'studio' && msg.key === invite && /^phone-[a-zA-Z0-9-]{8,80}$/.test(from || '') && clients.has(from));
      if (!valid) return json(res, 403, { error: 'Invalid signal' });
      if (!clients.has(to)) return json(res, 409, { error: 'Peer is offline' });
      emit(to, 'signal', { from, data: msg.data });
      return json(res, 200, { ok: true });
    }
    if (url.pathname.startsWith('/api/stream/')) {
      if (!authorized(req)) return json(res, 403, { error: 'Unauthorized' });
      if (url.pathname === '/api/stream/start' && req.method === 'POST') {
        if (!hasFfmpeg) return json(res, 400, { error: 'FFmpeg was not found. Install it and restart the studio.' });
        if (streaming) return json(res, 409, { error: 'A broadcast is already running.' });
        const data = JSON.parse((await body(req)).toString());
        const targets = Array.isArray(data.targets) ? data.targets : [];
        if (!targets.length || targets.length > 6 || targets.some(t => !validRtmp(t.url))) return json(res, 400, { error: 'Provide 1–6 valid RTMP or RTMPS destinations.' });
        if (data.format && !['webm','mp4'].includes(data.format)) return json(res, 400, { error:'Unsupported input format.' });
        lastErrors = []; streamId = crypto.randomBytes(12).toString('hex'); streaming = true; lastChunkAt = Date.now();
        const current = streamId;
        encoders = targets.map((t, i) => {
          const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', data.format==='mp4'?'mov':'webm', '-i', 'pipe:0', '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', lowPower?'ultrafast':'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-r', lowPower?'24':'30', '-g', lowPower?'48':'60', '-b:v', lowPower?'1800k':'3500k', '-maxrate', lowPower?'1800k':'3500k', '-bufsize', lowPower?'3600k':'7000k', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-f', 'flv', t.url], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
          p.stdin.on('error', () => {});
          p.stderr.on('data', chunk => { if (lastErrors.length < 10) lastErrors.push(`Destination ${i + 1} encoder reported an error. Check the stream URL, key and connection.`); });
          p.on('error', () => lastErrors.push('Could not launch FFmpeg.'));
          p.on('close', code => { if (streamId === current && code !== 0) { lastErrors.push(`Destination ${i + 1} stopped. Check its stream key and connection.`); } });
          return p;
        });
        return json(res, 200, { id: current });
      }
      if (url.pathname === '/api/stream/chunk' && req.method === 'POST') {
        if (!streaming || req.headers['x-stream-id'] !== streamId) return json(res, 409, { error: 'Broadcast is not active.' });
        const chunk = await body(req, 12 * 1024 * 1024);
        lastChunkAt = Date.now();
        const active = encoders.filter(p => p.exitCode === null && !p.stdin.destroyed);
        if (!active.length) { stopStream(); return json(res, 502, { error: lastErrors[0] || 'Encoders stopped.' }); }
        await Promise.all(active.map(p => new Promise(resolve => p.stdin.write(chunk, () => resolve()))));
        return json(res, 200, { ok: true, warnings: lastErrors.slice(-2) });
      }
      if (url.pathname === '/api/stream/stop' && req.method === 'POST') { stopStream(); return json(res, 200, { ok: true }); }
      return json(res, 404, { error: 'Not found' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed' });
    const requested = ['/', '/index.html'].includes(url.pathname) ? 'studio.html' : url.pathname === '/phone' ? 'phone.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.resolve(publicDir, requested);
    if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return json(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch (err) { if (!res.headersSent && !res.destroyed) json(res, 400, { error: err.message || 'Request failed' }); }
}
server.listen(port, '0.0.0.0', () => {
  console.log(`Pro Live is running at ${process.env.TLS_CERT && process.env.TLS_KEY ? 'https' : 'http'}://localhost:${server.address().port}`);
  console.log(`FFmpeg: ${hasFfmpeg ? 'available' : 'not found (preview and recording still work)'}`);
  if (process.env.RELAY_OPEN === '1' && process.platform === 'win32') {
    const address = (process.env.TLS_CERT && process.env.TLS_KEY ? 'https' : 'http') + '://localhost:' + server.address().port;
    spawn('cmd.exe', ['/c', 'start', '', address], { windowsHide: true, stdio: 'ignore', detached: true }).unref();
  }
});
function shutdown() { stopStream(); stopTunnel(); cameraRelay.close(); browserSources.close(); clearInterval(expiry); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1500).unref(); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
