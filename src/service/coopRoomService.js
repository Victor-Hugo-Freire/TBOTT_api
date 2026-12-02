import { randomBytes, randomInt } from 'node:crypto';

import { GUEST_ONLY_TYPES, HOST_ONLY_TYPES } from '../realtime/coopMessages.js';
import { createCoopRoomStore } from '../repository/coopRoomStore.js';
import { AppError } from '../utils/httpError.js';

// Salas do co-op online: criar, entrar com a chave, escolher personagem, começar, sair e expirar.
// É uma máquina de estados PURA: não conhece o WebSocket. Cada operação devolve os "efeitos" (mensagens a entregar
// e sockets a fechar) como dados, e quem entrega é o coopHub. O relógio e o sorteio são injetados nos testes.
//
// Estados da sala: waiting (só o host) -> choosing (os dois, escolhendo) -> playing -> closed.
// Regras:
// - em playing, quem sai (fecha a aba, cai a conexão ou sai da partida) NUNCA volta: o id dele fica em leftUserIds;
// - com a partida em andamento, quando sobra um jogador a sala fecha: quem ficou continua a run sozinho no navegador
//   (o host assume a simulação se o host saiu), e a chave deixa de valer;
// - nada é guardado em banco: os requisitos do jogo dizem que partida online não é salva nem retomada.

export const MAX_COOP_PLAYERS = 2;
export const COOP_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem I, O, 0 e 1 (confundem na leitura)
export const COOP_CODE_LENGTH = 6;
export const ROOM_IDLE_TTL_MS = 15 * 60 * 1000; // sala esperando ou escolhendo, sem atividade
export const PLAYING_IDLE_TTL_MS = 2 * 60 * 1000; // partida sem nenhuma mensagem do host (o host manda 30 por segundo)
export const CLOSED_ROOM_KEEP_MS = 10 * 60 * 1000; // sala fechada fica só para recusar quem saiu dela
export const CONNECT_GRACE_MS = 30 * 1000; // quem entra pelo REST precisa abrir o socket neste tempo
export const MAX_OPEN_ROOMS = 200;
export const JOIN_FAILURES_MAX = 10;
export const JOIN_FAILURES_WINDOW_MS = 10 * 60 * 1000;
export const MAX_NEW_CODE_TRIES = 50;

// Códigos de fechamento do WebSocket (4000 a 4999 são livres para a aplicação)
export const COOP_CLOSE_CODES = {
  ROOM_CLOSED: 4000,
  REPLACED: 4001,
  NOT_MEMBER: 4404,
  ROOM_STARTED: 4409,
  RATE_LIMITED: 4429
};

const fail = (statusCode, code, message, extra = null) => {
  const error = new AppError({ statusCode, code, message });
  return extra ? Object.assign(error, extra) : error;
};

// Aceita minúsculas, espaços e hífens (a chave aparece na tela em dois grupos: K7Q M4P)
export const normalizeCoopCode = (value) => String(value ?? '').replace(/[\s-]/g, '').toUpperCase();

export const isValidCoopCode = (code) => code.length === COOP_CODE_LENGTH && [...code].every((char) => COOP_CODE_ALPHABET.includes(char));

