// Matchmaker (یک نمونهٔ سراسری): صف دوئل و صف تیمی. Lobby: اتاق انتظار چهار نفره.
import { now, uidOf } from './util.js';
import { CFG } from './catalog.js';

const wsPair = () => { const p = new WebSocketPair(); return Object.values(p); };
const teamSize = env => Math.max(1, Math.min(4, Number(env.TEAM_SIZE) || 4));

async function createMatch(env, mode, sides) {
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20), t = now();
  const stmts = [env.DB.prepare("INSERT INTO matches(id,mode,status,created_at) VALUES(?,?,'active',?)").bind(id, mode, t)];
  sides.forEach((side, s) => side.forEach(m => stmts.push(env.DB.prepare('INSERT INTO match_players(match_id,account_id,side) VALUES(?,?,?)').bind(id, m.id, s))));
  await env.DB.batch(stmts);
  await env.MATCHROOM.get(env.MATCHROOM.idFromName(id)).fetch('https://do/init', { method: 'POST', body: JSON.stringify({ id, mode, sides }) });
  return id;
}

export class Matchmaker {
  constructor(state, env) { this.env = env; this.duel = []; this.parties = []; }
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === '/ws') {
      const acc = Number(req.headers.get('x-acc')), name = decodeURIComponent(req.headers.get('x-name') || '');
      const [client, server] = wsPair(); server.accept();
      this.duel = this.duel.filter(e => e.acc !== acc);                 // هر بازیکن یک جایگاه
      const e = { acc, name, ws: server, t: now() }; this.duel.push(e);
      server.send(JSON.stringify({ type: 'queued', mode: 'duel' }));
      const leave = () => { this.duel = this.duel.filter(x => x !== e); };
      server.addEventListener('close', leave); server.addEventListener('error', leave);
      server.addEventListener('message', ev => { try { if (JSON.parse(ev.data).type === 'cancel') { leave(); server.close(1000, 'cancel'); } } catch {} });
      this.tryDuel().catch(console.error);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (u.pathname === '/enqueue-party') {
      const b = await req.json();
      this.parties = this.parties.filter(p => p.lobbyId !== b.lobbyId); this.parties.push({ ...b, t: now() });
      await this.tryTeam(); return new Response('ok');
    }
    if (u.pathname === '/dequeue-party') { const b = await req.json(); this.parties = this.parties.filter(p => p.lobbyId !== b.lobbyId); return new Response('ok'); }
    return new Response('nf', { status: 404 });
  }
  async tryDuel() {
    while (this.duel.length >= 2) {
      const [a, b] = this.duel.splice(0, 2);
      let id;
      try { id = await createMatch(this.env, 'duel', [[{ id: a.acc, name: a.name }], [{ id: b.acc, name: b.name }]]); }
      catch (e) { console.error('createMatch', e); for (const x of [a, b]) { try { x.ws.send(JSON.stringify({ type: 'error', code: 'match_failed' })); x.ws.close(1011, 'fail'); } catch {} } continue; }
      for (const [x, o] of [[a, b], [b, a]]) { try { x.ws.send(JSON.stringify({ type: 'matched', matchId: id, opponent: { uid: uidOf(o.acc), name: o.name } })); x.ws.close(1000, 'matched'); } catch {} }
    }
  }
  // تقسیم گروه‌ها به دو تیم هم‌اندازه (با backtracking)؛ گروه‌های ۳ نفره با تک‌نفرها تکمیل می‌شوند
  async tryTeam() {
    const N = teamSize(this.env), q = [...this.parties].sort((a, b) => a.t - b.t).slice(0, 16);
    const total = q.reduce((s, p) => s + p.members.length, 0); if (total < 2 * N) return;
    let best = null;
    const rec = (i, a, b, A, B) => {
      if (best) return;
      if (a === N && b === N) { best = [A, B]; return; }
      if (i >= q.length) return;
      const p = q[i], n = p.members.length;
      if (a + n <= N) rec(i + 1, a + n, b, [...A, p], B);
      if (b + n <= N) rec(i + 1, a, b + n, A, [...B, p]);
      rec(i + 1, a, b, A, B);
    };
    rec(0, 0, 0, [], []);
    if (!best) return;
    const sides = best.map(g => g.flatMap(p => p.members));
    this.parties = this.parties.filter(p => !best[0].includes(p) && !best[1].includes(p));
    let id;
    try { id = await createMatch(this.env, 'team', sides); } catch (e) { console.error(e); return; }
    for (const p of [...best[0], ...best[1]]) await this.env.LOBBY.get(this.env.LOBBY.idFromName(p.lobbyId)).fetch('https://do/matched', { method: 'POST', body: JSON.stringify({ matchId: id }) }).catch(() => {});
  }
}

