const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36);
const state = { session: null, scenes: [{ id: 'main', name: 'Main scene', sources: [], layout: 'auto' }], active: 'main', destinations: [
  { id: 'youtube', name: 'YouTube', type: 'youtube', url: 'rtmp://a.rtmp.youtube.com/live2', key: '' },
  { id: 'twitch', name: 'Twitch', type: 'twitch', url: 'rtmp://live.twitch.tv/app', key: '' }
], peers: new Map(), ice: new Map(), audio: null, audioOut: null, recording: null, live: null, inviteBase: location.origin };
const scene = () => state.scenes.find(s => s.id === state.active);
const allSources = () => state.scenes.flatMap(s => s.sources);
let toastTimer;
function toast(message) { $('toast').textContent = message; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 4500); }
function modal(title, html) { $('modal-title').textContent = title; $('modal-body').innerHTML = html; if (!$('modal').open) $('modal').showModal(); }
function closeModal() { $('modal').close(); }
$('modal-close').onclick = closeModal;
$('modal').addEventListener('click', e => { if (e.target === $('modal')) closeModal(); });
function button(text, id, primary = false) { return `<button class="btn ${primary ? 'primary' : 'secondary'}" id="${id}">${text}</button>`; }
async function api(path, data, opts = {}) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Studio-Key': state.session.owner, ...opts.headers }, body: data === undefined ? undefined : JSON.stringify(data) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Request failed'); return result;
}

// Draw a decorative wireframe for the empty program canvas.
function stageArt() {
  const point = (t, v) => {
    const r = 1.05 + .29 * Math.cos(3 * t + .5), tube = .32;
    const x = (r + tube * Math.cos(v)) * Math.cos(t);
    const y = (r + tube * Math.cos(v)) * Math.sin(t);
    const z = .39 * Math.sin(3 * t + .5) + tube * Math.sin(v);
    const a = .53, b = -.35;
    const xx = x * Math.cos(b) + z * Math.sin(b), zz = -x * Math.sin(b) + z * Math.cos(b);
    const yy = y * Math.cos(a) - zz * Math.sin(a), zzz = y * Math.sin(a) + zz * Math.cos(a);
    const scale = 1 / (1 + zzz * .11);
    return [150 + (xx * .91 - yy * .35) * 91 * scale, 130 + (xx * .35 + yy * .91) * 85 * scale];
  };
  const path = (points, close) => points.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ') + (close ? 'Z' : '');
  let lines = '';
  for (let i = 0; i < 36; i++) { const v = i * Math.PI * 2 / 36; const pts = Array.from({length:181}, (_, j) => point(j * Math.PI * 2 / 180, v)); lines += `<path d="${path(pts, true)}" opacity="${(.36 + .30 * Math.sin(i * .37) ** 2).toFixed(2)}"/>`; }
  for (let i = 0; i < 74; i++) { const t = i * Math.PI * 2 / 74; const pts = Array.from({length:37}, (_, j) => point(t, j * Math.PI * 2 / 36)); lines += `<path d="${path(pts, true)}" opacity="${(.25 + .22 * Math.cos(i * .21) ** 2).toFixed(2)}"/>`; }
  $('stage-art').innerHTML = `<svg viewBox="0 0 300 260" preserveAspectRatio="xMidYMid meet"><defs><linearGradient id="wire" x1="0" x2="1" y1="0" y2="1"><stop stop-color="#d9aaff"/><stop offset=".45" stop-color="#a66bff"/><stop offset="1" stop-color="#6548cc"/></linearGradient></defs><g fill="none" stroke="url(#wire)" stroke-width=".68">${lines}</g></svg>`;
}

