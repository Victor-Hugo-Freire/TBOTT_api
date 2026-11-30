import './helpers/fakeEnv.js';

import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import {
  CLOSED_ROOM_KEEP_MS,
  CONNECT_GRACE_MS,
  COOP_CODE_ALPHABET,
  COOP_CODE_LENGTH,
  createCoopRoomService,
  isValidCoopCode,
  JOIN_FAILURES_MAX,
  JOIN_FAILURES_WINDOW_MS,
  MAX_OPEN_ROOMS,
  normalizeCoopCode,
  PLAYING_IDLE_TTL_MS,
  ROOM_IDLE_TTL_MS
} from '../src/service/coopRoomService.js';

// Máquina de estados das salas do co-op (src/service/coopRoomService.js): sem rede, com relógio controlado.

const ana = { id: 'user-ana', username: 'Ana' };
const beto = { id: 'user-beto', username: 'Beto' };
const caio = { id: 'user-caio', username: 'Caio' };

let clock;
let logs;
let service;

const typesOf = (effects) => effects.map((effect) => `${effect.userId}:${effect.message.t}`);
const messageFor = (effects, userId, type) => effects.find((effect) => effect.userId === userId && effect.message.t === type)?.message;

// Ana cria a sala e Beto entra; os dois abrem o socket
const roomWithTwo = () => {
  const { room } = service.createRoom(ana);
  service.joinRoom(beto, room.code);
  service.connect(ana.id, room.code);
  service.connect(beto.id, room.code);

  return room.code;
};

const startedRoom = () => {
  const code = roomWithTwo();
  service.pick(ana.id, 'tung-tung-sahur');
  service.pick(beto.id, 'tung-tung-sabor');
  service.start(ana.id);

  return code;
};

const errorOf = (callback) => {
  try {
    callback();
  } catch (error) {
    return error;
  }
  assert.fail('devia ter lançado um erro');
};

beforeEach(() => {
  clock = { time: 1_700_000_000_000 };
  logs = [];
  service = createCoopRoomService({
    now: () => clock.time,
    log: (stage, fields) => logs.push({ stage, ...fields })
  });
});

describe('chave da sala', () => {
  test('tem 6 caracteres do alfabeto sem I, O, 0 e 1', () => {
    assert.equal(COOP_CODE_LENGTH, 6);
    assert.ok(!/[IO01]/.test(COOP_CODE_ALPHABET));
    assert.equal(new Set(COOP_CODE_ALPHABET).size, 32);

    for (let index = 0; index < 50; index += 1) {
      const { room } = createCoopRoomService().createRoom({ id: `u${index}`, username: 'Ana' });
      assert.match(room.code, /^[A-HJ-NP-Z2-9]{6}$/);
    }
  });

  test('cada sala aberta tem uma chave diferente', () => {
    const codes = new Set();

    for (let index = 0; index < 150; index += 1) {
      codes.add(service.createRoom({ id: `user-${index}`, username: `J${index}` }).room.code);
    }

    assert.equal(codes.size, 150);
  });

  test('não repete uma chave que já existe: sorteia outra', () => {
    const draws = [...'AAAAAA', ...'AAAAAA', ...'BBBBBB'].map((char) => COOP_CODE_ALPHABET.indexOf(char));
    const fixed = createCoopRoomService({ pickIndex: () => draws.shift() });

    assert.equal(fixed.createRoom(ana).room.code, 'AAAAAA');
    assert.equal(fixed.createRoom(beto).room.code, 'BBBBBB');
  });

  test('aceita minúsculas, espaço e hífen, e confere o formato', () => {
    assert.equal(normalizeCoopCode('k7q m4p'), 'K7QM4P');
    assert.equal(normalizeCoopCode(' k7q-m4p '), 'K7QM4P');
    assert.equal(normalizeCoopCode(null), '');
    assert.ok(isValidCoopCode('K7QM4P'));
    assert.ok(!isValidCoopCode('K7QM4I'), 'I não existe no alfabeto');
    assert.ok(!isValidCoopCode('K7QM4'));
    assert.ok(!isValidCoopCode('K7QM4PP'));
  });
});

