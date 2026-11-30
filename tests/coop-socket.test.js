import './helpers/fakeEnv.js';

import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';

import WebSocket from 'ws';

import app from '../src/app.js';
import { closeDatabasePool } from '../src/config/database.js';
import { createCoopHub } from '../src/realtime/coopHub.js';
import { COOP_MAX_MESSAGES_PER_SECOND, COOP_MAX_PAYLOAD_BYTES } from '../src/realtime/coopMessages.js';
import { attachCoopSocket, HEARTBEAT_PING_MS, HEARTBEAT_TIMEOUT_MS } from '../src/realtime/coopSocket.js';
import { findProfileById } from '../src/repository/profileRepository.js';
import { startFakeAuthServer } from './helpers/fakeAuthServer.js';
import { createAuthUser, createTestDatabase } from './helpers/testDatabase.js';

// Co-op online de ponta a ponta: servidor HTTP e WebSocket de verdade, clientes "ws" de verdade, o Supabase Auth
// simulado e o banco em memória (como tests/runs.http.test.js). Cada teste começa com um hub de salas novo.

const PASSWORD = 'Senha-Teste-123';
const FRONTEND = 'http://localhost:5173';
const EVIL = 'http://site-malicioso.example';
const PING_MS = 40;
const TIMEOUT_MS = 500;
const WAIT_MS = 3000;

let pglite;
let db;
let server;
let coopSocket;
let baseUrl;
let wsUrl;
let authServer;
let accounts;
let skewMs;
let logs;
let openClients;

before(async () => {
  ({ pglite, db } = await createTestDatabase());
  authServer = await startFakeAuthServer();
  process.env.SUPABASE_URL = authServer.url;

  accounts = {};
  for (const [key, username] of [['ana', 'Ana'], ['beto', 'Beto'], ['caio', 'Caio']]) {
    const email = `${key}@example.com`;
    const id = await createAuthUser(db, { email, username });
    authServer.addAccount({ id, email, password: PASSWORD, confirmed: true });
    accounts[key] = { id, email, username };
  }

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  coopSocket = attachCoopSocket(server, app, { pingMs: PING_MS, timeoutMs: TIMEOUT_MS, sweepMs: 0 });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  wsUrl = `ws://127.0.0.1:${server.address().port}`;
});

after(async () => {
  coopSocket.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await authServer.close();
  await closeDatabasePool();
  await pglite.close();
});

beforeEach(() => {
  skewMs = 0;
  logs = [];
  openClients = [];
  app.locals.authContext = { repo: { findProfileById: (id) => findProfileById(id, db) } };
  app.locals.coopContext = { db };
  // O relógio do hub anda junto com o relógio real; skewMs "pula" o tempo (a chave expirar, por exemplo)
  app.locals.coopHub = createCoopHub({ now: () => Date.now() + skewMs, log: (stage, fields) => logs.push({ stage, ...fields }) });
});

afterEach(() => {
  for (const client of openClients) {
    client.ws.terminate();
  }
  delete app.locals.authContext;
  delete app.locals.coopContext;
});

// ---------- ferramentas ----------

const loginCookies = async (account) => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: FRONTEND },
    body: JSON.stringify({ email: account.email, password: PASSWORD })
  });
  assert.equal(response.status, 200);

  return response.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
};

