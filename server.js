// Scary Shadow Community - single-file Node.js chat server (no dependencies)
// Data in-memory + data.json file. Note: Render free tier filesystem is
// ephemeral, so data resets on redeploy/restart. Good enough to start.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
// Creator check: name "Shashank" + creator code. Set CREATOR_CODE in Render
// environment variables. Default below is only for local testing - change it!
const CREATOR_CODE = process.env.CREATOR_CODE || 'scary123';
const CREATOR_NAMES = ['shashank', 'shashank singh rajput', 'scary shadow'];
const ROOMS = ['aam-baat', 'horror-kahaniyan', 'video-par-baat'];
const DATA_FILE = path.join(__dirname, 'data.json');

let db = { members: {}, messages: [] };
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) {}
function save() { try { fs.writeFileSync(DATA_FILE, JSON.stringify(db)); } catch (e) {} }

const online = new Map(); // memberId -> lastSeen timestamp
function isOnline(id) { return Date.now() - (online.get(id) || 0) < 45000; }
function publicMember(m) { return { id: m.id, name: m.name, creator: !!m.creator, online: isOnline(m.id) }; }
function publicMessage(msg) {
  const author = db.members[msg.memberId] || { name: 'Unknown' };
  return { id: msg.id, room: msg.room, text: msg.text, at: msg.at,
    author: author.name, authorId: msg.memberId, creator: !!author.creator,
    reactions: msg.reactions || {} };
}
function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise(resolve => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 100000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (e) { resolve({}); } });
  });
}
function clean(s, max) { return String(s || '').trim().slice(0, max); }

// ---- Voice calling (WebRTC signaling only; audio goes peer-to-peer) ----
// Per room: voiceId -> {voiceId, memberId, name, creator, muted, joinedAt, lastSeen}
// Signals (offer/answer/ICE) are queued per voiceId and picked up by polling.
// No audio passes through or is recorded by this server.
const VOICE_MAX = 8;
const VOICE_TIMEOUT_MS = 12000; // heartbeat (poll) rukte hi entry jaldi saaf
const voiceRooms = Object.fromEntries(ROOMS.map(r => [r, new Map()]));
const signalQueues = new Map(); // voiceId -> [{from, type, data, at}]
const signalRate = new Map();   // memberId -> [timestamps]
const kickedVoice = new Map();  // voiceId -> kickedAt (poll ko sach batane ke liye)
function pruneVoice() {
  const now = Date.now();
  for (const r of ROOMS) for (const [vid, peer] of voiceRooms[r])
    if (now - peer.lastSeen > VOICE_TIMEOUT_MS) { voiceRooms[r].delete(vid); signalQueues.delete(vid); }
  for (const [vid, at] of kickedVoice) if (now - at > 60000) kickedVoice.delete(vid);
}
setInterval(pruneVoice, 5000).unref();
function publicVoicePeer(peer) {
  return { voiceId: peer.voiceId, memberId: peer.memberId, name: peer.name,
    creator: !!peer.creator, muted: !!peer.muted };
}
function voiceState() {
  pruneVoice();
  return Object.fromEntries(ROOMS.map(r =>
    [r, [...voiceRooms[r].values()].map(publicVoicePeer)]));
}
function queueSignal(to, signal) {
  const q = signalQueues.get(to) || [];
  q.push(signal);
  if (q.length > 200) q.splice(0, q.length - 200);
  signalQueues.set(to, q);
}
function signalAllowed(memberId) {
  const now = Date.now();
  const hits = (signalRate.get(memberId) || []).filter(t => now - t < 60000);
  if (hits.length >= 300) { signalRate.set(memberId, hits); return false; }
  hits.push(now); signalRate.set(memberId, hits);
  return true;
}

// ---- Shared YouTube player (sab saath dekho/suno) ----
// Per room: current video + queue. Server position ka hisaab rakhta hai,
// taaki late joiner bhi wahi jagah se sune jahan sab hain.
// Sirf YouTube video ID store hoti hai; embed client par youtube-nocookie se.
const QUEUE_MAX = 20;
const playerRooms = Object.fromEntries(ROOMS.map(r =>
  [r, { current: null, queue: [], seq: 0 }]));