export class Lobby {
  constructor(state, env) { this.env = env; this.L = null; this.socks = new Map(); this.st = state; this.ready = state.blockConcurrencyWhile(async () => { this.L = (await state.storage.get('L')) || null; }); }
  save() { return this.st.storage.put('L', this.L); }
  view() { const L = this.L; return { id: L.id, leader: uidOf(L.leader), size: teamSize(this.env), status: L.status, members: L.members.map(m => ({ uid: uidOf(m.id), name: m.name, online: this.socks.has(m.id) })) }; }
  bcast(msg = { type: 'lobby', lobby: this.view() }) { const d = JSON.stringify(msg); for (const set of this.socks.values()) for (const w of set) try { w.send(d); } catch {} }
  async fetch(req) {
    await this.ready; const u = new URL(req.url);
    if (u.pathname === '/init') { const b = await req.json(); if (!this.L) { this.L = { id: b.id, leader: b.leader.id, members: [b.leader], status: 'idle' }; await this.save(); } return new Response('ok'); }
    if (!this.L) return new Response('nf', { status: 404 });
    if (u.pathname === '/matched') {
      const b = await req.json(); this.L.status = 'idle'; await this.save();
      this.bcast({ type: 'matched', matchId: b.matchId }); return new Response('ok');
    }
    if (u.pathname === '/ws') {
      const acc = Number(req.headers.get('x-acc')), name = decodeURIComponent(req.headers.get('x-name') || ''), invited = req.headers.get('x-invited') === '1';
      const isMember = this.L.members.some(m => m.id === acc);
      const [client, server] = wsPair(); server.accept();
      if (!isMember) {
        if (!invited) { server.send(JSON.stringify({ type: 'error', code: 'not_invited' })); server.close(1008, 'not invited'); return new Response(null, { status: 101, webSocket: client }); }
        if (this.L.members.length >= teamSize(this.env) || this.L.status !== 'idle') { server.send(JSON.stringify({ type: 'error', code: 'full' })); server.close(1008, 'full'); return new Response(null, { status: 101, webSocket: client }); }
        this.L.members.push({ id: acc, name }); await this.save();
      }
      if (!this.socks.has(acc)) this.socks.set(acc, new Set()); this.socks.get(acc).add(server);
      server.addEventListener('message', ev => this.onMsg(acc, ev).catch(console.error));
      const gone = () => { const s = this.socks.get(acc); s && s.delete(server); if (s && !s.size) { this.socks.delete(acc); this.onGone(acc).catch(console.error); } };
      server.addEventListener('close', gone); server.addEventListener('error', gone);
      server.send(JSON.stringify({ type: 'lobby', lobby: this.view(), me: uidOf(acc) })); this.bcast();
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response('nf', { status: 404 });
  }
  async dequeue() { await this.env.MATCHMAKER.get(this.env.MATCHMAKER.idFromName('global')).fetch('https://do/dequeue-party', { method: 'POST', body: JSON.stringify({ lobbyId: this.L.id }) }).catch(() => {}); }
  async onGone(acc) {
    const L = this.L;
    if (L.status === 'searching') { L.status = 'idle'; await this.dequeue(); }
    L.members = L.members.filter(m => m.id !== acc);
    if (L.leader === acc && L.members.length) L.leader = L.members[0].id;
    await this.save(); this.bcast();
  }
  async onMsg(acc, ev) {
    let m; try { m = JSON.parse(ev.data); } catch { return; } const L = this.L;
    if (m.type === 'start' && acc === L.leader && L.status === 'idle') {
      L.status = 'searching'; await this.save(); this.bcast();
      await this.env.MATCHMAKER.get(this.env.MATCHMAKER.idFromName('global')).fetch('https://do/enqueue-party', { method: 'POST', body: JSON.stringify({ lobbyId: L.id, members: L.members }) });
    } else if (m.type === 'cancel' && acc === L.leader && L.status === 'searching') { L.status = 'idle'; await this.save(); await this.dequeue(); this.bcast(); }
    else if (m.type === 'kick' && acc === L.leader && L.status === 'idle') {
      const id = Number(m.uid) - 10_000_000; if (id === acc) return;
      L.members = L.members.filter(x => x.id !== id); await this.save();
      const s = this.socks.get(id); if (s) { for (const w of s) try { w.send(JSON.stringify({ type: 'kicked' })); w.close(1000, 'kicked'); } catch {} this.socks.delete(id); }
      this.bcast();
    }
  }
}