const post = (path, { cookies, body, origin = FRONTEND } = {}) => fetch(`${baseUrl}${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(cookies ? { cookie: cookies } : {}), ...(origin ? { origin } : {}) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) })
});

const createRoom = async (cookies) => {
  const response = await post('/api/coop/rooms', { cookies });
  assert.equal(response.status, 201);

  return (await response.json()).room;
};

const joinRoom = (cookies, code) => post('/api/coop/rooms/join', { cookies, body: { code } });

// Um cliente de WebSocket que guarda o que chega e deixa esperar por uma mensagem
const wrap = (ws) => {
  const inbox = [];
  const waiters = [];
  const closed = new Promise((resolve) => {
    ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
  });

  ws.on('message', (data) => {
    const message = JSON.parse(data.toString());
    const index = waiters.findIndex((waiter) => waiter.match(message));

    if (index >= 0) {
      waiters.splice(index, 1)[0].resolve(message);
    } else {
      inbox.push(message);
    }
  });

  const client = {
    ws,
    inbox,
    closed,
    send: (message) => ws.send(JSON.stringify(message)),
    // Espera a próxima mensagem do tipo (ou a que o filtro aceitar); as anteriores ficam na caixa de entrada
    next: (type, match = () => true) => {
      const accept = (message) => message.t === type && match(message);
      const index = inbox.findIndex(accept);

      if (index >= 0) {
        return Promise.resolve(inbox.splice(index, 1)[0]);
      }

      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`esperei ${type} por ${WAIT_MS} ms; chegaram: ${JSON.stringify(inbox.map((message) => message.t))}`)), WAIT_MS);
        waiters.push({ match: accept, resolve: (message) => { clearTimeout(timer); resolve(message); } });
      });
    },
    // Garante que NADA do tipo chegou (espera um pouco)
    expectNone: async (type) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.deepEqual(inbox.filter((message) => message.t === type), [], `não devia ter chegado ${type}`);
    }
  };
  openClients.push(client);

  return client;
};

// Abre o socket e espera o "open"; recusado no upgrade rejeita com o status HTTP
const openSocket = (code, cookies, { origin = FRONTEND, path = '/api/coop/socket', autoPong = true } = {}) => new Promise((resolve, reject) => {
  const headers = { ...(cookies ? { cookie: cookies } : {}), ...(origin ? { origin } : {}) };
  const ws = new WebSocket(`${wsUrl}${path}?code=${code}`, { headers, autoPong });
  ws.once('open', () => resolve(wrap(ws)));
  ws.once('unexpected-response', (_request, response) => {
    response.resume();
    reject(Object.assign(new Error('upgrade recusado'), { statusCode: response.statusCode }));
  });
  ws.once('error', () => {});
});

const upgradeStatus = async (code, cookies, options) => {
  try {
    (await openSocket(code, cookies, options)).ws.terminate();
    return 101;
  } catch (error) {
    return error.statusCode;
  }
};

// Ana cria, Beto entra, os dois abrem o socket e escolhem o personagem. Devolve tudo para o teste.
const setupRoom = async ({ start = false } = {}) => {
  const anaCookies = await loginCookies(accounts.ana);
  const betoCookies = await loginCookies(accounts.beto);
  const room = await createRoom(anaCookies);
  const anaSocket = await openSocket(room.code, anaCookies);
  await anaSocket.next('room:update');

  assert.equal((await joinRoom(betoCookies, room.code)).status, 200);
  const betoSocket = await openSocket(room.code, betoCookies);
  await Promise.all([anaSocket.next('room:update', (m) => m.room.members.length === 2), betoSocket.next('room:update', (m) => m.room.members.length === 2)]);

  if (start) {
    anaSocket.send({ t: 'lobby:pick', characterId: 'tung-tung-sahur' });
    await anaSocket.next('room:update', (m) => m.room.members[0].characterId === 'tung-tung-sahur');
    await db.query('insert into public.character_unlocks (user_id, character_id) values ($1, $2) on conflict do nothing', [accounts.beto.id, 'tung-tung-sabor']);
    betoSocket.send({ t: 'lobby:pick', characterId: 'tung-tung-sabor' });
    await betoSocket.next('room:update', (m) => m.room.members[1].characterId === 'tung-tung-sabor');
    anaSocket.send({ t: 'lobby:start' });
    await Promise.all([anaSocket.next('game:begin'), betoSocket.next('game:begin')]);
  }

  return { room, anaCookies, betoCookies, anaSocket, betoSocket };
};

// ---------- REST ----------

describe('criar sala e entrar com a chave (REST)', () => {
  test('o host cria, o convidado entra com a chave escrita de qualquer jeito', async () => {
    const anaCookies = await loginCookies(accounts.ana);
    const betoCookies = await loginCookies(accounts.beto);

    const created = await createRoom(anaCookies);
    assert.match(created.code, /^[A-HJ-NP-Z2-9]{6}$/);
    assert.equal(created.state, 'waiting');
    assert.equal(created.slot, 0);
    assert.equal(created.maxPlayers, 2);

    const spaced = `${created.code.slice(0, 3)} ${created.code.slice(3)}`.toLowerCase();
    const response = await joinRoom(betoCookies, spaced);
    const joined = (await response.json()).room;

    assert.equal(response.status, 200);
    assert.equal(joined.code, created.code);
    assert.equal(joined.state, 'choosing');
    assert.equal(joined.slot, 1);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
  });

  test('sem sessão: 401, e de outra origem: 403', async () => {
    const response = await post('/api/coop/rooms');
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'AUTH_SESSION_MISSING');

    const cookies = await loginCookies(accounts.ana);
    const evil = await post('/api/coop/rooms', { cookies, origin: EVIL });
    assert.equal(evil.status, 403);
    assert.equal((await evil.json()).code, 'ORIGIN_NOT_ALLOWED');

    assert.equal((await post('/api/coop/rooms/join', { body: { code: 'ABCDEF' } })).status, 401);
    assert.equal((await post('/api/coop/rooms/join', { cookies, origin: EVIL, body: { code: 'ABCDEF' } })).status, 403);
  });

  test('chave errada: 404; mal formada ou ausente: 400 no formato { error, code, details? }', async () => {
    const cookies = await loginCookies(accounts.beto);

    const wrong = await joinRoom(cookies, 'ABCDEF');
    assert.equal(wrong.status, 404);
    assert.deepEqual(await wrong.json(), { error: 'Chave não encontrada.', code: 'COOP_ROOM_NOT_FOUND' });

    const malformed = await joinRoom(cookies, 'abc');
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).code, 'INVALID_COOP_CODE');

    const missing = await post('/api/coop/rooms/join', { cookies, body: {} });
    const missingJson = await missing.json();
    assert.equal(missing.status, 400);
    assert.equal(missingJson.code, 'INVALID_COOP_CODE');
    assert.equal(missingJson.details[0].field, 'code');
  });

  test('chave expirada (15 minutos sem atividade): 404, igual a uma chave que não existe', async () => {
    const room = await createRoom(await loginCookies(accounts.ana));
    skewMs = 15 * 60 * 1000 + 5000;

    const response = await joinRoom(await loginCookies(accounts.beto), room.code);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).code, 'COOP_ROOM_NOT_FOUND');
  });

  test('sala cheia: 409 COOP_ROOM_FULL', async () => {
    const { room } = await setupRoom();
    const response = await joinRoom(await loginCookies(accounts.caio), room.code);

    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'COOP_ROOM_FULL');
  });

  test('o mesmo usuário duas vezes (outra aba ou outra janela): 409 COOP_ALREADY_MEMBER', async () => {
    const anaCookies = await loginCookies(accounts.ana);
    const room = await createRoom(anaCookies);

    const response = await joinRoom(await loginCookies(accounts.ana), room.code);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'COOP_ALREADY_MEMBER');
  });

  test('11 chaves erradas seguidas: 429 com Retry-After', async () => {
    const cookies = await loginCookies(accounts.caio);

    for (let index = 0; index < 10; index += 1) {
      assert.equal((await joinRoom(cookies, 'ABCDEF')).status, 404);
    }

    const blocked = await joinRoom(cookies, 'ABCDEF');
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).code, 'COOP_TOO_MANY_ATTEMPTS');
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  });
});

// ---------- upgrade do WebSocket ----------

describe('upgrade do WebSocket: nada entra sem passar pelas conferências', () => {
  test('sem cookie: 401; token inválido: 401', async () => {
    const room = await createRoom(await loginCookies(accounts.ana));

    assert.equal(await upgradeStatus(room.code, null), 401);
    assert.equal(await upgradeStatus(room.code, 'tbott_access_token=invalido; tbott_refresh_token=invalido'), 401);
  });

  test('Origin de outro site ou ausente: 403 (Cross-Site WebSocket Hijacking)', async () => {
    const cookies = await loginCookies(accounts.ana);
    const room = await createRoom(cookies);

    assert.equal(await upgradeStatus(room.code, cookies, { origin: EVIL }), 403);
    assert.equal(await upgradeStatus(room.code, cookies, { origin: null }), 403);
    assert.equal(await upgradeStatus(room.code, cookies, { origin: FRONTEND }), 101);
  });

  test('outro caminho: 404; chave mal formada: 400', async () => {
    const cookies = await loginCookies(accounts.ana);
    const room = await createRoom(cookies);

    assert.equal(await upgradeStatus(room.code, cookies, { path: '/api/outra-coisa' }), 404);
    assert.equal(await upgradeStatus('abc', cookies), 400);
  });

  test('access token vencido: 401, e a sessão NÃO é renovada no upgrade', async () => {
    const cookies = await loginCookies(accounts.ana);
    const room = await createRoom(cookies);
    const refreshes = () => authServer.countRequests('POST /auth/v1/token?grant_type=refresh_token');
    const before = refreshes();

    authServer.expireAccessTokens();

    assert.equal(await upgradeStatus(room.code, cookies), 401);
    assert.equal(refreshes(), before, 'o upgrade não pode trocar o refresh token (a resposta 101 não entrega cookies novos)');

    // O front chama GET /api/auth/me antes de abrir o socket: ele renova, e aí o socket abre
    const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { cookie: cookies, origin: FRONTEND } });
    assert.equal(me.status, 200);
    const renewed = me.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
    assert.equal(await upgradeStatus(room.code, renewed), 101);
  });

  test('quem não é da sala abre o socket, recebe COOP_NOT_MEMBER e é fechado com 4404', async () => {
    const room = await createRoom(await loginCookies(accounts.ana));
    const stranger = await openSocket(room.code, await loginCookies(accounts.caio));

    assert.equal((await stranger.next('error')).code, 'COOP_NOT_MEMBER');
    assert.equal((await stranger.closed).code, 4404);
  });
});

// ---------- sala de espera e partida ----------

describe('sala de espera, início da partida e relay nos dois sentidos', () => {
  test('o host é avisado por socket quando o convidado entra; cada um vê só nome, vaga e personagem', async () => {
    const anaCookies = await loginCookies(accounts.ana);
    const room = await createRoom(anaCookies);
    const anaSocket = await openSocket(room.code, anaCookies);
    const first = await anaSocket.next('room:update');

    assert.equal(first.room.state, 'waiting');
    assert.deepEqual(first.room.you, { slot: 0, isHost: true });

    await joinRoom(await loginCookies(accounts.beto), room.code);
    const second = await anaSocket.next('room:update', (message) => message.room.members.length === 2);

    assert.equal(second.room.state, 'choosing');
    assert.deepEqual(second.room.members.map((member) => member.username), ['Ana', 'Beto']);
    const text = JSON.stringify(second);
    for (const account of Object.values(accounts)) {
      assert.ok(!text.includes(account.id) && !text.includes(account.email), 'a sala não pode mostrar id nem e-mail');
    }
  });

  test('personagem bloqueado é recusado pelo servidor; liberado, entra', async () => {
    const { anaSocket, betoSocket } = await setupRoom();

    betoSocket.send({ t: 'lobby:pick', characterId: 'tung-tung-god' });
    assert.equal((await betoSocket.next('error')).code, 'COOP_CHARACTER_LOCKED');

    betoSocket.send({ t: 'lobby:pick', characterId: 'nao-existe' });
    assert.equal((await betoSocket.next('error')).code, 'COOP_CHARACTER_LOCKED');

    betoSocket.send({ t: 'lobby:pick', characterId: 'tung-tung-sahur' });
    const update = await anaSocket.next('room:update', (message) => message.room.members[1].characterId === 'tung-tung-sahur');
    assert.equal(update.room.members[1].username, 'Beto');
  });

  test('só o host começa, e só com os dois com personagem', async () => {
    const { anaSocket, betoSocket } = await setupRoom();

    betoSocket.send({ t: 'lobby:start' });
    assert.equal((await betoSocket.next('error')).code, 'COOP_NOT_HOST');

    anaSocket.send({ t: 'lobby:start' });
    assert.equal((await anaSocket.next('error')).code, 'COOP_NOT_READY');
  });

  test('começar: os dois recebem game:begin; o relay funciona nos dois sentidos', async () => {
    const { anaSocket, betoSocket } = await setupRoom({ start: true });

    // host -> convidado
    const init = { t: 'game:init', fixed: '{"seed":1}', floor: '{"rooms":[]}', state: '{"roomId":"2-2"}', elapsedMs: 0 };
    anaSocket.send(init);
    assert.deepEqual(await betoSocket.next('game:init'), init);

    anaSocket.send({ t: 'game:state', tick: 7, elapsedMs: 233, state: '{"health":6}', floor: null, ack: 4, events: [{ sound: 'golpe' }] });
    assert.deepEqual(await betoSocket.next('game:state'), {
      t: 'game:state', tick: 7, elapsedMs: 233, state: '{"health":6}', floor: null, ack: 4, events: [{ sound: 'golpe' }]
    });

    // convidado -> host: o servidor acrescenta o slot de quem mandou
    betoSocket.send({ t: 'game:input', seq: 3, movement: { x: 1, y: -0.5 }, attackDirection: 'left' });
    assert.deepEqual(await anaSocket.next('game:input'), {
      t: 'game:input', seq: 3, movement: { x: 1, y: -0.5 }, attackDirection: 'left', slot: 1
    });
  });

  test('o servidor não confia no corpo: slot e campos extras mandados pelo convidado são ignorados', async () => {
    const { anaSocket, betoSocket } = await setupRoom({ start: true });

    betoSocket.send({ t: 'game:input', seq: 1, movement: { x: 0, y: 0 }, attackDirection: null, slot: 0, userId: accounts.ana.id });
    const received = await anaSocket.next('game:input');

    assert.equal(received.slot, 1);
    assert.ok(!('userId' in received));
  });

  test('a ferramenta de teste do F3 (debug) vai do convidado ao host; valor desconhecido é recusado', async () => {
    const { anaSocket, betoSocket } = await setupRoom({ start: true });

    betoSocket.send({ t: 'game:input', seq: 1, movement: { x: 0, y: 0 }, attackDirection: null, debug: 'item' });
    assert.deepEqual(await anaSocket.next('game:input'), {
      t: 'game:input', seq: 1, movement: { x: 0, y: 0 }, attackDirection: null, debug: 'item', slot: 1
    });

    betoSocket.send({ t: 'game:input', seq: 2, movement: { x: 0, y: 0 }, attackDirection: null, debug: 'apagar-tudo' });
    assert.equal((await betoSocket.next('error')).code, 'INVALID_COOP_MESSAGE');
  });

  test('papéis: o convidado não manda estado e o host não manda teclas', async () => {
    const { anaSocket, betoSocket } = await setupRoom({ start: true });

    betoSocket.send({ t: 'game:state', tick: 1, elapsedMs: 1, state: '{}' });
    assert.equal((await betoSocket.next('error')).code, 'COOP_NOT_HOST');

    anaSocket.send({ t: 'game:input', seq: 1, movement: { x: 0, y: 0 }, attackDirection: null });
    assert.equal((await anaSocket.next('error')).code, 'COOP_NOT_GUEST');

    await anaSocket.expectNone('game:input');
    await betoSocket.expectNone('game:state');
  });

  test('mensagens inválidas viram erro, sem derrubar a conexão', async () => {
    const { anaSocket, betoSocket } = await setupRoom({ start: true });

    anaSocket.ws.send('isto não é json');
    assert.equal((await anaSocket.next('error')).code, 'INVALID_COOP_MESSAGE');

    betoSocket.send({ t: 'game:input', seq: 1, movement: { x: 5, y: 0 }, attackDirection: null });
    assert.equal((await betoSocket.next('error')).code, 'INVALID_COOP_MESSAGE');

    anaSocket.send({ t: 'comando-que-nao-existe' });
    assert.equal((await anaSocket.next('error')).code, 'INVALID_COOP_MESSAGE');

    // A conexão continua boa
    anaSocket.send({ t: 'game:state', tick: 1, elapsedMs: 1, state: '{}' });
    assert.equal((await betoSocket.next('game:state')).tick, 1);
  });

  test('o host termina a partida: o convidado recebe o resultado e a sala fecha', async () => {
    const { anaSocket, betoSocket } = await setupRoom({ start: true });

    anaSocket.send({ t: 'game:end', result: 'victory', elapsedMs: 612345 });
    assert.deepEqual(await betoSocket.next('game:end'), { t: 'game:end', result: 'victory', elapsedMs: 612345 });
    assert.equal((await betoSocket.next('room:closed')).reason, 'finished');
    assert.equal((await betoSocket.closed).code, 4000);
  });
});

// ---------- saída e promoção ----------

describe('saída durante a partida', () => {
  test('o host derrubado (aba fechada): o convidado recebe a promoção e a sala fecha', async () => {
    const { anaSocket, betoSocket } = await setupRoom({ start: true });

    anaSocket.ws.terminate(); // como fechar a aba: sem aviso nenhum

    assert.deepEqual(await betoSocket.next('room:member_left'), { t: 'room:member_left', slot: 0, newHostSlot: 1 });
    assert.equal((await betoSocket.next('room:closed')).reason, 'alone');
    assert.equal((await betoSocket.closed).code, 4000);
  });

  test('o convidado derrubado: o host é avisado e continua host', async () => {
    const { anaSocket, betoSocket } = await setupRoom({ start: true });

    betoSocket.ws.terminate();

    assert.deepEqual(await anaSocket.next('room:member_left'), { t: 'room:member_left', slot: 1, newHostSlot: 0 });
    assert.equal((await anaSocket.next('room:closed')).reason, 'alone');
  });

  test('sair da partida (room:leave) vale o mesmo que fechar a aba', async () => {
    const { anaSocket, betoSocket } = await setupRoom({ start: true });

    betoSocket.send({ t: 'room:leave' });

    assert.deepEqual(await anaSocket.next('room:member_left'), { t: 'room:member_left', slot: 1, newHostSlot: 0 });
    assert.equal((await betoSocket.closed).code, 1000);
  });

  test('quem saiu é recusado ao tentar voltar: pelo socket (4409) e pela chave (409)', async () => {
    const { room, anaCookies, betoCookies, anaSocket, betoSocket } = await setupRoom({ start: true });

    anaSocket.ws.terminate();
    await betoSocket.next('room:closed');

    // O host que saiu tenta reabrir o socket da mesma sala
    const again = await openSocket(room.code, anaCookies);
    assert.equal((await again.next('error')).code, 'COOP_ROOM_STARTED');
    assert.equal((await again.closed).code, 4409);

    // ... e tenta entrar de novo pela chave
    const join = await joinRoom(anaCookies, room.code);
    assert.equal(join.status, 409);
    assert.equal((await join.json()).code, 'COOP_ROOM_STARTED');

    // Quem ficou também não tem mais a sala (ela fechou), mas a chave não aceita ninguém novo
    assert.equal((await joinRoom(await loginCookies(accounts.caio), room.code)).status, 404);
    assert.ok(betoCookies);
  });

  test('antes da partida: o convidado sai e a chave volta a valer; o host sai e a sala fecha', async () => {
    const { room, anaSocket, betoSocket } = await setupRoom();

    betoSocket.send({ t: 'room:leave' });
    const waiting = await anaSocket.next('room:update', (message) => message.room.members.length === 1);
    assert.equal(waiting.room.state, 'waiting');

    // Caio ocupa a vaga que ficou livre e abre o socket; aí o host sai
    const caioCookies = await loginCookies(accounts.caio);
    assert.equal((await joinRoom(caioCookies, room.code)).status, 200);
    const caioSocket = await openSocket(room.code, caioCookies);
    await caioSocket.next('room:update', (message) => message.room.members.length === 2);

    anaSocket.ws.terminate();
    assert.equal((await caioSocket.next('room:closed')).reason, 'host_left');
    assert.equal((await caioSocket.closed).code, 4000);
  });

  test('uma segunda conexão do mesmo jogador substitui a primeira sem tirá-lo da sala', async () => {
    const { room, anaCookies, anaSocket, betoSocket } = await setupRoom();

    const second = await openSocket(room.code, anaCookies);
    assert.equal((await anaSocket.closed).code, 4001);

    const update = await second.next('room:update');
    assert.equal(update.room.members.length, 2);
    await betoSocket.expectNone('room:closed');
  });

  test('o socket da sala ANTIGA que fecha depois de o jogador criar outra sala não derruba a sala nova', async () => {
    const anaCookies = await loginCookies(accounts.ana);
    const oldRoom = await createRoom(anaCookies);
    const oldSocket = await openSocket(oldRoom.code, anaCookies);
    await oldSocket.next('room:update');

    // Criar outra sala fecha a antiga no servidor, mas o socket antigo continua aberto até o navegador fechá-lo
    const newRoom = await createRoom(anaCookies);
    oldSocket.ws.close(1000, 'left');
    await oldSocket.closed;
    await new Promise((resolve) => setTimeout(resolve, 150));

    const store = app.locals.coopHub.service.store;
    assert.equal(store.get(newRoom.code).state, 'waiting', 'a sala nova tem de continuar aberta');
    assert.equal(store.getRoomOf(accounts.ana.id)?.code, newRoom.code, 'e a Ana continua nela');

    const newSocket = await openSocket(newRoom.code, anaCookies);
    assert.equal((await newSocket.next('room:update')).room.code, newRoom.code);
  });
});

// ---------- heartbeat e limites ----------

describe('heartbeat e limites', () => {
  test('os padrões: ping a cada 5 s e queda depois de 10 s', () => {
    assert.equal(HEARTBEAT_PING_MS, 5000);
    assert.equal(HEARTBEAT_TIMEOUT_MS, 10000);
  });

  test('quem não responde ao ping é derrubado, e o outro jogador é avisado', async () => {
    const anaCookies = await loginCookies(accounts.ana);
    const betoCookies = await loginCookies(accounts.beto);
    const room = await createRoom(anaCookies);
    const anaSocket = await openSocket(room.code, anaCookies);
    await joinRoom(betoCookies, room.code);
    // O convidado "congela": a biblioteca não responde aos pings, como um Wi-Fi que caiu sem fechar a conexão
    const betoSocket = await openSocket(room.code, betoCookies, { autoPong: false });
    await anaSocket.next('room:update', (message) => message.room.members.length === 2);

    anaSocket.send({ t: 'lobby:pick', characterId: 'tung-tung-sahur' });
    betoSocket.send({ t: 'lobby:pick', characterId: 'tung-tung-sahur' });
    await anaSocket.next('room:update', (message) => message.room.members.every((member) => member.characterId === 'tung-tung-sahur'));
    anaSocket.send({ t: 'lobby:start' });
    await anaSocket.next('game:begin');

    const startedAt = Date.now();
    assert.deepEqual(await anaSocket.next('room:member_left'), { t: 'room:member_left', slot: 1, newHostSlot: 0 });
    const elapsed = Date.now() - startedAt;

    assert.ok(elapsed >= TIMEOUT_MS - PING_MS - 100 && elapsed < TIMEOUT_MS + 6 * PING_MS + 500, `caiu em ${elapsed} ms`);
    assert.ok(logs.some((entry) => entry.stage === 'heartbeat_timeout'));
  });

  test('quem responde ao ping não cai, mesmo parado por mais que o tempo limite', async () => {
    const { anaSocket, betoSocket } = await setupRoom();

    await new Promise((resolve) => setTimeout(resolve, TIMEOUT_MS * 2));

    await anaSocket.expectNone('room:member_left');
    assert.equal(anaSocket.ws.readyState, WebSocket.OPEN);
    assert.equal(betoSocket.ws.readyState, WebSocket.OPEN);
  });

  test('mensagem acima de 64 KB fecha a conexão (1009)', async () => {
    const { anaSocket } = await setupRoom({ start: true });

    anaSocket.ws.send('x'.repeat(COOP_MAX_PAYLOAD_BYTES + 1));
    assert.equal((await anaSocket.closed).code, 1009);
  });

  test('mensagem binária fecha a conexão (1003)', async () => {
    const { anaSocket } = await setupRoom();

    anaSocket.ws.send(Buffer.from([1, 2, 3]));
    assert.equal((await anaSocket.closed).code, 1003);
  });

  test('mais de 60 mensagens por segundo fecha a conexão (4429)', async () => {
    const { anaSocket } = await setupRoom({ start: true });

    for (let index = 0; index <= COOP_MAX_MESSAGES_PER_SECOND + 5; index += 1) {
      anaSocket.send({ t: 'game:state', tick: index, elapsedMs: index, state: '{}' });
    }

    assert.equal((await anaSocket.closed).code, 4429);
  });
});

// ---------- log ----------

describe('log das salas no servidor', () => {
  test('registra os eventos e nunca token, cookie, chave da sala, e-mail ou id de jogador', async () => {
    const { room, anaCookies, betoCookies, anaSocket, betoSocket } = await setupRoom({ start: true });
    anaSocket.send({ t: 'game:state', tick: 1, elapsedMs: 1, state: '{}' });
    await betoSocket.next('game:state');
    anaSocket.ws.terminate();
    await betoSocket.next('room:closed');
    await joinRoom(await loginCookies(accounts.caio), 'ABCDEF'); // chave errada
    await upgradeStatus(room.code, null); // sem cookie

    const stages = logs.map((entry) => entry.stage);
    for (const expected of ['room_created', 'member_joined', 'socket_connected', 'character_picked', 'game_started', 'member_left', 'room_closed', 'join_rejected', 'socket_rejected']) {
      assert.ok(stages.includes(expected), `faltou o evento ${expected} no log (${stages.join(', ')})`);
    }

    const text = JSON.stringify(logs);
    const secrets = [
      room.code,
      ...Object.values(accounts).flatMap((account) => [account.id, account.email, account.username]),
      ...[anaCookies, betoCookies].flatMap((cookies) => cookies.split('; ').flatMap((pair) => [pair, pair.split('=')[1]])),
      'tbott_access_token',
      'tbott_refresh_token',
      ...authServer.issuedTokens
    ];

    for (const secret of secrets) {
      assert.ok(!text.includes(secret), `o log vazou "${String(secret).slice(0, 12)}..."`);
    }
  });
});
