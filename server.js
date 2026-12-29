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
      voice: voiceState(), voiceMax: VOICE_MAX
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
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

server.listen(PORT, () => console.log('Scary Shadow Community chal raha hai port ' + PORT + ' par'));