export const createCoopRoomService = ({
  store = createCoopRoomStore(),
  now = Date.now,
  pickIndex = (max) => randomInt(max),
  newRoomId = () => randomBytes(4).toString('hex'),
  log = () => {}
} = {}) => {
  // ---------- visões (o que sai da sala para o navegador) ----------

  const expiresAt = (room) => new Date(room.lastActivityAt + (room.state === 'playing' ? PLAYING_IDLE_TTL_MS : ROOM_IDLE_TTL_MS)).toISOString();

  // Resposta do REST
  const restView = (room, userId) => ({
    code: room.code,
    state: room.state,
    maxPlayers: MAX_COOP_PLAYERS,
    slot: room.members.find((member) => member.userId === userId).slot,
    expiresAt: expiresAt(room)
  });

  // Mensagem room:update de cada jogador da sala. Só nome de usuário, vaga e personagem: nunca o id.
  const lobbyEffects = (room) => room.members.map((self) => ({
    userId: self.userId,
    message: {
      t: 'room:update',
      room: {
        code: room.code,
        state: room.state,
        maxPlayers: MAX_COOP_PLAYERS,
        hostSlot: room.hostSlot,
        you: { slot: self.slot, isHost: self.slot === room.hostSlot },
        members: room.members.map((member) => ({
          slot: member.slot,
          username: member.username,
          characterId: member.characterId,
          isHost: member.slot === room.hostSlot,
          connected: member.connected
        }))
      }
    }
  }));

  const touch = (room) => {
    room.lastActivityAt = now();
  };

  // ---------- fechar e sair ----------

  const closeRoom = (room, reason, exceptUserId = null) => {
    const effects = [];

    for (const member of room.members) {
      store.unbindUser(member.userId, room.code);

      if (member.userId !== exceptUserId) {
        effects.push({
          userId: member.userId,
          message: { t: 'room:closed', reason },
          close: { code: COOP_CLOSE_CODES.ROOM_CLOSED, reason }
        });
      }
    }

    room.members = [];
    room.state = 'closed';
    room.closedAt = now();
    room.closeReason = reason;
    log('room_closed', { room: room.id, reason });

    return effects;
  };

  const requireRoom = (userId) => {
    const room = store.getRoomOf(userId);

    if (!room) {
      throw fail(404, 'COOP_NOT_MEMBER', 'Você não está em nenhuma sala.');
    }

    return { room, member: room.members.find((item) => item.userId === userId) };
  };

  // O jogador saiu da sala (mensagem room:leave, socket fechado, queda por falta de resposta, ou criou/entrou em outra)
  // roomCode (opcional): a sala do socket que avisou. Um socket antigo que fecha depois de o jogador criar ou entrar em
  // outra sala não pode tirá-lo da sala nova: se a sala atual é outra, não faz nada.
  const leave = (userId, roomCode = null) => {
    const room = store.getRoomOf(userId);

    if (!room || (roomCode && room.code !== roomCode)) {
      return { effects: [] };
    }

    const leaver = room.members.find((member) => member.userId === userId);
    store.unbindUser(userId, room.code);

    // Partida em andamento: quem sai não volta. Quem fica recebe a vaga que saiu e, se foi o host, a promoção.
    if (room.state === 'playing') {
      room.leftUserIds.add(userId);
      room.members = room.members.filter((member) => member.userId !== userId);
      const survivors = room.members;
      const effects = [];

      if (survivors.length > 0) {
        const newHostSlot = leaver.slot === room.hostSlot ? survivors[0].slot : room.hostSlot;
        room.hostSlot = newHostSlot;

        for (const survivor of survivors) {
          effects.push({ userId: survivor.userId, message: { t: 'room:member_left', slot: leaver.slot, newHostSlot } });
        }
      }

      log('member_left', { room: room.id, slot: leaver.slot, state: 'playing', survivors: survivors.length });
      effects.push(...closeRoom(room, survivors.length > 0 ? 'alone' : 'abandoned'));

      return { effects };
    }

    // Antes de jogar: o host saindo fecha a sala; o convidado saindo devolve a vaga e a chave volta a valer
    if (leaver.slot === room.hostSlot) {
      log('member_left', { room: room.id, slot: leaver.slot, state: room.state });
      return { effects: closeRoom(room, 'host_left', userId) };
    }

    room.members = room.members.filter((member) => member.userId !== userId);
    room.state = 'waiting';
    touch(room);
    log('member_left', { room: room.id, slot: leaver.slot, state: 'choosing' });

    return { effects: lobbyEffects(room) };
  };

  // ---------- criar e entrar ----------

  const generateCode = () => {
    for (let attempt = 0; attempt < MAX_NEW_CODE_TRIES; attempt += 1) {
      let code = '';
      for (let index = 0; index < COOP_CODE_LENGTH; index += 1) {
        code += COOP_CODE_ALPHABET[pickIndex(COOP_CODE_ALPHABET.length)];
      }

      // Também não repete a chave de uma sala fechada: quem saiu dela continua recusado
      if (!store.has(code)) {
        return code;
      }
    }

    throw fail(503, 'COOP_UNAVAILABLE', 'Não foi possível criar a sala agora. Tente de novo.');
  };

  // user = { id, username } (o id vem da sessão, nunca do corpo da requisição)
  const createRoom = (user) => {
    const effects = [];
    const current = store.getRoomOf(user.id);

    if (current) {
      if (current.state === 'playing') {
        throw fail(409, 'COOP_ALREADY_PLAYING', 'Você já está numa partida online.');
      }

      // Criar uma sala nova fecha a sala em que o jogador estava esperando
      effects.push(...leave(user.id).effects);
    }

    if (store.countOpen() >= MAX_OPEN_ROOMS) {
      throw fail(503, 'COOP_UNAVAILABLE', 'Não há salas disponíveis agora. Tente de novo em alguns minutos.');
    }

    const time = now();
    const room = {
      id: newRoomId(), // identificador SÓ para o log (a chave nunca vai para o log)
      code: generateCode(),
      state: 'waiting',
      hostSlot: 0,
      members: [{ userId: user.id, username: user.username, slot: 0, characterId: null, connected: false, joinedAt: time }],
      leftUserIds: new Set(),
      everMembers: new Set([user.id]),
      createdAt: time,
      lastActivityAt: time,
      startedAt: null,
      closedAt: null,
      closeReason: null
    };

    store.set(room);
    store.bindUser(user.id, room.code);
    log('room_created', { room: room.id });

    return { room: restView(room, user.id), effects };
  };

  const recentFailures = (userId) => {
    const time = now();
    const recent = store.getFailedJoins(userId).filter((moment) => time - moment < JOIN_FAILURES_WINDOW_MS);
    store.setFailedJoins(userId, recent);

    return recent;
  };

  // Chave errada, sala cheia ou já começada contam como tentativa: é o que impede chutar chaves
  const rejectJoin = (userId, error, roomId = null) => {
    store.setFailedJoins(userId, [...recentFailures(userId), now()]);
    log('join_rejected', { code: error.code, ...(roomId ? { room: roomId } : {}) });

    return error;
  };

  const joinRoom = (user, rawCode) => {
    const failures = recentFailures(user.id);

    if (failures.length >= JOIN_FAILURES_MAX) {
      const retryAfterSeconds = Math.max(1, Math.ceil((failures[0] + JOIN_FAILURES_WINDOW_MS - now()) / 1000));
      log('join_blocked', { retryAfterSeconds });

      throw fail(429, 'COOP_TOO_MANY_ATTEMPTS', 'Muitas chaves erradas. Espere um pouco e tente de novo.', { retryAfterSeconds });
    }

    const code = normalizeCoopCode(rawCode);

    if (!isValidCoopCode(code)) {
      throw fail(400, 'INVALID_COOP_CODE', 'A chave tem 6 letras e números.', null);
    }

    const room = store.get(code);
    const notFound = () => rejectJoin(user.id, fail(404, 'COOP_ROOM_NOT_FOUND', 'Chave não encontrada.'));
    const started = (roomId) => rejectJoin(user.id, fail(409, 'COOP_ROOM_STARTED', 'Essa partida já começou.'), roomId);

    // "Não existe", "expirou" e "fechou" dão o mesmo erro
    if (!room) {
      throw notFound();
    }

    if (room.state === 'closed') {
      // Só quem esteve numa partida que começou é lembrado: o resto não distingue de uma chave que não existe
      throw room.leftUserIds.has(user.id) ? started(room.id) : notFound();
    }

    const idleLimit = room.state === 'playing' ? PLAYING_IDLE_TTL_MS : ROOM_IDLE_TTL_MS;

    if (now() - room.lastActivityAt > idleLimit) {
      throw notFound(); // expirada: o sweep a fecha de verdade logo depois
    }

    if (room.members.some((member) => member.userId === user.id)) {
      throw fail(409, 'COOP_ALREADY_MEMBER', 'Você já está nesta sala (em outra aba?).');
    }

    if (room.leftUserIds.has(user.id) || room.state === 'playing') {
      throw started(room.id);
    }

    if (room.members.length >= MAX_COOP_PLAYERS) {
      throw rejectJoin(user.id, fail(409, 'COOP_ROOM_FULL', 'Essa sala já está cheia.'), room.id);
    }

    const effects = [];
    const current = store.getRoomOf(user.id);

    if (current) {
      if (current.state === 'playing') {
        throw fail(409, 'COOP_ALREADY_PLAYING', 'Você já está numa partida online.');
      }

      effects.push(...leave(user.id).effects);
    }

    const usedSlots = room.members.map((member) => member.slot);
    const slot = [...Array(MAX_COOP_PLAYERS).keys()].find((candidate) => !usedSlots.includes(candidate));

    room.members.push({ userId: user.id, username: user.username, slot, characterId: null, connected: false, joinedAt: now() });
    room.everMembers.add(user.id);
    room.state = 'choosing';
    touch(room);
    store.bindUser(user.id, room.code);
    log('member_joined', { room: room.id, slot });
    effects.push(...lobbyEffects(room));

    return { room: restView(room, user.id), effects };
  };

  // ---------- socket ----------

  // O jogador abriu o socket da sala. Quem não é da sala (ou saiu dela) é recusado: o hub fecha com o código certo.
  const connect = (userId, rawCode) => {
    const code = normalizeCoopCode(rawCode);
    const room = store.get(code);

    if (room?.leftUserIds.has(userId)) {
      throw fail(409, 'COOP_ROOM_STARTED', 'Você saiu dessa partida e não pode voltar.');
    }

    const member = room?.members.find((item) => item.userId === userId);

    if (!member) {
      throw fail(404, 'COOP_NOT_MEMBER', 'Você não está nessa sala.');
    }

    member.connected = true;
    touch(room);
    log('socket_connected', { room: room.id, slot: member.slot });

    return { effects: lobbyEffects(room) };
  };

  // O personagem já foi conferido no banco por quem chama (coopHub)
  const pick = (userId, characterId) => {
    const { room, member } = requireRoom(userId);

    if (room.state === 'playing') {
      throw fail(409, 'COOP_WRONG_STATE', 'A partida já começou.');
    }

    member.characterId = characterId;
    touch(room);
    log('character_picked', { room: room.id, slot: member.slot });

    return { effects: lobbyEffects(room) };
  };

  const start = (userId) => {
    const { room, member } = requireRoom(userId);

    if (member.slot !== room.hostSlot) {
      throw fail(403, 'COOP_NOT_HOST', 'Só quem criou a sala começa a partida.');
    }

    const everyoneReady = room.state === 'choosing'
      && room.members.length === MAX_COOP_PLAYERS
      && room.members.every((item) => item.characterId && item.connected);

    if (!everyoneReady) {
      throw fail(409, 'COOP_NOT_READY', 'Os dois jogadores precisam estar na sala e ter escolhido o personagem.');
    }

    room.state = 'playing';
    room.startedAt = now();
    touch(room);
    log('game_started', { room: room.id });

    const players = room.members.map((item) => ({ slot: item.slot, username: item.username, characterId: item.characterId }));

    return {
      effects: room.members.map((item) => ({ userId: item.userId, message: { t: 'game:begin', hostSlot: room.hostSlot, players } }))
    };
  };

  // Mensagem de partida (game:*): confere estado e papel e diz para quem repassar.
  // game:state, game:init e game:end só do host; game:input só do convidado.
  const relay = (userId, type) => {
    const { room, member } = requireRoom(userId);

    if (room.state !== 'playing') {
      throw fail(409, 'COOP_WRONG_STATE', 'A partida ainda não começou.');
    }

    const isHost = member.slot === room.hostSlot;

    if (HOST_ONLY_TYPES.has(type) && !isHost) {
      throw fail(403, 'COOP_NOT_HOST', 'Só o host manda o estado da partida.');
    }

    if (GUEST_ONLY_TYPES.has(type) && isHost) {
      throw fail(403, 'COOP_NOT_GUEST', 'Só o convidado manda as teclas.');
    }

    touch(room);

    return {
      slot: member.slot,
      targets: room.members.filter((item) => item.userId !== userId).map((item) => item.userId)
    };
  };

  // O host mandou game:end: repassa o resultado e fecha a sala
  const finish = (userId, endMessage) => {
    const { targets } = relay(userId, 'game:end');
    const room = store.getRoomOf(userId);
    const effects = targets.map((target) => ({ userId: target, message: endMessage }));
    effects.push(...closeRoom(room, 'finished'));

    return { effects };
  };

  // ---------- limpeza periódica ----------

  const sweep = () => {
    const time = now();
    const effects = [];

    for (const room of store.all()) {
      if (room.state === 'closed') {
        if (time - room.closedAt > CLOSED_ROOM_KEEP_MS) {
          store.delete(room.code);
        }
        continue;
      }

      const idleLimit = room.state === 'playing' ? PLAYING_IDLE_TTL_MS : ROOM_IDLE_TTL_MS;

      if (time - room.lastActivityAt > idleLimit) {
        effects.push(...closeRoom(room, 'expired'));
        continue;
      }

      if (room.state === 'playing') {
        continue;
      }

      // Entrou pelo REST e não abriu o socket a tempo: sai da sala (o host nessa situação fecha a sala)
      for (const member of room.members.filter((item) => !item.connected && time - item.joinedAt > CONNECT_GRACE_MS)) {
        if (room.state === 'closed') {
          break;
        }

        if (member.slot === room.hostSlot) {
          effects.push(...closeRoom(room, 'expired'));
          continue;
        }

        store.unbindUser(member.userId, room.code);
        room.members = room.members.filter((item) => item.userId !== member.userId);
        room.state = 'waiting';
        log('member_left', { room: room.id, slot: member.slot, state: 'no_socket' });
        effects.push(...lobbyEffects(room));
      }
    }

    for (const userId of store.failedJoinUserIds()) {
      recentFailures(userId);
    }

    return { effects };
  };

  return { createRoom, joinRoom, connect, pick, start, relay, finish, leave, sweep, store };
};