function renderScenes() {
  $('scene-list').innerHTML = state.scenes.map((s, i) => `<button class="scene-item ${s.id === state.active ? 'selected' : ''}" data-scene="${s.id}" title="${esc(s.name)}"><span class="scene-thumb">${icon('layers')}</span><span><strong>${esc(s.name)}</strong><small>Scene ${i + 1}</small></span></button>`).join('');
  document.querySelectorAll('[data-scene]').forEach(b => b.onclick = () => switchScene(b.dataset.scene));
}
function switchScene(id) { state.active = id; render(); }
$('add-scene').onclick = () => {
  modal('Add scene', `<p class="modal-copy">Create another arrangement of sources for your broadcast.</p><form id="scene-form"><label class="field">Scene name<input id="scene-name" maxlength="40" required value="Scene ${state.scenes.length + 1}"></label><div class="modal-actions"><button class="btn primary" type="submit">Create scene</button></div></form>`);
  $('scene-form').onsubmit = e => { e.preventDefault(); const name = $('scene-name').value.trim(); if (!name) return; const s = { id: uid(), name, sources: [], layout: 'auto' }; state.scenes.push(s); closeModal(); switchScene(s.id); };
};
function renderSources() {
  const sources = scene().sources;
  $('source-count').textContent = sources.length;
  if (!sources.length) {
    $('source-list').innerHTML = [ ['camera','Camera','Webcam or USB'], ['monitor','Screen share','Window or display'], ['phone','Phone camera','Connect a device'] ].map(([ic, name, desc]) => `<button class="source-option" data-add="${ic}"><span class="option-icon">${icon(ic)}</span><span class="option-plus">${icon('plus')}</span><strong>${name}</strong><small>${desc}</small></button>`).join('');
    document.querySelectorAll('[data-add]').forEach(b => b.onclick = () => addType(b.dataset.add)); return;
  }
  $('source-list').innerHTML = sources.map((s, i) => `<div class="source-row"><span class="option-icon">${icon(s.type)}</span><div class="row-name"><strong>${esc(s.name)}</strong><small>${s.visible ? 'Active in scene' : 'Hidden'}</small></div><div class="row-actions">${i > 0 ? `<button class="icon-btn" data-up="${s.id}" title="Move source earlier" aria-label="Move source earlier">↑</button>` : ''}${i < sources.length - 1 ? `<button class="icon-btn" data-down="${s.id}" title="Move source later" aria-label="Move source later">↓</button>` : ''}<button class="icon-btn ${s.visible ? '' : 'off'}" data-eye="${s.id}" title="Toggle visibility" aria-label="Toggle visibility">${icon('eye')}</button><button class="icon-btn" data-remove="${s.id}" title="Remove source" aria-label="Remove source">${icon('trash')}</button></div></div>`).join('');
  function moveSource(id, delta) { const i = sources.findIndex(s => s.id === id), j = i + delta; if (i >= 0 && j >= 0 && j < sources.length) { [sources[i], sources[j]] = [sources[j], sources[i]]; render(); } }
  document.querySelectorAll('[data-up]').forEach(b => b.onclick = () => moveSource(b.dataset.up, -1));
  document.querySelectorAll('[data-down]').forEach(b => b.onclick = () => moveSource(b.dataset.down, 1));
  document.querySelectorAll('[data-eye]').forEach(b => b.onclick = () => { const s = sources.find(x => x.id === b.dataset.eye); s.visible = !s.visible; render(); });
  document.querySelectorAll('[data-remove]').forEach(b => b.onclick = () => removeSource(sources.find(x => x.id === b.dataset.remove)));
}
function sourcePicker() {
  modal('Add a source', `<p class="modal-copy">Choose what you want to bring into this scene.</p>${[
    ['camera','Camera','Use a webcam or connected camera'],['monitor','Screen share','Share a window, tab or display'],['phone','Phone camera','Pair another device with an invite'],['mic','Microphone','Add an audio-only input']
  ].map(([ic,n,d]) => `<button class="modal-option" data-type="${ic}"><span class="option-icon">${icon(ic)}</span><span><strong>${n}</strong><small>${d}</small></span>${icon('chevron')}</button>`).join('')}`);
  document.querySelectorAll('[data-type]').forEach(b => b.onclick = () => addType(b.dataset.type));
}
$('add-source').onclick = $('stage-add').onclick = sourcePicker;
async function addType(type) {
  if (type === 'phone') return pairDialog();
  closeModal();
  const target = scene();
  try {
    if (!navigator.mediaDevices) throw new Error('Camera access requires localhost or HTTPS.');
    let stream;
    if (type === 'monitor') stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true });
    else if (type === 'mic') stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    else stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: true });
    addStream(stream, type, type === 'camera' ? 'Camera' : type === 'monitor' ? 'Screen share' : 'Microphone', target);
    toast('Source added to ' + target.name);
  } catch (e) { toast(e.name === 'NotAllowedError' ? 'Access was denied. Check browser permissions and try again.' : e.message || 'Could not open the device.'); }
}
function ensureAudio() {
  if (!state.audio) { state.audio = new AudioContext(); state.audioOut = state.audio.createMediaStreamDestination(); }
  if (state.audio.state === 'suspended') state.audio.resume().catch(() => {});
}
function attachAudio(s) {
  if (s.gain || !s.stream.getAudioTracks().length) return;
  try { ensureAudio(); s.input = state.audio.createMediaStreamSource(new MediaStream(s.stream.getAudioTracks())); s.gain = state.audio.createGain(); s.analyser = state.audio.createAnalyser(); s.analyser.fftSize = 256; s.samples = new Uint8Array(s.analyser.fftSize); s.input.connect(s.gain); s.gain.connect(s.analyser); s.analyser.connect(state.audioOut); } catch (e) { toast('Audio mixer: ' + e.message); }
}
function addStream(stream, type, name, target = scene(), peerId = null) {
  const s = { id: uid(), type, name, stream, visible: true, gainValue: 1, muted: false, peerId };
  if (stream.getVideoTracks().length) { s.video = document.createElement('video'); s.video.srcObject = stream; s.video.muted = true; s.video.autoplay = true; s.video.playsInline = true; s.video.play().catch(() => {}); }
  attachAudio(s);
  target.sources.push(s);
  stream.getTracks().forEach(t => t.addEventListener('ended', () => { if (t.kind === 'video' || !stream.getVideoTracks().length) removeSource(s); }));
  render(); return s;
}
function removeSource(s) {
  if (!s) return;
  for (const sc of state.scenes) sc.sources = sc.sources.filter(x => x.id !== s.id);
  if (s.peerId) { state.peers.get(s.peerId)?.close(); state.peers.delete(s.peerId); }
  s.stream.getTracks().forEach(t => t.stop()); s.input?.disconnect(); s.gain?.disconnect(); s.analyser?.disconnect(); render();
}
function renderMixer() {
  const sources = scene().sources.filter(s => s.gain);
  const segments = Array.from({length:26}, () => '<i class="meter-segment"></i>').join('');
  $('mixer-content').innerHTML = (sources.length ? sources : [null]).map(s => `<div class="meter-row"><div class="meter-head">${icon(s ? 'mic' : 'volume')}<span>${s ? esc(s.name) : 'Master output'}</span><span class="db">${s ? (s.muted ? 'Muted' : Math.round(s.gainValue * 100) + '%') : 'Idle'}</span></div><div class="meter-track" ${s ? `data-meter="${s.id}"` : ''}>${segments}</div><div class="meter-scale"><span>−60</span><span>−30</span><span>−12</span><span>0 dB</span></div>${s ? `<div class="gain-control"><button class="icon-btn" data-mute="${s.id}" title="${s.muted ? 'Unmute' : 'Mute'}">${icon(s.muted ? 'mic' : 'volume')}</button><input type="range" min="0" max="150" value="${Math.round(s.gainValue * 100)}" data-gain="${s.id}" aria-label="${esc(s.name)} volume"></div>` : ''}</div>`).join('') + (sources.length ? '' : '<p class="mixer-note">Audio meters appear when you add a source with sound.</p>');
  document.querySelectorAll('[data-mute]').forEach(b => b.onclick = () => { const s = allSources().find(x => x.id === b.dataset.mute); s.muted = !s.muted; updateGains(); renderMixer(); });
  document.querySelectorAll('[data-gain]').forEach(b => b.oninput = () => { const s = allSources().find(x => x.id === b.dataset.gain); s.gainValue = +b.value / 100; b.parentElement.parentElement.querySelector('.db').textContent = Math.round(s.gainValue * 100) + '%'; updateGains(); });
}
function updateGains() { const active = new Set(scene().sources.filter(s => s.visible).map(s => s.id)); allSources().forEach(s => { if (s.gain) s.gain.gain.value = active.has(s.id) && !s.muted ? s.gainValue : 0; }); }
function render() {
  renderScenes(); renderSources(); renderMixer(); renderDestinations(); updateGains(); $('layout').value = scene().layout;
  $('stage').classList.toggle('has-source', scene().sources.some(s => s.visible && s.video));
}
$('layout').onchange = () => { scene().layout = $('layout').value; };
$('expand').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else $('stage').requestFullscreen?.().catch(() => toast('Fullscreen is unavailable.')); };

