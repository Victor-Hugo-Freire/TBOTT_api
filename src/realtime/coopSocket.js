import { WebSocketServer } from 'ws';

import config from '../config/index.js';
import { isCharacterAvailable } from '../repository/unlockRepository.js';
import { resolveSession } from '../service/authService.js';
import { COOP_CLOSE_CODES, isValidCoopCode, normalizeCoopCode } from '../service/coopRoomService.js';
import { AppError } from '../utils/httpError.js';
import { readSessionCookies } from '../utils/sessionCookies.js';
import { clientMessageSchema, COOP_MAX_MESSAGES_PER_SECOND, COOP_MAX_PAYLOAD_BYTES } from './coopMessages.js';

// WebSocket do co-op online: GET /api/coop/socket?code=<chave>.
// O pedido de upgrade NÃO passa pelo Express, então o cors e o checkOrigin (src/app.js) não valem aqui:
// as conferências abaixo são deste módulo, e todas acontecem ANTES de aceitar a conexão.

export const COOP_SOCKET_PATH = '/api/coop/socket';
export const HEARTBEAT_PING_MS = 5000; // o servidor manda um ping a cada 5 s
export const HEARTBEAT_TIMEOUT_MS = 10000; // sem resposta por 10 s, a conexão cai e o jogador conta como saído

const STATUS_TEXT = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 500: 'Internal Server Error', 503: 'Service Unavailable' };

