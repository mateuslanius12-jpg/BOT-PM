'use strict';
const assert = require('assert');
const db = require('../src/database');
const migrate = require('../src/database/migrate');
const settings = require('../src/services/settings');
const enl = require('../src/services/enlistment');
const conv = require('../src/services/convocation');
const ev = require('../src/services/evaluation');
const views = require('../src/services/views');
const worker = require('../src/services/worker');
const commands = require('../src/commands');
const handle = require('../src/handlers/interactionHandler');
const time = require('../src/utils/time');

const G = '1'; let seq = 0;
const channels = {}; const dms = {}; const roles = {}; const blocked = new Set();
const mkChannel = (id) => { const msgs = new Map(); return channels[id] ||= { id, msgs, isTextBased: () => true,
  send: async (b) => { const m = { id: `m${++seq}`, body: b, edit: async (n) => { m.body = n; }, delete: async () => msgs.delete(m.id) }; msgs.set(m.id, m); return m; },
  messages: { fetch: async (id2) => { if (!msgs.has(id2)) throw Object.assign(new Error('x'), { code: 10008 }); return msgs.get(id2); } } }; };
const member = (id) => { roles[id] ||= new Set(); return { id,
  roles: { cache: { has: (r) => roles[id].has(r) }, add: async (r) => roles[id].add(r), remove: async (r) => roles[id].delete(r) },
  send: async (p) => { if (blocked.has(id)) throw Object.assign(new Error('dm'), { code: 50007 }); (dms[id] ||= []).push(p); } }; };
const guild = { id: G, channels: { fetch: async (id) => mkChannel(id) },
  members: { fetch: async (x) => member(x.user || x), me: { permissions: { has: () => true }, roles: { highest: { comparePositionTo: () => 1 } } } },
  roles: { cache: { get: (id) => ({ id, managed: false }) } } };
const drain = async () => { await worker.runJobs(guild); await worker.flushLogs(guild); };
const rejects = (p, re) => assert.rejects(p, re);
const panel = () => [...mkChannel('conv').msgs.values()];
const title = (p) => p.embeds[0].data.Title;
let ok = 0; const test = async (name, fn) => { await fn(); ok++; console.log('  ✔', name); };

