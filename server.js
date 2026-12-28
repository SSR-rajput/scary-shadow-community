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
    const member = { id: crypto.randomUUID(), name, creator, joinedAt: Date.now() };
    db.members[member.id] = member;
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
      members: Object.values(db.members).map(publicMember)
        .sort((a, b) => (b.online - a.online) || (b.creator - a.creator)),
      messages: db.messages.filter(m => m.room === room).slice(-200).map(publicMessage),
      counts: Object.fromEntries(ROOMS.map(r => [r, db.messages.filter(m => m.room === r).length]))
    });
  }
  if (p === '/api/message' && req.method === 'POST') {
    const body = await readBody(req);
    const member = db.members[body.memberId];
    const text = clean(body.text, 1000);
    const room = ROOMS.includes(body.room) ? body.room : ROOMS[0];
    if (!member) return sendJson(res, 401, { error: 'Pehle join karo' });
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
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

server.listen(PORT, () => console.log('Scary Shadow Community chal raha hai port ' + PORT + ' par'));