const canvas = $('program'), ctx = canvas.getContext('2d');
function drawFit(video, x, y, w, h) {
  if (!video.videoWidth || !video.videoHeight) return;
  const scale = Math.max(w / video.videoWidth, h / video.videoHeight), sw = w / scale, sh = h / scale;
  ctx.drawImage(video, (video.videoWidth - sw) / 2, (video.videoHeight - sh) / 2, sw, sh, x, y, w, h);
}
let lastFrame = 0;
function draw(time) {
  if (time - lastFrame > 30) {
    lastFrame = time; const videos = scene().sources.filter(s => s.visible && s.video).map(s => s.video);
    ctx.fillStyle = '#090a0e'; ctx.fillRect(0, 0, 1280, 720);
    if (videos.length === 1) drawFit(videos[0], 0, 0, 1280, 720);
    else if (videos.length && scene().layout === 'pip') {
      drawFit(videos[0], 0, 0, 1280, 720);
      videos.slice(1, 5).forEach((v, i) => { const x = 950, y = 450 - i * 165; ctx.fillStyle = '#a78bfa'; ctx.fillRect(x - 3, y - 3, 293, 169); drawFit(v, x, y, 287, 163); });
    } else if (videos.length) {
      const cols = scene().layout === 'split' ? videos.length : videos.length === 2 ? 2 : Math.ceil(Math.sqrt(videos.length)); const rows = Math.ceil(videos.length / cols);
      videos.forEach((v, i) => drawFit(v, (i % cols) * 1280 / cols, Math.floor(i / cols) * 720 / rows, 1280 / cols, 720 / rows));
    }
    for (const s of scene().sources) if (s.analyser) {
      s.analyser.getByteTimeDomainData(s.samples); let sum = 0; for (const v of s.samples) sum += ((v - 128) / 128) ** 2;
      const rms = Math.sqrt(sum / s.samples.length); const level = Math.min(26, Math.max(0, Math.round((20 * Math.log10(rms || .0001) + 60) / 60 * 26)));
      document.querySelectorAll(`[data-meter="${s.id}"] .meter-segment`).forEach((el, i) => el.classList.toggle('lit', i < level && !s.muted && s.visible));
    }
  }
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);