describe('criar e entrar', () => {
  test('criar: sala em espera, o host na vaga 0, validade de 15 minutos', () => {
    const { room } = service.createRoom(ana);

    assert.equal(room.state, 'waiting');
    assert.equal(room.slot, 0);
    assert.equal(room.maxPlayers, 2);
    assert.equal(room.expiresAt, new Date(clock.time + ROOM_IDLE_TTL_MS).toISOString());
  });

  test('entrar: a sala passa a escolher, o convidado fica na vaga 1 e o host é avisado', () => {
    const { room: created } = service.createRoom(ana);
    const { room, effects } = service.joinRoom(beto, created.code);

    assert.equal(room.state, 'choosing');
    assert.equal(room.slot, 1);
    assert.deepEqual(typesOf(effects), ['user-ana:room:update', 'user-beto:room:update']);

    const update = messageFor(effects, ana.id, 'room:update').room;
    assert.deepEqual(update.members.map((member) => member.username), ['Ana', 'Beto']);
    assert.deepEqual(update.you, { slot: 0, isHost: true });
    assert.deepEqual(messageFor(effects, beto.id, 'room:update').room.you, { slot: 1, isHost: false });
  });

  test('as mensagens da sala nunca levam o id dos jogadores', () => {
    const { room } = service.createRoom(ana);
    const { effects } = service.joinRoom(beto, room.code);
    const text = JSON.stringify(effects.map((effect) => effect.message));

    assert.ok(!text.includes('user-ana') && !text.includes('user-beto'));
  });

  test('chave que não existe: 404 COOP_ROOM_NOT_FOUND', () => {
    const error = errorOf(() => service.joinRoom(beto, 'ABCDEF'));

    assert.equal(error.statusCode, 404);
    assert.equal(error.code, 'COOP_ROOM_NOT_FOUND');
  });

  test('chave mal formada: 400 INVALID_COOP_CODE, e não conta como tentativa', () => {
    for (let index = 0; index < JOIN_FAILURES_MAX + 2; index += 1) {
      const error = errorOf(() => service.joinRoom(beto, 'abc'));
      assert.equal(error.code, 'INVALID_COOP_CODE');
    }

    const { room } = service.createRoom(ana);
    assert.equal(service.joinRoom(beto, room.code).room.state, 'choosing');
  });

  test('sala cheia: 409 COOP_ROOM_FULL', () => {
    const code = roomWithTwo();
    const error = errorOf(() => service.joinRoom(caio, code));

    assert.equal(error.statusCode, 409);
    assert.equal(error.code, 'COOP_ROOM_FULL');
  });

  test('o mesmo jogador duas vezes: 409 COOP_ALREADY_MEMBER (host ou convidado)', () => {
    const code = roomWithTwo();

    assert.equal(errorOf(() => service.joinRoom(ana, code)).code, 'COOP_ALREADY_MEMBER');
    assert.equal(errorOf(() => service.joinRoom(beto, code)).code, 'COOP_ALREADY_MEMBER');
  });

  test('partida em andamento: 409 COOP_ROOM_STARTED, e o jogador que já joga não cria nem entra em outra', () => {
    const code = startedRoom();

    assert.equal(errorOf(() => service.joinRoom(caio, code)).code, 'COOP_ROOM_STARTED');
    assert.equal(errorOf(() => service.createRoom(ana)).code, 'COOP_ALREADY_PLAYING');

    const other = service.createRoom(caio).room;
    assert.equal(errorOf(() => service.joinRoom(beto, other.code)).code, 'COOP_ALREADY_PLAYING');
  });

  test('criar uma sala nova fecha a sala em que o jogador esperava, e avisa quem estava nela', () => {
    const code = roomWithTwo();
    const { room, effects } = service.createRoom(ana);

    assert.notEqual(room.code, code);
    assert.deepEqual(typesOf(effects), ['user-beto:room:closed']);
    assert.equal(effects[0].message.reason, 'host_left');
    assert.equal(effects[0].close.code, 4000);
    assert.equal(errorOf(() => service.joinRoom(caio, code)).code, 'COOP_ROOM_NOT_FOUND');
  });

  test('limite de salas abertas: 503 COOP_UNAVAILABLE (as fechadas não contam)', () => {
    for (let index = 0; index < MAX_OPEN_ROOMS; index += 1) {
      service.createRoom({ id: `user-${index}`, username: 'J' });
    }

    const error = errorOf(() => service.createRoom(caio));
    assert.equal(error.statusCode, 503);
    assert.equal(error.code, 'COOP_UNAVAILABLE');

    service.leave('user-0'); // o host sai: a sala fecha e libera a vaga
    assert.equal(service.createRoom(caio).room.state, 'waiting');
  });
});

