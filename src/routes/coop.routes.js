import { registerRoute } from '../docs/catalog.js';
import { createCoopRoomController, joinCoopRoomController } from '../controller/coopController.js';
import { requireAuth } from '../middleware/requireAuth.js';

const errorSchema = {
  type: 'object',
  properties: {
    error: { type: 'string' },
    code: { type: 'string' },
    details: {
      type: 'array',
      items: { type: 'object', properties: { field: { type: 'string' }, message: { type: 'string' } } }
    }
  }
};

const errorResponse = (description, example) => ({
  description,
  content: { 'application/json': { schema: errorSchema, example } }
});

const SESSION_AUTH = 'Sessão: cookies tbott_access_token e tbott_refresh_token, gravados pelo login';

const roomExample = (state, slot) => ({
  room: { code: 'K7QM4P', state, maxPlayers: 2, slot, expiresAt: '2026-12-01T20:15:00.000Z' }
});

const unauthorized = errorResponse('AUTH_SESSION_MISSING ou AUTH_SESSION_EXPIRED: faça login.', {
  error: 'Faça login para continuar.',
  code: 'AUTH_SESSION_MISSING'
});

const forbiddenOrigin = errorResponse('ORIGIN_NOT_ALLOWED: requisição de um site que não é o TBOTT_web (proteção contra CSRF).', {
  error: 'Origem não autorizada para esta operação.',
  code: 'ORIGIN_NOT_ALLOWED'
});

export const registerCoopRoutes = (app) => {
  registerRoute({
    app,
    method: 'POST',
    path: '/api/coop/rooms',
    category: 'Co-op online',
    description: 'Cria uma sala do co-op online para o jogador logado (o host) e devolve a chave de 6 caracteres, que ele passa ao outro jogador por fora do jogo. A sala vive só na memória da API (partida online não é salva). Depois de criar, o host abre o WebSocket GET /api/coop/socket?code=<chave> (mensagens no README). Criar uma sala nova fecha a sala em que o jogador esperava.',
    auth: SESSION_AUTH,
    responses: {
      201: { description: 'Sala criada.', content: { 'application/json': { example: roomExample('waiting', 0) } } },
      401: unauthorized,
      403: forbiddenOrigin,
      409: errorResponse('COOP_ALREADY_PLAYING: o jogador já está numa partida online.', {
        error: 'Você já está numa partida online.',
        code: 'COOP_ALREADY_PLAYING'
      }),
      503: errorResponse('COOP_UNAVAILABLE (limite de salas abertas) ou banco/Supabase indisponível.', {
        error: 'Não há salas disponíveis agora. Tente de novo em alguns minutos.',
        code: 'COOP_UNAVAILABLE'
      })
    },
    middlewares: [requireAuth],
    handler: createCoopRoomController
  });

  registerRoute({
    app,
    method: 'POST',
    path: '/api/coop/rooms/join',
    category: 'Co-op online',
    description: 'Entra numa sala com a chave que o host passou. Aceita letras minúsculas, espaços e hífens (K7Q M4P). Depois de entrar, o jogador abre o WebSocket da sala. Quem sai de uma partida em andamento não volta. Mais de 10 chaves erradas em 10 minutos bloqueiam novas tentativas (429 com Retry-After).',
    auth: SESSION_AUTH,
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['code'],
            properties: { code: { type: 'string', description: 'Chave da sala, 6 letras e números.' } }
          },
          example: { code: 'K7Q M4P' }
        }
      }
    },
    responses: {
      200: { description: 'Entrou na sala.', content: { 'application/json': { example: roomExample('choosing', 1) } } },
      400: errorResponse('INVALID_COOP_CODE (chave mal formada, com details quando falta o campo) ou INVALID_JSON.', {
        error: 'A chave tem 6 letras e números.',
        code: 'INVALID_COOP_CODE'
      }),
      401: unauthorized,
      403: forbiddenOrigin,
      404: errorResponse('COOP_ROOM_NOT_FOUND: a chave não existe, expirou ou a sala fechou.', {
        error: 'Chave não encontrada.',
        code: 'COOP_ROOM_NOT_FOUND'
      }),
      409: errorResponse('COOP_ROOM_FULL, COOP_ROOM_STARTED (já começou, ou o jogador saiu dela), COOP_ALREADY_MEMBER (já está na sala, por exemplo em outra aba) ou COOP_ALREADY_PLAYING.', {
        error: 'Essa sala já está cheia.',
        code: 'COOP_ROOM_FULL'
      }),
      429: errorResponse('COOP_TOO_MANY_ATTEMPTS: chaves erradas demais. O cabeçalho Retry-After diz quantos segundos esperar.', {
        error: 'Muitas chaves erradas. Espere um pouco e tente de novo.',
        code: 'COOP_TOO_MANY_ATTEMPTS'
      })
    },
    middlewares: [requireAuth],
    handler: joinCoopRoomController
  });
};