function destIcon(type) {
  if (type === 'youtube') return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="4" fill="currentColor"/><path d="m10 9 6 3-6 3z" fill="#3b242e"/></svg>';
  if (type === 'twitch') return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M4 3h17v12l-5 5h-4l-3 2v-4H4z"/><path d="M12 7v5m5-5v5"/></svg>';
  if (type === 'facebook') return '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M14 22v-9h3l.5-4H14V7c0-1 .3-2 2-2h2V1.5C17.5 1.3 16 1 14.5 1 11 1 9 3 9 7v2H6v4h3v9z"/></svg>';
  return icon('broadcast');
}
function renderDestinations() {
  $('dest-list').innerHTML = state.destinations.map(d => `<div class="dest-row"><span class="dest-icon ${d.type}">${destIcon(d.type)}</span><div class="row-name"><strong>${esc(d.name)}</strong><small>${d.key ? 'Configured' : 'Not connected'}</small></div><button class="setup-btn" data-dest="${d.id}">${d.key ? 'Edit' : 'Set up'}</button></div>`).join('') || '<p class="mixer-note" style="padding:0 15px">Add a destination to broadcast.</p>';
  document.querySelectorAll('[data-dest]').forEach(b => b.onclick = () => destDialog(b.dataset.dest));
}
const presets = { youtube: ['YouTube','rtmp://a.rtmp.youtube.com/live2'], twitch: ['Twitch','rtmp://live.twitch.tv/app'], facebook: ['Facebook','rtmps://live-api-s.facebook.com:443/rtmp'], custom: ['Custom RTMP',''] };
function destDialog(id) {
  const d = state.destinations.find(x => x.id === id) || { type: 'custom', name: '', url: '', key: '' };
  modal(id ? 'Configure destination' : 'Add destination', `<form id="dest-form"><p class="modal-copy">Enter the RTMP server and stream key from your platform’s live dashboard.</p><label class="field">Platform<select id="dest-type">${Object.entries(presets).map(([k,v]) => `<option value="${k}" ${k === d.type ? 'selected' : ''}>${v[0]}</option>`).join('')}</select></label><label class="field">Destination name<input id="dest-name" required maxlength="40" value="${esc(d.name || 'Custom RTMP')}"></label><label class="field">Server URL<input id="dest-url" required placeholder="rtmps://server/app" value="${esc(d.url)}"></label><label class="field">Stream key<input id="dest-key" type="password" autocomplete="off" placeholder="Paste stream key" value="${esc(d.key)}"></label><p class="hint">Keys are kept in this browser session and sent to your local server when you go live.</p><div class="error-text" id="dest-error"></div><div class="modal-actions">${id ? button('Remove','dest-remove') : ''}<button class="btn primary" type="submit">Save destination</button></div></form>`);
  $('dest-type').onchange = () => { const [name, url] = presets[$('dest-type').value]; $('dest-name').value = name; $('dest-url').value = url; };
  if (id) $('dest-remove').onclick = () => { if (state.live) return toast('Stop the broadcast before changing destinations.'); state.destinations = state.destinations.filter(x => x.id !== id); closeModal(); renderDestinations(); };
  $('dest-form').onsubmit = e => {
    e.preventDefault(); if (state.live) { $('dest-error').textContent = 'Stop the broadcast before changing destinations.'; return; }
    const url = $('dest-url').value.trim(), name = $('dest-name').value.trim(), key = $('dest-key').value.trim();
    try { const u = new URL(url); if (!['rtmp:', 'rtmps:'].includes(u.protocol) || !u.hostname || u.username || u.password) throw 0; } catch { $('dest-error').textContent = 'Enter a valid RTMP or RTMPS server URL.'; return; }
    if (!name) return;
    const entry = { id: id || uid(), type: $('dest-type').value, name, url, key };
    if (id) Object.assign(d, entry); else state.destinations.push(entry);
    closeModal(); renderDestinations(); toast('Destination saved for this session.');
  };
}
$('add-dest').onclick = () => destDialog();
$('nav-dest').onclick = () => {
  $('destinations-panel').scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('destinations-panel').animate([{boxShadow:'0 0 0 2px #a78bfa'},{boxShadow:'0 0 0 0 transparent'}], {duration:1200});
};
$('nav-studio').onclick = () => { closeModal(); window.scrollTo({top:0, behavior:'smooth'}); };