const searchRate = new Map(); // memberId -> [timestamps]
const queueRate = new Map();

function parseYouTubeId(input) {
  const s = clean(input, 500);
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  let u;
  try { u = new URL(s); } catch (e) { return null; }
  const host = u.hostname.toLowerCase().replace(/^(www\.|m\.)/, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.split('/')[1];
  else if (['youtube.com', 'music.youtube.com', 'youtube-nocookie.com'].includes(host)) {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/(shorts|live|embed|v)\/([A-Za-z0-9_-]{11})/);
      if (m) id = m[2];
    }
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}
function playerPosition(cur, now) {
  if (!cur) return 0;
  const pos = cur.basePosition + (cur.playing ? (now - cur.startedAt) / 1000 : 0);
  return Math.max(0, pos);
}
function publicPlayer(room) {
  const pr = playerRooms[room];
  const now = Date.now();
  return {
    current: pr.current ? { videoId: pr.current.videoId, title: pr.current.title,
      by: pr.current.by, byId: pr.current.byId, playing: pr.current.playing,
      position: Math.round(playerPosition(pr.current, now) * 10) / 10,
      seq: pr.current.seq } : null,
    queue: pr.queue.map(q => ({ videoId: q.videoId, title: q.title, by: q.by, byId: q.byId })),
    queueMax: QUEUE_MAX, serverNow: now
  };
}
function startVideo(room, item) {
  const pr = playerRooms[room];
  pr.seq += 1;
  pr.current = { videoId: item.videoId, title: item.title, by: item.by,
    byId: item.byId, playing: true, basePosition: 0, startedAt: Date.now(), seq: pr.seq };
}
function advanceQueue(room) {
  const pr = playerRooms[room];
  const next = pr.queue.shift();
  if (next) startVideo(room, next); else pr.current = null;
}
function rateOk(map, memberId, maxPerMin) {
  const now = Date.now();
  const hits = (map.get(memberId) || []).filter(t => now - t < 60000);
  if (hits.length >= maxPerMin) { map.set(memberId, hits); return false; }
  hits.push(now); map.set(memberId, hits);
  return true;
}
// Bina API key ke search: YouTube results page se videoId+title nikalo.
// Block ho jaye to imaandaar error — nakli results kabhi nahi.
function parseSearchResults(html) {
  const results = [];
  const seen = new Set();
  const re = /"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"[\s\S]{0,400}?"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(html)) && results.length < 10) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    let title = m[2];
    try { title = JSON.parse('"' + m[2] + '"'); } catch (e) {}
    results.push({ videoId: m[1], title: clean(title, 120) });
  }
  return results;
}
async function fetchTitle(videoId) {
  try {
    const r = await fetch('https://www.youtube.com/oembed?url=' +
      encodeURIComponent('https://www.youtube.com/watch?v=' + videoId) + '&format=json',
      { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    const j = await r.json();
    return clean(j.title, 120) || null;
  } catch (e) { return null; }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (p === '/' || p === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
  }
  if (p === '/api/join' && req.method === 'POST') {
    const body = await readBody(req);
    const name = clean(body.name, 40);
    if (!name) return sendJson(res, 400, { error: 'Naam likho' });
    const wantsCreator = CREATOR_NAMES.includes(name.toLowerCase());
    const creator = wantsCreator && clean(body.creatorCode, 100) === CREATOR_CODE;
    if (wantsCreator && body.creatorCode && !creator)
      return sendJson(res, 403, { error: 'Creator code galat hai' });
    // Dobara join: same naam + same creator-status wala purana member hi
    // wapas milta hai, taaki duplicate naam na bane aur session restore ho.
    // Creator member bina sahi code ke kabhi reuse nahi hota.
    let member = Object.values(db.members).find(m =>
      m.name.toLowerCase() === name.toLowerCase() && !!m.creator === creator);
    if (member) { member.name = name; }
    else {
      member = { id: crypto.randomUUID(), name, creator, joinedAt: Date.now() };
      db.members[member.id] = member;
    }
    online.set(member.id, Date.now());
    save();
    return sendJson(res, 200, { member: publicMember(member), rooms: ROOMS });
  }
  if (p === '/api/state' && req.method === 'GET') {
    const memberId = url.searchParams.get('memberId');
    if (memberId && db.members[memberId]) online.set(memberId, Date.now());
    const room = ROOMS.includes(url.searchParams.get('room')) ? url.searchParams.get('room') : ROOMS[0];
    return sendJson(res, 200, {
      room,
      // Client ko pata chale ki uska saved session abhi valid hai ya nahi
      // (server restart/redeploy ke baad purana member gayab ho sakta hai).
      sessionValid: !!(memberId && db.members[memberId]),
      members: Object.values(db.members).map(publicMember)
        .sort((a, b) => (b.online - a.online) || (b.creator - a.creator)),
      messages: db.messages.filter(m => m.room === room).slice(-200).map(publicMessage),
      counts: Object.fromEntries(ROOMS.map(r => [r, db.messages.filter(m => m.room === r).length])),
      voice: voiceState(), voiceMax: VOICE_MAX,
      player: publicPlayer(room)
    });
  }
  if (p === '/api/message' && req.method === 'POST') {
    const body = await readBody(req);
    const member = db.members[body.memberId];
    const text = clean(body.text, 1000);
    const room = ROOMS.includes(body.room) ? body.room : ROOMS[0];
    if (!member) return sendJson(res, 401, { error: 'Session khatam ho gaya. Dobara naam daalkar join karo.', code: 'session_expired' });
    if (!text) return sendJson(res, 400, { error: 'Message likho' });
    const msg = { id: crypto.randomUUID(), memberId: member.id, room, text, at: Date.now(), reactions: {} };
    db.messages.push(msg);
    if (db.messages.length > 2000) db.messages = db.messages.slice(-2000);
    online.set(member.id, Date.now());
    save();
    return sendJson(res, 200, { message: publicMessage(msg) });
  }
  if (p === '/api/react' && req.method === 'POST') {
    const body = await readBody(req);
    const member = db.members[body.memberId];
    const msg = db.messages.find(m => m.id === body.messageId);
    const emoji = clean(body.emoji, 8);
    if (!member || !msg || !emoji) return sendJson(res, 400, { error: 'Galat request' });
    msg.reactions = msg.reactions || {};
    const list = msg.reactions[emoji] = msg.reactions[emoji] || [];
    const i = list.indexOf(member.id);
    if (i >= 0) list.splice(i, 1); else list.push(member.id);
    if (!list.length) delete msg.reactions[emoji];
    save();
    return sendJson(res, 200, { message: publicMessage(msg) });
  }
  if (p === '/api/delete' && req.method === 'POST') {
    const body = await readBody(req);
    const member = db.members[body.memberId];
    const idx = db.messages.findIndex(m => m.id === body.messageId);
    if (!member || idx < 0) return sendJson(res, 400, { error: 'Galat request' });
    const msg = db.messages[idx];
    if (msg.memberId !== member.id && !member.creator)
      return sendJson(res, 403, { error: 'Sirf apna ya Creator hi delete kar sakta hai' });
    db.messages.splice(idx, 1);
    save();
    return sendJson(res, 200, { ok: true });
  }
  // ---- Voice call endpoints ----
  if (p === '/api/voice/join' && req.method === 'POST') {
    const body = await readBody(req);
    const member = db.members[body.memberId];
    const room = ROOMS.includes(body.room) ? body.room : null;
    const voiceId = clean(body.voiceId, 64);
    if (!member) return sendJson(res, 401, { error: 'Session khatam ho gaya. Dobara naam daalkar join karo.', code: 'session_expired' });
    if (!room || !voiceId) return sendJson(res, 400, { error: 'Galat request' });
    pruneVoice();
    kickedVoice.delete(voiceId);
    // Ek member ek hi voice room me rahega. Dobara join karne par uski
    // purani (band page wali) entry turant hat jati hai, rejoin kabhi
    // purani entry ki wajah se nahi rukta. Naya memberId lekar wapas aaya
    // same-naam wala banda bhi apni stale entry (6 sec se heartbeat band)
    // ko replace kar deta hai; active same-naam wale ko nahi chhedte.
    for (const r of ROOMS) for (const [vid, peer] of voiceRooms[r])
      if (vid !== voiceId && (peer.memberId === member.id ||
          (peer.name.toLowerCase() === member.name.toLowerCase() &&
           Date.now() - peer.lastSeen > 6000))) {
        voiceRooms[r].delete(vid); signalQueues.delete(vid);
      }
    const peers = voiceRooms[room];
    if (!peers.has(voiceId) && peers.size >= VOICE_MAX)
      return sendJson(res, 409, { error: 'Voice room full hai (max ' + VOICE_MAX + ' log). Thodi der baad try karo.' });
    peers.set(voiceId, { voiceId, memberId: member.id, name: member.name,
      creator: !!member.creator, muted: false, joinedAt: Date.now(), lastSeen: Date.now() });
    if (!signalQueues.has(voiceId)) signalQueues.set(voiceId, []);
    online.set(member.id, Date.now());
    return sendJson(res, 200, { peers: [...peers.values()].map(publicVoicePeer), voiceMax: VOICE_MAX });
  }
  if (p === '/api/voice/poll' && req.method === 'GET') {
    const room = ROOMS.includes(url.searchParams.get('room')) ? url.searchParams.get('room') : null;
    const voiceId = clean(url.searchParams.get('voiceId'), 64);
    if (!room || !voiceId) return sendJson(res, 400, { error: 'Galat request' });
    pruneVoice();
    const peer = voiceRooms[room].get(voiceId);
    if (!peer) {
      // Kick aur disconnect alag-alag batao, taaki client sahi message
      // dikhaye aur disconnect par khud dobara join kar sake.
      if (kickedVoice.has(voiceId))
        return sendJson(res, 410, { error: 'Creator ne tumhe voice call se hata diya.', code: 'voice_kicked', kicked: true });
      return sendJson(res, 410, { error: 'Voice call disconnect ho gayi.', code: 'voice_expired' });
    }
    peer.lastSeen = Date.now();
    const signals = signalQueues.get(voiceId) || [];
    signalQueues.set(voiceId, []);
    return sendJson(res, 200, { signals,
      peers: [...voiceRooms[room].values()].map(publicVoicePeer) });
  }
  if (p === '/api/voice/signal' && req.method === 'POST') {
    const body = await readBody(req);
    const member = db.members[body.memberId];
    const room = ROOMS.includes(body.room) ? body.room : null;
    const from = clean(body.from, 64), to = clean(body.to, 64);
    const type = clean(body.type, 16);
    if (!member || !room || !from || !to || !['offer', 'answer', 'ice'].includes(type))
      return sendJson(res, 400, { error: 'Galat request' });
    const sender = voiceRooms[room].get(from);
    if (!sender || sender.memberId !== member.id)
      return sendJson(res, 403, { error: 'Voice call me nahi ho' });
    if (!voiceRooms[room].has(to)) return sendJson(res, 404, { error: 'Wo banda call me nahi hai' });
    if (JSON.stringify(body.data || {}).length > 20000)
      return sendJson(res, 413, { error: 'Signal bahut bada hai' });
    if (!signalAllowed(member.id)) return sendJson(res, 429, { error: 'Bahut tez bhej rahe ho, ruko' });
    sender.lastSeen = Date.now();
    queueSignal(to, { from, type, data: body.data || null, at: Date.now() });
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/voice/leave' && req.method === 'POST') {
    const body = await readBody(req);
    const member = db.members[body.memberId];
    const voiceId = clean(body.voiceId, 64);
    if (!member || !voiceId) return sendJson(res, 400, { error: 'Galat request' });
    for (const r of ROOMS) {
      const peer = voiceRooms[r].get(voiceId);
      if (peer && peer.memberId === member.id) voiceRooms[r].delete(voiceId);
    }
    signalQueues.delete(voiceId);
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/voice/mute' && req.method === 'POST') {
    const body = await readBody(req);
    const member = db.members[body.memberId];
    const voiceId = clean(body.voiceId, 64);
    if (!member || !voiceId) return sendJson(res, 400, { error: 'Galat request' });
    for (const r of ROOMS) {
      const peer = voiceRooms[r].get(voiceId);
      if (peer && peer.memberId === member.id) {
        peer.muted = !!body.muted; peer.lastSeen = Date.now();
        return sendJson(res, 200, { ok: true, muted: peer.muted });
      }
    }
    return sendJson(res, 404, { error: 'Voice call me nahi ho' });
  }
  if (p === '/api/voice/kick' && req.method === 'POST') {
    const body = await readBody(req);
    const member = db.members[body.memberId];
    const room = ROOMS.includes(body.room) ? body.room : null;
    const target = clean(body.voiceId, 64);
    if (!member || !room || !target) return sendJson(res, 400, { error: 'Galat request' });
    if (!member.creator) return sendJson(res, 403, { error: 'Sirf Creator hata sakta hai' });
    const peer = voiceRooms[room].get(target);
    if (!peer) return sendJson(res, 404, { error: 'Wo banda call me nahi hai' });
    if (peer.creator) return sendJson(res, 403, { error: 'Creator ko nahi hata sakte' });
    voiceRooms[room].delete(target);
    signalQueues.delete(target);
    kickedVoice.set(target, Date.now());
    // Kick sirf usi call se hatata hai; banda baad me dobara join kar sakta hai.
    return sendJson(res, 200, { ok: true });
  }
  // ---- YouTube player endpoints ----
  if (p === '/api/youtube/search' && req.method === 'GET') {
    const member = db.members[url.searchParams.get('memberId')];
    const q = clean(url.searchParams.get('q'), 100);
    if (!member) return sendJson(res, 401, { error: 'Session khatam ho gaya. Dobara naam daalkar join karo.', code: 'session_expired' });
    if (!q) return sendJson(res, 400, { error: 'Gaane ya video ka naam likho' });
    if (!rateOk(searchRate, member.id, 10))
      return sendJson(res, 429, { error: 'Bahut tez search kar rahe ho, thoda ruko' });
    try {
      const r = await fetch('https://www.youtube.com/results?search_query=' +
        encodeURIComponent(q) + '&hl=hi', {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
          'Accept-Language': 'hi-IN,hi;q=0.9,en;q=0.8',
          'Cookie': 'CONSENT=YES+cb; SOCS=CAI' },
        signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error('youtube ' + r.status);
      const results = parseSearchResults(await r.text());
      if (!results.length)
        return sendJson(res, 502, { error: 'Search se kuch nahi mila. YouTube app se link copy karke yahan chipka do, wo pakka chalega.' });
      return sendJson(res, 200, { results });
    } catch (e) {
      return sendJson(res, 502, { error: 'Search abhi nahi ho paya. YouTube app se link copy karke yahan chipka do, wo pakka chalega.' });
    }
  }
  if ((p === '/api/player/play' || p === '/api/player/queue') && req.method === 'POST') {
    const body = await readBody(req);
    const member = db.members[body.memberId];
    const room = ROOMS.includes(body.room) ? body.room : null;
    if (!member) return sendJson(res, 401, { error: 'Session khatam ho gaya. Dobara naam daalkar join karo.', code: 'session_expired' });
    if (!room) return sendJson(res, 400, { error: 'Galat request' });
    const videoId = parseYouTubeId(body.videoId || body.url || '');
    if (!videoId) return sendJson(res, 400, { error: 'Ye YouTube link sahi nahi lag raha. Watch / Shorts / Live link chipkao.' });
    if (!rateOk(queueRate, member.id, 15))
      return sendJson(res, 429, { error: 'Bahut tez bhej rahe ho, thoda ruko' });
    const pr = playerRooms[room];
    const title = clean(body.title, 120) || (await fetchTitle(videoId)) || 'YouTube Video';
    const item = { videoId, title, by: member.name, byId: member.id };
    const canReplace = !pr.current || member.creator || pr.current.byId === member.id;
    if (p === '/api/player/play' && canReplace) {
      startVideo(room, item);
      return sendJson(res, 200, { player: publicPlayer(room), note: 'Chal gaya ▶️' });
    }
    if (pr.queue.length >= QUEUE_MAX)
      return sendJson(res, 409, { error: 'Queue full hai (max ' + QUEUE_MAX + '). Kuch khatam hone do.' });
    pr.queue.push(item);
    return sendJson(res, 200, { player: publicPlayer(room),
      note: p === '/api/player/play'
        ? 'Abhi kuch chal raha hai, tumhara queue me lag gaya — number aate hi chalega 🎵'
        : 'Queue me lag gaya 🎵' });
  }
  if (p === '/api/player/control' && req.method === 'POST') {
    const body = await readBody(req);
    const member = db.members[body.memberId];
    const room = ROOMS.includes(body.room) ? body.room : null;
    const action = clean(body.action, 16);
    if (!member) return sendJson(res, 401, { error: 'Session khatam ho gaya. Dobara naam daalkar join karo.', code: 'session_expired' });
    if (!room) return sendJson(res, 400, { error: 'Galat request' });
    const pr = playerRooms[room];
    const cur = pr.current;
    const isController = member.creator || (cur && cur.byId === member.id);
    if (action === 'clear') {
      if (!member.creator) return sendJson(res, 403, { error: 'Sirf Creator queue saaf kar sakta hai' });
      pr.queue = [];
    } else if (action === 'remove') {
      const idx = Number(body.index);
      const item = pr.queue[idx];
      if (!item) return sendJson(res, 404, { error: 'Queue me ye nahi hai' });
      if (!member.creator && item.byId !== member.id)
        return sendJson(res, 403, { error: 'Sirf apna ya Creator hata sakta hai' });
      pr.queue.splice(idx, 1);
    } else if (['pause', 'resume', 'seek', 'skip', 'stop'].includes(action)) {
      if (!cur) return sendJson(res, 404, { error: 'Abhi kuch nahi chal raha' });
      if (!isController)
        return sendJson(res, 403, { error: 'Sirf chalane wala ya Creator control kar sakta hai. Tum queue me apna gaana lagao 🎵' });
      const now = Date.now();
      if (action === 'pause' && cur.playing) {
        cur.basePosition = playerPosition(cur, now); cur.playing = false;
      } else if (action === 'resume' && !cur.playing) {
        cur.startedAt = now; cur.playing = true;
      } else if (action === 'seek') {
        const pos = Math.max(0, Math.min(86400, Number(body.position) || 0));
        cur.basePosition = pos; cur.startedAt = now;
      } else if (action === 'skip') advanceQueue(room);
      else if (action === 'stop') { pr.current = null; if (member.creator) pr.queue = []; }
    } else return sendJson(res, 400, { error: 'Galat request' });
    return sendJson(res, 200, { player: publicPlayer(room) });
  }
  if (p === '/api/player/ended' && req.method === 'POST') {
    const body = await readBody(req);
    const member = db.members[body.memberId];
    const room = ROOMS.includes(body.room) ? body.room : null;
    if (!member || !room) return sendJson(res, 400, { error: 'Galat request' });
    const pr = playerRooms[room];
    // Sirf wahi video aage badhe jo abhi chal raha tha (seq match) —
    // kai logon ke "ended" se queue do baar nahi kudti.
    if (pr.current && pr.current.videoId === clean(body.videoId, 20) &&
        pr.current.seq === Number(body.seq)) advanceQueue(room);
    return sendJson(res, 200, { player: publicPlayer(room) });
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

if (require.main === module)
  server.listen(PORT, () => console.log('Scary Shadow Community chal raha hai port ' + PORT + ' par'));
module.exports = { parseYouTubeId, parseSearchResults, playerPosition };