describe('proteção contra chute de chave', () => {
  test('10 chaves erradas em 10 minutos bloqueiam o jogador (429 com Retry-After), e só ele', () => {
    const { room } = service.createRoom(ana);

    for (let index = 0; index < JOIN_FAILURES_MAX; index += 1) {
      assert.equal(errorOf(() => service.joinRoom(beto, 'ABCDEF')).code, 'COOP_ROOM_NOT_FOUND');
      clock.time += 1000;
    }

    // Até a chave certa é recusada enquanto o bloqueio dura
    const blocked = errorOf(() => service.joinRoom(beto, room.code));
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.code, 'COOP_TOO_MANY_ATTEMPTS');
    assert.ok(blocked.retryAfterSeconds > 0 && blocked.retryAfterSeconds <= JOIN_FAILURES_WINDOW_MS / 1000);

    // Outro jogador não é afetado
    assert.equal(service.joinRoom(caio, room.code).room.state, 'choosing');
  });

  test('passada a janela de 10 minutos, o jogador volta a poder tentar', () => {
    const { room } = service.createRoom(ana);

    for (let index = 0; index < JOIN_FAILURES_MAX; index += 1) {
      errorOf(() => service.joinRoom(beto, 'ABCDEF'));
    }
    assert.equal(errorOf(() => service.joinRoom(beto, room.code)).code, 'COOP_TOO_MANY_ATTEMPTS');

    clock.time += JOIN_FAILURES_WINDOW_MS + 1000;
    assert.equal(service.joinRoom(beto, room.code).room.state, 'choosing');
  });

  test('sala cheia e partida começada também contam como tentativa', () => {
    const code = roomWithTwo();

    for (let index = 0; index < JOIN_FAILURES_MAX; index += 1) {
      assert.equal(errorOf(() => service.joinRoom(caio, code)).code, 'COOP_ROOM_FULL');
    }

    assert.equal(errorOf(() => service.joinRoom(caio, code)).code, 'COOP_TOO_MANY_ATTEMPTS');
  });
});

describe('validade e limpeza', () => {
  test('chave expirada (15 min sem atividade): 404, e o sweep fecha a sala avisando quem estava nela', () => {
    const { room } = service.createRoom(ana);
    service.connect(ana.id, room.code);

    clock.time += ROOM_IDLE_TTL_MS + 1000;
    assert.equal(errorOf(() => service.joinRoom(beto, room.code)).code, 'COOP_ROOM_NOT_FOUND');

    const { effects } = service.sweep();
    assert.deepEqual(typesOf(effects), ['user-ana:room:closed']);
    assert.equal(effects[0].message.reason, 'expired');
  });

  test('a atividade (escolher personagem) renova a validade', () => {
    const code = roomWithTwo();
    clock.time += ROOM_IDLE_TTL_MS - 1000;
    service.pick(ana.id, 'tung-tung-sahur');
    clock.time += ROOM_IDLE_TTL_MS - 1000;

    assert.deepEqual(service.sweep().effects, []);
    assert.equal(service.store.get(code).state, 'choosing');
  });

  test('quem entra pelo REST e não abre o socket em 30 s sai da sala, e a chave volta a valer', () => {
    const { room } = service.createRoom(ana);
    service.connect(ana.id, room.code);
    service.joinRoom(beto, room.code);

    clock.time += CONNECT_GRACE_MS + 1000;
    const { effects } = service.sweep();

    assert.equal(service.store.get(room.code).state, 'waiting');
    assert.deepEqual(typesOf(effects), ['user-ana:room:update']);
    assert.equal(service.joinRoom(caio, room.code).room.state, 'choosing');
  });

  test('host que cria a sala e não abre o socket em 30 s: a sala fecha', () => {
    const { room } = service.createRoom(ana);

    clock.time += CONNECT_GRACE_MS + 1000;
    service.sweep();

    assert.equal(service.store.get(room.code).state, 'closed');
    assert.equal(errorOf(() => service.joinRoom(beto, room.code)).code, 'COOP_ROOM_NOT_FOUND');
  });

  test('partida sem nenhuma mensagem do host por 2 minutos é encerrada', () => {
    const code = startedRoom();

    clock.time += PLAYING_IDLE_TTL_MS - 1000;
    service.relay(ana.id, 'game:state');
    clock.time += PLAYING_IDLE_TTL_MS - 1000;
    assert.deepEqual(service.sweep().effects, []);

    clock.time += 2000;
    const { effects } = service.sweep();
    assert.deepEqual(typesOf(effects).sort(), ['user-ana:room:closed', 'user-beto:room:closed']);
    assert.equal(service.store.get(code).closeReason, 'expired');
  });

  test('sala fechada some depois de um tempo', () => {
    const { room } = service.createRoom(ana);
    service.leave(ana.id);
    assert.equal(service.store.has(room.code), true);

    clock.time += CLOSED_ROOM_KEEP_MS + 1000;
    service.sweep();
    assert.equal(service.store.has(room.code), false);
  });
});