function scenesDialog() {
  modal('Scenes', `<p class="modal-copy">Switch between source arrangements. Each scene has its own sources and layout.</p>${state.scenes.map((s,i) => `<div class="source-row" style="margin:8px 0"><span class="option-icon">${icon('layers')}</span><div class="row-name"><strong>${esc(s.name)}</strong><small>${s.id === state.active ? 'Active scene' : 'Scene ' + (i+1)}</small></div><button class="icon-btn" title="Switch scene" data-switch="${s.id}">${icon('play')}</button><button class="icon-btn" title="Rename scene" data-rename="${s.id}">${icon('edit')}</button>${state.scenes.length > 1 ? `<button class="icon-btn" title="Delete scene" data-delete="${s.id}">${icon('trash')}</button>` : ''}</div>`).join('')}<div class="modal-actions">${button('Add scene','scene-new',true)}</div>`);
  document.querySelectorAll('[data-switch]').forEach(b => b.onclick = () => { switchScene(b.dataset.switch); closeModal(); });
  document.querySelectorAll('[data-rename]').forEach(b => b.onclick = () => {
    const s = state.scenes.find(x => x.id === b.dataset.rename);
    modal('Rename scene', `<form id="rename-form"><label class="field">Scene name<input id="rename-value" required maxlength="40" value="${esc(s.name)}"></label><div class="modal-actions"><button class="btn primary">Save name</button></div></form>`);
    $('rename-form').onsubmit = e => { e.preventDefault(); if (!$('rename-value').value.trim()) return; s.name = $('rename-value').value.trim(); render(); scenesDialog(); };
  });
  document.querySelectorAll('[data-delete]').forEach(b => b.onclick = () => {
    const s = state.scenes.find(x => x.id === b.dataset.delete);
    modal('Delete scene?', `<p class="modal-copy">Delete ${esc(s.name)} and stop its sources?</p><div class="modal-actions">${button('Cancel','delete-cancel')}${button('Delete scene','delete-confirm',true)}</div>`);
    $('delete-cancel').onclick = scenesDialog;
    $('delete-confirm').onclick = () => { [...s.sources].forEach(removeSource); state.scenes = state.scenes.filter(x => x.id !== s.id); if (state.active === s.id) state.active = state.scenes[0].id; render(); scenesDialog(); };
  });
  $('scene-new').onclick = () => { closeModal(); $('add-scene').click(); };
}
$('mobile-scenes').onclick = scenesDialog;
$('manage-scenes').onclick = scenesDialog;
// Open scene management from the sidebar heading.
const sceneHeading = document.querySelector('.scenes-section .section-label');
sceneHeading.style.cursor = 'pointer'; sceneHeading.title = 'Manage scenes'; sceneHeading.onclick = scenesDialog;
function pairDialog() {
  modal('Connect a phone camera', `<p class="modal-copy">Open the invite on your phone, allow camera and microphone access, then keep the phone page open.</p><label class="field">Studio HTTPS address<input id="invite-base" type="url" value="${esc(state.inviteBase)}" placeholder="https://your-tunnel.trycloudflare.com"></label><p class="hint">For a phone, use the HTTPS address from a temporary tunnel. See Studio guide for free setup.</p><div class="qr-box" id="qr-box"></div><label class="field">Invite link<input id="invite-link" readonly></label><p class="hint" id="invite-hint"></p><div class="modal-actions">${button('Copy invite','copy-invite',true)}</div>`);
  function update() {
    try {
      const u = new URL($('invite-base').value); if (!['http:', 'https:'].includes(u.protocol)) throw 0;
      state.inviteBase = u.origin; const link = u.origin + '/phone#key=' + state.session.invite;
      $('invite-link').value = link;
      try { $('qr-box').innerHTML = makeQr(link); } catch (e) { $('qr-box').textContent = 'Copy the link'; }
      $('invite-hint').textContent = u.protocol !== 'https:' ? 'This address may not allow phone camera access. Use HTTPS for pairing.' : 'Anyone with this link can join while this server is running.';
    } catch { $('invite-link').value = ''; $('qr-box').textContent = 'Enter a valid URL'; $('invite-hint').textContent = 'Use an HTTP or HTTPS address.'; }
  }
  $('invite-base').oninput = update; update();
  $('copy-invite').onclick = async () => { const link = $('invite-link').value; if (!link) return; try { await navigator.clipboard.writeText(link); toast('Invite copied.'); } catch { $('invite-link').select(); toast('Select and copy the invite link.'); } };
}
$('pair-phone').onclick = pairDialog;

