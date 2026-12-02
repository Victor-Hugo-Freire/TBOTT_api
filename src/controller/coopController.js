import { z } from 'zod';

import { getCurrentUser } from '../service/authService.js';
import { AppError, normalizeValidationDetails } from '../utils/httpError.js';

// O corpo só leva a chave (o formato dela é conferido pelo serviço). O jogador NUNCA vem do corpo: é o da sessão.
export const joinCoopRoomSchema = z.object({
  code: z.string({ error: (issue) => (issue.input === undefined ? 'Chave é obrigatória.' : 'Chave deve ser um texto.') })
    .trim()
    .min(1, 'Chave é obrigatória.')
    .max(32, 'Chave inválida.')
}, { error: 'O corpo da requisição deve ser um objeto JSON.' });

// req.user vem do requireAuth (cookie da sessão). O hub é o mesmo do WebSocket: quem entra por aqui avisa o
// host pelo socket dele. Nos testes, app.locals.coopHub troca o hub por um com relógio e log simulados.
const getUsername = async (req) => {
  const { profile } = await getCurrentUser(req.user, req.app.locals.authContext);

  return profile.username;
};

export const createCoopRoomController = async (req, res, next) => {
  try {
    const hub = req.app.locals.coopHub;
    const { room, effects } = hub.service.createRoom({ id: req.user.id, username: await getUsername(req) });

    hub.deliver(effects);
    res.status(201).json({ room });
  } catch (error) {
    next(error);
  }
};

export const joinCoopRoomController = async (req, res, next) => {
  const validation = joinCoopRoomSchema.safeParse(req.body);

  if (!validation.success) {
    next(new AppError({
      statusCode: 400,
      code: 'INVALID_COOP_CODE',
      message: 'A chave tem 6 letras e números.',
      details: normalizeValidationDetails(validation.error.issues)
    }));
    return;
  }

  try {
    const hub = req.app.locals.coopHub;
    const { room, effects } = hub.service.joinRoom({ id: req.user.id, username: await getUsername(req) }, validation.data.code);

    hub.deliver(effects);
    res.status(200).json({ room });
  } catch (error) {
    if (error.retryAfterSeconds) {
      res.set('Retry-After', String(error.retryAfterSeconds));
    }
    next(error);
  }
};