describe('antes da partida', () => {
  test('o convidado sai: a sala volta a esperar e a chave volta a valer', () => {
    const code = roomWithTwo();
    const { effects } = service.leave(beto.id);

    assert.deepEqual(typesOf(effects), ['user-ana:room:update']);
    assert.equal(messageFor(effects, ana.id, 'room:update').room.state, 'waiting');
    assert.equal(service.joinRoom(caio, code).room.slot, 1);
  });

  test('o host sai: a sala fecha e o convidado é avisado', () => {
    const code = roomWithTwo();
    const { effects } = service.leave(ana.id);

    assert.deepEqual(typesOf(effects), ['user-beto:room:closed']);
    assert.equal(effects[0].message.reason, 'host_left');
    assert.equal(service.store.get(code).state, 'closed');
  });

  test('escolher personagem avisa os dois, e só vale antes de começar', () => {
    const code = roomWithTwo();
    const { effects } = service.pick(beto.id, 'tung-tung-sabor');
    const members = messageFor(effects, ana.id, 'room:update').room.members;

    assert.equal(members.find((member) => member.username === 'Beto').characterId, 'tung-tung-sabor');
    assert.equal(members.find((member) => member.username === 'Ana').characterId, null);

    service.pick(ana.id, 'tung-tung-sahur');
    service.start(ana.id);
    assert.equal(errorOf(() => service.pick(ana.id, 'tung-tung-god')).code, 'COOP_WRONG_STATE');
    assert.equal(service.store.get(code).state, 'playing');
  });

  test('começar: só o host, com os dois na sala, conectados e com personagem', () => {
    const { room } = service.createRoom(ana);
    service.connect(ana.id, room.code);
    service.pick(ana.id, 'tung-tung-sahur');
    assert.equal(errorOf(() => service.start(ana.id)).code, 'COOP_NOT_READY', 'sozinho');

    service.joinRoom(beto, room.code);
    assert.equal(errorOf(() => service.start(ana.id)).code, 'COOP_NOT_READY', 'convidado sem socket nem personagem');

    service.connect(beto.id, room.code);
    assert.equal(errorOf(() => service.start(ana.id)).code, 'COOP_NOT_READY', 'convidado sem personagem');

    service.pick(beto.id, 'tung-tung-sabor');
    assert.equal(errorOf(() => service.start(beto.id)).code, 'COOP_NOT_HOST');

    const { effects } = service.start(ana.id);
    assert.deepEqual(typesOf(effects), ['user-ana:game:begin', 'user-beto:game:begin']);
    assert.deepEqual(effects[0].message, {
      t: 'game:begin',
      hostSlot: 0,
      players: [
        { slot: 0, username: 'Ana', characterId: 'tung-tung-sahur' },
        { slot: 1, username: 'Beto', characterId: 'tung-tung-sabor' }
      ]
    });
  });

  test('o socket só abre para quem é da sala', () => {
    const { room } = service.createRoom(ana);

    assert.equal(errorOf(() => service.connect(beto.id, room.code)).code, 'COOP_NOT_MEMBER');
    assert.equal(errorOf(() => service.connect(ana.id, 'ZZZZZZ')).code, 'COOP_NOT_MEMBER');
    assert.ok(service.connect(ana.id, room.code).effects.length > 0);
  });
});