async function signal(to, data) { return api('/api/signal', { from: 'studio', to, key: state.session.owner, data }); }
function peerConnection(id) {
  if (state.peers.has(id)) return state.peers.get(id);
  const pc = new RTCPeerConnection({ iceServers: state.session.iceServers });
  state.peers.set(id, pc); state.ice.set(id, []);
  pc.onicecandidate = e => { if (e.candidate) signal(id, { candidate: e.candidate.toJSON() }).catch(() => {}); };
  pc.ontrack = e => {
    const stream = e.streams[0]; if (!stream) return;
    const existing = allSources().find(s => s.peerId === id);
    if (existing) {
      const hadAudio = !!existing.gain; attachAudio(existing); if (!hadAudio && existing.gain) render();
      if (!existing.video && stream.getVideoTracks().length) {
        existing.video = document.createElement('video'); existing.video.srcObject = stream; existing.video.muted = true; existing.video.autoplay = true; existing.video.playsInline = true; existing.video.play().catch(() => {}); render();
      }
      return;
    }
    addStream(stream, 'phone', 'Phone camera ' + (allSources().filter(s => s.type === 'phone').length + 1), scene(), id);
    toast('Phone camera connected.');
  };
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') { toast('Phone connection failed. Reconnect the phone and check the network.'); const s = allSources().find(s => s.peerId === id); if (s) removeSource(s); else { pc.close(); state.peers.delete(id); } } };
  return pc;
}
function connectEvents() {
  createSignalFeed('studio', state.session.owner, async (event, payload) => {
    if (event === 'peer-left') {
      const s = allSources().find(s => s.peerId === payload.id); if (s) removeSource(s); else { state.peers.get(payload.id)?.close(); state.peers.delete(payload.id); }
      return;
    }
    if (event !== 'signal') return;
    const { from, data } = payload;
    if (data.description?.type === 'offer' && state.peers.get(from)?.remoteDescription) {
      const existing = allSources().find(s => s.peerId === from);
      if (existing) removeSource(existing); else { state.peers.get(from)?.close(); state.peers.delete(from); }
    }
    const pc = peerConnection(from);
    try {
      if (data.description) {
        await pc.setRemoteDescription(data.description);
        for (const c of state.ice.get(from) || []) await pc.addIceCandidate(c); state.ice.set(from, []);
        if (data.description.type === 'offer') { await pc.setLocalDescription(await pc.createAnswer()); await signal(from, { description: pc.localDescription.toJSON() }); }
      } else if (data.candidate) { if (pc.remoteDescription) await pc.addIceCandidate(data.candidate); else state.ice.get(from).push(data.candidate); }
    } catch (err) { toast('Phone connection: ' + err.message); }
  }, connected => { document.querySelector('.local-status').innerHTML = connected ? '<i></i> Local session' : '<i></i> Reconnecting'; });
}