(async () => {
  await migrate(); await migrate();
  await settings.ensureGuild(G, 'teste');
  await settings.update(G, { enlist_channel_id: 'enl', candidates_channel_id: 'cand', convocations_channel_id: 'conv', results_channel_id: 'res', logs_channel_id: 'log',
    candidate_role_id: 'rC', recruit_role_id: 'rR', civil_role_id: 'rV', failed_role_id: 'rF', admin_role_id: 'rA', evaluator_role_id: 'rE' }, 'adm');
  const date = time.formatDate(Date.now() + 5 * 86400000);
  const sched = { date, time: '19:00', location: 'Praça Central' };
  const e = {}; const c = {};

  await test('fuso America/Sao_Paulo e datas inválidas', () => {
    assert.strictEqual(time.parseDateTime('10/12/2026', '19:00').toISOString(), '2026-12-10T22:00:00.000Z');
    assert.strictEqual(time.parseDateTime('31/02/2026', '19:00'), null);
  });
  await test('alistamento e bloqueio de duplicidade (inclusive simultâneo)', async () => {
    const r = await Promise.allSettled([enl.create(G, 'u1', 'João', '10'), enl.create(G, 'u1', 'João', '10')]);
    assert.strictEqual(r.filter((x) => x.status === 'fulfilled').length, 1);
    e.u1 = r.find((x) => x.value).value;
    for (const u of ['u2', 'u3', 'u4']) e[u] = await enl.create(G, u, `Nome ${u}`, u);
    await drain(); assert.strictEqual(mkChannel('cand').msgs.size, 4);
  });
  await test('convocação individual, DM, agrupamento e DM bloqueada', async () => {
    blocked.add('u4');
    for (const u of ['u1', 'u2', 'u3', 'u4']) c[u] = await conv.convoke(G, e[u].id, sched, 'adm');
    await rejects(conv.convoke(G, e.u1.id, sched, 'adm'), /já foi convocado/);
    await drain();
    assert.strictEqual(new Set(Object.values(c).map((x) => x.group_id)).size, 1);
    assert.strictEqual(title(dms.u1[0]), '🚔 CONVOCAÇÃO — POLÍCIA MILITAR');
    assert.strictEqual((await enl.details(e.u4.id)).dm_status, 'BLOQUEADA');
    assert.strictEqual(panel().length, 0);
  });
  await test('presença: uma só vez, só o dono, cargo e painel único editado', async () => {
    await rejects(conv.confirmPresence(c.u1.id, 1, 'u2'), /não é sua/);
    await conv.confirmPresence(c.u1.id, 1, 'u1'); await drain();
    await rejects(conv.confirmPresence(c.u1.id, 1, 'u1'), /já está confirmada/);
    await conv.confirmPresence(c.u2.id, 1, 'u2'); await drain();
    assert(roles.u1.has('rC')); assert.strictEqual(panel().length, 1);
    assert.match(panel()[0].body.embeds[0].data.Description, /10 \| João \| ✅ MARCOU PRESENÇA[\s\S]*u2/);
  });
  await test('painel apagado é recriado após reinício', async () => {
    mkChannel('conv').msgs.clear(); await worker.recover(G); await drain(); assert.strictEqual(panel().length, 1);
  });
  await test('justificativa recusada: reprova, cargo, DM e bloqueio de 7 dias', async () => {
    const j = await conv.justify(c.u3.id, 1, 'u3', 'Tenho um compromisso no dia'); await drain();
    await rejects(ev.decide(G, c.u3.group_id, c.u3.id, 'APROVADO', 'av'), /justificativa pendente/);
    await rejects(conv.reviewJustification(G, j.id, false, 'av', ''), /motivo/);
    await conv.reviewJustification(G, j.id, false, 'av', 'Sem comprovação');
    await rejects(conv.reviewJustification(G, j.id, true, 'av'), /já foi analisada/);
    await drain(); assert(roles.u3.has('rF'));
    await rejects(enl.create(G, 'u3', 'Nome', '3'), /novamente em \*\*(7 dia|6 dia)/);
    await db.query("UPDATE candidates SET cooldown_until = later(-1) WHERE discord_id='u3'");
    await enl.create(G, 'u3', 'Nome', '3');
  });
  await test('justificativa aceita: encerra sem reprovar e libera novo alistamento', async () => {
    const j = await conv.justify(c.u2.id, 1, 'u2', 'Viagem marcada na data'); await conv.reviewJustification(G, j.id, true, 'adm'); await drain();
    assert(!roles.u2.has('rC'));
    assert.match(panel()[0].body.embeds[0].data.Description, /AUSÊNCIA JUSTIFICADA[\s\S]*Viagem/);
    await enl.create(G, 'u2', 'Nome', '2');
  });
  await test('reagendamento invalida botões antigos; cancelamento devolve à fila', async () => {
    await conv.reschedule(G, { userId: 'u4' }, { time: '20:00' }, 'adm');
    await rejects(conv.confirmPresence(c.u4.id, 1, 'u4'), /reagendada/);
    await conv.cancel(G, { userId: 'u4' }, 'teste', 'adm'); await drain();
    assert.strictEqual((await enl.details(e.u4.id)).status, 'INSCRITO');
  });
  await test('avaliação: exige todos, resumo versionado, finaliza só uma vez', async () => {
    blocked.clear();
    const x = await conv.convoke(G, e.u4.id, sched, 'adm');
    const gid = x.group_id;
    let l = await ev.load(G, gid);
    await rejects(ev.finalize(G, gid, l.group.draft_version, 'av'), /Faltam resultados/);
    await ev.decide(G, gid, c.u1.id, 'APROVADO', 'av');
    const old = (await ev.load(G, gid)).group.draft_version;
    await ev.decide(G, gid, x.id, 'REPROVADO', 'av');
    await rejects(ev.finalize(G, gid, old, 'av'), /mudou/);
    l = await ev.load(G, gid);
    assert.strictEqual(views.evaluationPanel(l.group, l.members).components.length, 3);
    views.summaryPanel(l.group, l.members);
    const r = await Promise.allSettled([ev.finalize(G, gid, l.group.draft_version, 'av'), ev.finalize(G, gid, l.group.draft_version, 'av')]);
    assert.strictEqual(r.filter((y) => y.status === 'fulfilled').length, 1);
    await drain();
    assert(roles.u1.has('rR') && !roles.u1.has('rC')); assert(roles.u4.has('rV'));
    assert(dms.u1.some((d) => title(d).includes('APROVADO')));
    assert.strictEqual(mkChannel('res').msgs.size, 1);
  });
  await test('ausência sem aviso com reprovação automática', async () => {
    const n = await enl.create(G, 'u9', 'Nove', '9'); const x = await conv.convoke(G, n.id, sched, 'adm'); await drain();
    await settings.update(G, { no_show_mode: 'reprovar' }, 'adm');
    await db.query("UPDATE convocation_groups SET scheduled_at = later(-18000) WHERE id=$1", [x.group_id]);
    assert.strictEqual(await conv.processNoShows(G), 1); await drain(); assert(roles.u9.has('rF'));
  });
  await test('painel pagina listas grandes', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ ig_id: String(i), ig_name: `Candidato ${i}`, status: 'CONFIRMADA', attended: true }));
    const p = views.groupPanel({ id: 1, scheduled_at: new Date(), location: 'x', status: 'ABERTA' }, many);
    assert(p.length > 1 && p.every((m) => m.embeds[0].data.Description.length <= 4096));
  });
  await test('10 comandos, permissões e roteamento de interações', async () => {
    assert.strictEqual(commands.length, 10);
    const out = []; const i = { guildId: G, user: { id: 'z' }, customId: 'pm:fin:1:0', isChatInputCommand: () => false, isButton: () => true, isModalSubmit: () => false,
      inGuild: () => true, guild: { members: { fetch: async () => member('z') } }, deferUpdate: async function () { this.deferred = true; }, followUp: async (b) => out.push(b.content), reply: async (b) => out.push(b.content) };
    await handle(i); assert.match(out[0], /cargo <@&rE>/);
  });
  await test('vários servidores: dados, turmas e permissões separados', async () => {
    await settings.ensureGuild('2', 'outro');
    const other = await enl.create('2', 'u1', 'Outro', '10');
    assert.strictEqual((await enl.list('2', null, 50, 0)).length, 1);
    await rejects(conv.convoke(G, other.id, sched, 'adm'), /não encontrado/);
    const x = await conv.convoke('2', other.id, sched, 'adm');
    await rejects(ev.load(G, x.group_id), /não encontrada/);
    const j = await conv.justify(x.id, 1, 'u1', 'Motivo detalhado aqui');
    await rejects(conv.reviewJustification(G, j.id, true, 'adm'), /não encontrada/);
    await db.query("DELETE FROM jobs WHERE guild_id='2'");
  });
  await test('fila e logs sem falhas', async () => {
    await drain(); await drain();
    assert.strictEqual((await db.one('SELECT count(*) AS n FROM jobs WHERE done_at IS NULL')).n, 0);
    assert(mkChannel('log').msgs.size > 5);
  });
  await test('backup no canal: restaura tudo após reinício e instância antiga para de gravar', async () => {
    const backup = require('../src/services/backup');
    const store = new Map(); const blobs = {}; let n = 0; let retiredCalled = false;
    const ch = { messages: { fetch: async () => store }, send: async (b) => { const id = String(++n); blobs[id] = b.files[0].attachment;
      const m = { id, content: b.content, createdTimestamp: n, author: { id: 'bot' }, attachments: new Map([['a', { name: b.files[0].name, url: id }]]), delete: async () => store.delete(id) }; store.set(id, m); return m; } };
    const get = async (url) => ({ ok: true, arrayBuffer: async () => blobs[url] });
    const total = () => db.one('SELECT count(*) AS n FROM enlistments');
    const before = (await total()).n;
    await backup.restore({ messages: { fetch: async () => new Map() } }, 'bot', {}).catch(() => {});
    assert.strictEqual(await db.one("SELECT name FROM sqlite_master WHERE name='enlistments'"), null);
    await migrate(); await settings.ensureGuild(G); await enl.create(G, 'b1', 'Backup', '77');
    await backup.restore(ch, 'bot', { fetch: get, bootedAt: 100 }); await migrate(); await settings.ensureGuild(G); await enl.create(G, 'b1', 'Backup', '77');
    for (let k = 0; k < 8; k++) await backup.save(true);
    assert.strictEqual(store.size, 5); assert.strictEqual(await backup.save(), false);
    await db.replace(null);
    await backup.restore(ch, 'bot', { fetch: get, bootedAt: 100, onRetire: () => { retiredCalled = true; } });
    assert.strictEqual((await total()).n, 1); assert(before > 1);
    await ch.send({ content: 'boot:200', files: [{ attachment: blobs[String(n)], name: 'pm-dados.db.gz' }] });
    assert.strictEqual(await backup.save(true), false); assert(retiredCalled);
    await rejects(backup.restore(ch, 'bot', { fetch: async () => ({ ok: false, status: 500 }) }), /HTTP 500/);
  });
  console.log(`\n${ok} testes passaram.`); await db.close();
})().catch(async (e) => { console.error(e); await db.close(); process.exit(1); });