describe('durante a partida', () => {
  test('relay: game:state e game:end só do host, game:input só do convidado, e só com a partida em andamento', () => {
    const code = roomWithTwo();
    assert.equal(errorOf(() => service.relay(ana.id, 'game:state')).code, 'COOP_WRONG_STATE');

    service.pick(ana.id, 'tung-tung-sahur');
    service.pick(beto.id, 'tung-tung-sabor');
    service.start(ana.id);

    assert.deepEqual(service.relay(ana.id, 'game:state'), { slot: 0, targets: [beto.id] });
    assert.deepEqual(service.relay(beto.id, 'game:input'), { slot: 1, targets: [ana.id] });
    assert.equal(errorOf(() => service.relay(beto.id, 'game:state')).code, 'COOP_NOT_HOST');
    assert.equal(errorOf(() => service.relay(beto.id, 'game:init')).code, 'COOP_NOT_HOST');
    assert.equal(errorOf(() => service.relay(ana.id, 'game:input')).code, 'COOP_NOT_GUEST');
    assert.equal(errorOf(() => service.relay(caio.id, 'game:state')).code, 'COOP_NOT_MEMBER');
    assert.equal(service.store.get(code).state, 'playing');
  });

  test('o convidado sai: o host é avisado, a sala fecha e quem saiu não volta', () => {
    const code = startedRoom();
    const { effects } = service.leave(beto.id);

    assert.deepEqual(typesOf(effects), ['user-ana:room:member_left', 'user-ana:room:closed']);
    assert.deepEqual(effects[0].message, { t: 'room:member_left', slot: 1, newHostSlot: 0 });
    assert.equal(effects[1].message.reason, 'alone');
    assert.equal(effects[1].close.code, 4000);

    const joinError = errorOf(() => service.joinRoom(beto, code));
    assert.equal(joinError.statusCode, 409);
    assert.equal(joinError.code, 'COOP_ROOM_STARTED');
    assert.equal(errorOf(() => service.connect(beto.id, code)).code, 'COOP_ROOM_STARTED');
    // Quem nunca esteve na partida não distingue uma sala fechada de uma chave que não existe
    assert.equal(errorOf(() => service.joinRoom(caio, code)).code, 'COOP_ROOM_NOT_FOUND');
  });

  test('o host sai: o convidado recebe a vaga que saiu e a promoção a host', () => {
    const code = startedRoom();
    const { effects } = service.leave(ana.id);

    assert.deepEqual(typesOf(effects), ['user-beto:room:member_left', 'user-beto:room:closed']);
    assert.deepEqual(effects[0].message, { t: 'room:member_left', slot: 0, newHostSlot: 1 });
    assert.equal(service.store.get(code).hostSlot, 1);
    assert.equal(errorOf(() => service.connect(ana.id, code)).code, 'COOP_ROOM_STARTED', 'o host que saiu não volta');
  });

  test('quem saiu pode criar outra sala; a antiga continua recusando ele', () => {
    const code = startedRoom();
    service.leave(beto.id);

    assert.equal(service.createRoom(beto).room.state, 'waiting');
    assert.equal(errorOf(() => service.joinRoom(beto, code)).code, 'COOP_ROOM_STARTED');
  });

  test('os dois saem: sala encerrada como abandonada, sem mensagem para ninguém', () => {
    const code = startedRoom();
    service.leave(beto.id);

    assert.deepEqual(service.leave(ana.id).effects, []);
    assert.equal(service.store.get(code).closeReason, 'alone');
  });

  test('game:end do host: o convidado recebe o resultado e a sala fecha', () => {
    const code = startedRoom();
    const end = { t: 'game:end', result: 'victory', elapsedMs: 600000 };

    assert.equal(errorOf(() => service.finish(beto.id, end)).code, 'COOP_NOT_HOST');

    const { effects } = service.finish(ana.id, end);
    assert.deepEqual(effects[0], { userId: beto.id, message: end });
    assert.deepEqual(typesOf(effects).slice(1).sort(), ['user-ana:room:closed', 'user-beto:room:closed']);
    assert.equal(service.store.get(code).closeReason, 'finished');
  });
});

describe('log das salas', () => {
  test('registra os eventos sem a chave, sem id de jogador e sem nome de usuário', () => {
    const { room } = service.createRoom(ana);
    service.joinRoom(beto, room.code);
    errorOf(() => service.joinRoom(caio, 'ABCDEF'));
    service.connect(ana.id, room.code);
    service.connect(beto.id, room.code);
    service.pick(ana.id, 'tung-tung-sahur');
    service.pick(beto.id, 'tung-tung-sabor');
    service.start(ana.id);
    service.leave(ana.id);

    assert.deepEqual(
      logs.map((entry) => entry.stage),
      ['room_created', 'member_joined', 'join_rejected', 'socket_connected', 'socket_connected', 'character_picked', 'character_picked', 'game_started', 'member_left', 'room_closed']
    );

    const text = JSON.stringify(logs);
    for (const secret of [room.code, ana.id, beto.id, caio.id, 'Ana', 'Beto']) {
      assert.ok(!text.includes(secret), `o log vazou "${secret}"`);
    }
  });
});