function outputStream() {
  ensureAudio(); const video = canvas.captureStream(30).getVideoTracks();
  return new MediaStream([...video, ...state.audioOut.stream.getAudioTracks()]);
}
function hasPicture() { return scene().sources.some(s => s.visible && s.video); }
function webmType() { return ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t)); }
function recordUI() {
  $('record').classList.toggle('danger', !!state.recording);
  $('record').innerHTML = icon('record') + `<span>${state.recording ? 'Stop recording' : 'Record'}</span>`;
}
$('record').onclick = async () => {
  if (state.recording) { state.recording.stop(); return; }
  if (!hasPicture()) return toast('Add a visible camera or screen before recording.');
  try {
    if (!window.MediaRecorder || !canvas.captureStream) throw new Error('Recording is not supported in this browser.');
    ensureAudio(); await state.audio.resume();
    const stream = outputStream(), type = webmType();
    const recorder = new MediaRecorder(stream, type ? {mimeType:type, videoBitsPerSecond:3500000} : {}); const chunks = [];
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      const blob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' }); const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = 'relay-recording-' + new Date().toISOString().replace(/[:.]/g,'-') + (blob.type.includes('mp4') ? '.mp4' : '.webm'); a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000); stream.getVideoTracks().forEach(t => t.stop()); state.recording = null; recordUI(); toast('Recording saved to your downloads.');
    };
    recorder.onerror = () => { toast('Recording failed.'); if (recorder.state !== 'inactive') recorder.stop(); };
    recorder.start(1000); state.recording = recorder; recordUI(); toast('Recording started.');
  } catch (e) { toast(e.message); }
};
function liveUI() {
  const active = !!state.live || !!state.orphaned;
  $('go-live').classList.toggle('danger', active);
  $('go-live').innerHTML = icon('broadcast') + `<span>${active ? 'End live' : 'Go live'}</span>`;
  $('stage-live').hidden = !active;
}
function liveDialog() {
  if (!state.session?.hasFfmpeg) {
    modal('FFmpeg is required', `<p class="modal-copy">Install FFmpeg on this computer and restart Relay Studio to send video to RTMP platforms. You can still preview and record locally.</p><p class="hint">On Windows, install with <code>winget install Gyan.FFmpeg</code> or set the FFMPEG_PATH environment variable to the FFmpeg executable.</p><div class="modal-actions">${button('Studio guide','open-guide',true)}</div>`);
    $('open-guide').onclick = guideDialog; return;
  }
  const configured = state.destinations.filter(d => d.key);
  modal('Start a live broadcast', `<p class="modal-copy">Choose the destinations that should receive your program output.</p>${configured.length ? configured.map(d => `<label class="source-row" style="margin:8px 0"><input type="checkbox" name="live-dest" value="${d.id}" checked><span class="dest-icon ${d.type}">${destIcon(d.type)}</span><span class="row-name"><strong>${esc(d.name)}</strong><small>Configured</small></span></label>`).join('') : '<p class="hint">No destinations are configured yet.</p>'}<p class="error-text" id="live-error"></p><div class="modal-actions">${button('Destinations','live-config')}${button('Start broadcast','live-start',true)}</div>`);
  $('live-config').onclick = () => { closeModal(); $('destinations-panel').scrollIntoView({behavior:'smooth',block:'center'}); };
  $('live-start').onclick = async () => {
    const ids = [...document.querySelectorAll('[name="live-dest"]:checked')].map(x => x.value);
    if (!ids.length) { $('live-error').textContent = 'Select at least one configured destination.'; return; }
    if (!hasPicture()) { $('live-error').textContent = 'Add a visible camera or screen first.'; return; }
    $('live-start').disabled = true;
    try { await startLive(configured.filter(d => ids.includes(d.id))); closeModal(); }
    catch (e) { if ($('live-error')) $('live-error').textContent = e.message; else toast(e.message); if ($('live-start')) $('live-start').disabled = false; }
  };
}
async function startLive(destinations) {
  if (!window.MediaRecorder || !canvas.captureStream || !webmType()) throw new Error('This browser cannot encode WebM. Try a current Chromium-based browser.');
  ensureAudio(); await state.audio.resume();
  const targets = destinations.map(d => ({ url: d.url.replace(/\/$/,'') + '/' + d.key.replace(/^\//,'') }));
  const result = await api('/api/stream/start', { targets });
  let stream, recorder;
  try { stream = outputStream(); recorder = new MediaRecorder(stream, { mimeType: webmType(), videoBitsPerSecond: 3500000, audioBitsPerSecond: 128000 }); }
  catch (e) { await api('/api/stream/stop'); throw e; }
  const live = { recorder, stream, id: result.id, queue: Promise.resolve(), stopping: false, warning: '' };
  recorder.ondataavailable = e => {
    if (!e.data.size) return;
    live.queue = live.queue.then(async () => {
      const r = await fetch('/api/stream/chunk', { method:'POST', headers:{ 'X-Studio-Key':state.session.owner, 'X-Stream-Id':live.id }, body:e.data, signal:AbortSignal.timeout(15000) });
      const data = await r.json(); if (!r.ok) throw new Error(data.error || 'Broadcast upload failed.');
      if (data.warnings?.length && data.warnings[0] !== live.warning) { live.warning = data.warnings[0]; toast(live.warning); }
    }).catch(err => { if (!live.stopping) { toast(err.message); setTimeout(() => stopLive(), 0); } });
  };
  recorder.onerror = () => { toast('Broadcast encoder failed.'); stopLive(); };
  recorder.onstop = async () => {
    await live.queue; await api('/api/stream/stop').catch(() => {}); stream.getVideoTracks().forEach(t => t.stop()); state.live = null; liveUI();
  };
  try { recorder.start(1000); } catch (e) { await api('/api/stream/stop'); throw e; }
  state.live = live; liveUI(); toast('Sending program output to selected destinations.');
}
function stopLive() {
  if (!state.live || state.live.stopping) return;
  state.live.stopping = true;
  if (state.live.recorder.state !== 'inactive') state.live.recorder.stop();
  else { api('/api/stream/stop').catch(() => {}); state.live = null; liveUI(); }
  toast('Ending broadcast.');
}
$('go-live').onclick = async () => {
  if (state.orphaned) { try { await api('/api/stream/stop'); state.orphaned = false; liveUI(); toast('Previous broadcast stopped.'); } catch (e) { toast(e.message); } return; }
  if (state.live) stopLive(); else liveDialog();
};

function guideDialog() {
  modal('Studio guide', `<ol class="guide-list"><li><strong>Add a source.</strong> Choose a camera, screen share or microphone. Your browser will ask for permission.</li><li><strong>Connect a phone.</strong> Run a free HTTPS tunnel to this computer. Open Connect a phone, paste the tunnel address and scan the QR code on your phone.</li><li><strong>Set up destinations.</strong> Install FFmpeg, restart the studio, then enter each platform’s RTMP server and stream key.</li><li><strong>Go live.</strong> Select your configured destinations. Keep the studio tab in the foreground and check the live dashboard on each platform to confirm reception.</li></ol><p class="modal-copy">For a free temporary address, install Cloudflare Tunnel’s <code>cloudflared</code> and run <code>cloudflared tunnel --url http://localhost:3000</code> in a second terminal. Keep it open while phones are connected. See README.md for full setup and security notes.</p><div class="modal-actions">${button('Connect a phone','guide-pair',true)}</div>`);
  $('guide-pair').onclick = pairDialog;
}
$('guide').onclick = guideDialog;
$('mobile-guide').onclick = guideDialog;
async function init() {
  stageArt(); render();
  try {
    const r = await fetch('/api/session'); const session = await r.json(); if (!r.ok) throw new Error(session.error);
    state.session = session; connectEvents();
    if (session.streaming) { state.orphaned = true; liveUI(); toast('A previous broadcast is still running. Select End live to stop it.'); }
  } catch (e) { toast(e.message || 'Cannot reach the local studio server.'); }
}
document.addEventListener('pointerdown', () => { if (state.audio?.state === 'suspended') state.audio.resume().catch(() => {}); });
window.addEventListener('beforeunload', e => { if (state.live || state.recording) { e.preventDefault(); e.returnValue = ''; } });
init();