// Recusa o upgrade com uma resposta HTTP simples. O navegador só enxerga "a conexão falhou"; o status
// serve para os testes e para o log do servidor.
const rejectUpgrade = (socket, statusCode) => {
  socket.end(`HTTP/1.1 ${statusCode} ${STATUS_TEXT[statusCode] ?? 'Error'}\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

const toErrorMessage = (error) => (error instanceof AppError && error.statusCode < 500
  ? { t: 'error', error: error.message, code: error.code }
  : { t: 'error', error: 'Não foi possível concluir a operação no momento.', code: 'INTERNAL_ERROR' });

// app = o app do Express (os testes trocam app.locals.authContext, coopContext e coopHub por versões simuladas)
export const attachCoopSocket = (server, app, {
  pingMs = HEARTBEAT_PING_MS,
  timeoutMs = HEARTBEAT_TIMEOUT_MS,
  sweepMs = 5000,
  allowedOrigins = config.frontendOrigins
} = {}) => {
  const wss = new WebSocketServer({ noServer: true, maxPayload: COOP_MAX_PAYLOAD_BYTES });
  const hub = () => app.locals.coopHub;

  const handleMessage = async (ws, user, text) => {
    const { service, deliver, send, log } = hub();
    let parsed;

    try {
      parsed = JSON.parse(text);
    } catch {
      send(ws, { t: 'error', error: 'Mensagem inválida.', code: 'INVALID_COOP_MESSAGE' });
      return;
    }

    const validation = clientMessageSchema.safeParse(parsed);

    if (!validation.success) {
      log('message_rejected', { type: typeof parsed?.t === 'string' ? parsed.t.slice(0, 30) : 'unknown' });
      send(ws, { t: 'error', error: 'Mensagem inválida.', code: 'INVALID_COOP_MESSAGE' });
      return;
    }

    const message = validation.data;

    try {
      switch (message.t) {
        case 'lobby:pick': {
          // Um personagem bloqueado não entra nem com o cliente adulterado
          if (!await isCharacterAvailable(user.id, message.characterId, app.locals.coopContext?.db)) {
            throw new AppError({ statusCode: 403, code: 'COOP_CHARACTER_LOCKED', message: 'Esse personagem não está liberado para você.' });
          }
          deliver(service.pick(user.id, message.characterId).effects);
          break;
        }
        case 'lobby:start':
          deliver(service.start(user.id).effects);
          break;
        case 'room:leave':
          deliver(service.leave(user.id, ws.roomCode).effects);
          ws.close(1000, 'left');
          break;
        case 'game:end':
          deliver(service.finish(user.id, { t: 'game:end', result: message.result, elapsedMs: message.elapsedMs }).effects);
          break;
        default: {
          // game:init e game:state (host -> convidado) e game:input (convidado -> host). O servidor acrescenta o
          // slot de quem mandou: o corpo da mensagem nunca diz quem é o jogador.
          const { slot, targets } = service.relay(user.id, message.t);
          const outgoing = message.t === 'game:input' ? { ...message, slot } : message;
          deliver(targets.map((userId) => ({ userId, message: outgoing })));
        }
      }
    } catch (error) {
      if (!(error instanceof AppError) || error.statusCode >= 500) {
        log('message_failed', { type: message.t, error: error?.code ?? 'UNEXPECTED' });
      }
      send(ws, toErrorMessage(error));
    }
  };

  const onConnection = (ws, user, code) => {
    const { service, deliver, send, register, unregister, log, now } = hub();
    ws.lastSeen = now();
    ws.windowStart = now();
    ws.windowCount = 0;
    ws.roomCode = code; // a sala deste socket: ao sair, só vale se o jogador ainda estiver nela (service.leave)

    try {
      const { effects } = service.connect(user.id, code);
      register(user.id, ws);
      deliver(effects);
    } catch (error) {
      send(ws, toErrorMessage(error));
      ws.close(error.code === 'COOP_ROOM_STARTED' ? COOP_CLOSE_CODES.ROOM_STARTED : COOP_CLOSE_CODES.NOT_MEMBER, error.code);
      return;
    }

    ws.on('pong', () => {
      ws.lastSeen = now();
    });

    // As mensagens de um jogador são tratadas em ordem (pick antes de start), mesmo com a conferência no banco no meio
    let queue = Promise.resolve();

    ws.on('message', (data, isBinary) => {
      ws.lastSeen = now();

      if (isBinary) {
        ws.close(1003, 'binary');
        return;
      }

      if (now() - ws.windowStart >= 1000) {
        ws.windowStart = now();
        ws.windowCount = 0;
      }
      ws.windowCount += 1;

      if (ws.windowCount > COOP_MAX_MESSAGES_PER_SECOND) {
        log('rate_limited', {});
        ws.close(COOP_CLOSE_CODES.RATE_LIMITED, 'rate_limited');
        return;
      }

      queue = queue.then(() => handleMessage(ws, user, data.toString())).catch((error) => {
        log('message_failed', { error: error?.code ?? 'UNEXPECTED' });
      });
    });

    ws.on('close', (closeCode) => {
      // Um socket substituído por outro do mesmo jogador não é uma saída
      if (ws.replaced) {
        return;
      }

      unregister(user.id, ws);
      log('socket_closed', { closeCode });
      deliver(service.leave(user.id, code).effects);
    });

    ws.on('error', () => {
      // O 'close' vem logo depois e faz a limpeza
    });
  };

  const handleUpgrade = async (req, socket, head) => {
    const { log } = hub();
    socket.on('error', () => {});
    const reject = (status, why) => {
      log('socket_rejected', { status, why });
      rejectUpgrade(socket, status);
    };

    const url = new URL(req.url, 'http://localhost');

    if (url.pathname !== COOP_SOCKET_PATH) {
      reject(404, 'path');
      return;
    }

    // Proteção contra Cross-Site WebSocket Hijacking: o navegador SEMPRE manda o Origin no WebSocket, e a página
    // de outro site não consegue trocá-lo. O cookie de sessão iria junto, então só o TBOTT_web pode abrir o socket.
    const { origin } = req.headers;

    if (!origin || !allowedOrigins.includes(origin)) {
      reject(403, 'origin');
      return;
    }

    const code = normalizeCoopCode(url.searchParams.get('code'));

    if (!isValidCoopCode(code)) {
      reject(400, 'code');
      return;
    }

    // A sessão é só conferida, nunca renovada aqui: o Supabase troca o refresh token a cada renovação e a resposta
    // do upgrade não entrega cookies novos de forma confiável. O front chama GET /api/auth/me antes de abrir o socket.
    const { accessToken } = readSessionCookies(req);

    if (!accessToken) {
      reject(401, 'session');
      return;
    }

    let user;

    try {
      ({ user } = await resolveSession({ accessToken, refreshToken: null }, app.locals.authContext));
    } catch (error) {
      reject(error instanceof AppError ? error.statusCode : 500, 'session');
      return;
    }

    if (socket.destroyed) {
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, user, code));
  };

  server.on('upgrade', (req, socket, head) => {
    handleUpgrade(req, socket, head).catch(() => {
      hub().log('socket_rejected', { status: 500, why: 'unexpected' });
      rejectUpgrade(socket, 500);
    });
  });

  // Heartbeat: o navegador responde ao ping sozinho (frame de pong), mesmo com a aba em segundo plano.
  // Uma conexão "meio morta" (Wi-Fi caiu, notebook fechado) para de responder e é derrubada em até ~timeoutMs.
  const heartbeat = setInterval(() => {
    const time = hub().now();

    for (const ws of wss.clients) {
      if (time - ws.lastSeen >= timeoutMs) {
        hub().log('heartbeat_timeout', {});
        ws.terminate();
      } else {
        ws.ping();
      }
    }
  }, pingMs);
  heartbeat.unref();

  // Expira as salas paradas
  const sweeper = sweepMs > 0 ? setInterval(() => hub().sweep(), sweepMs) : null;
  sweeper?.unref();

  return {
    wss,
    close: () => {
      clearInterval(heartbeat);
      if (sweeper) {
        clearInterval(sweeper);
      }
      for (const ws of wss.clients) {
        ws.terminate();
      }
      wss.close();
    }
  };
};
