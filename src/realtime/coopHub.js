import { WebSocket } from 'ws';

import { COOP_CLOSE_CODES, createCoopRoomService } from '../service/coopRoomService.js';

// O hub liga o serviço de salas (que só decide) aos sockets (que entregam). Guarda o socket de cada jogador e
// aplica os "efeitos" que o serviço devolve: mensagens a enviar e sockets a fechar.
// O REST (src/controller/coopController.js) e o WebSocket (coopSocket.js) usam o MESMO hub: quem entra por um
// POST /api/coop/rooms/join avisa o host pelo socket dele, por exemplo.

// Um quadro de estado velho não vale a pena esperar: se o convidado está atrasado, o próximo quadro (que também é
// completo) substitui o que ficou para trás.
const MAX_BUFFERED_STATE_BYTES = 256 * 1024;

// Log de eventos das salas. Nunca recebe token, cookie, chave da sala nem id de jogador: só o identificador
// interno da sala (aleatório, não é a chave), a vaga (slot) e códigos de erro.
export const formatCoopLog = (stage, fields = {}) => {
  const parts = Object.entries(fields)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${key}=${String(value).replace(/\s+/g, '_').slice(0, 60)}`);

  return `[coop] stage=${stage}${parts.length > 0 ? ` ${parts.join(' ')}` : ''}`;
};

const defaultLog = (stage, fields) => {
  console.info(formatCoopLog(stage, fields));
};

export const createCoopHub = ({
  now = Date.now,
  log = defaultLog,
  service = createCoopRoomService({ now, log })
} = {}) => {
  const sockets = new Map(); // id do jogador -> socket (um por jogador)

  const send = (ws, message) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  };

  // Aplica os efeitos do serviço. Quem não tem socket aberto (acabou de criar a sala pelo REST) não recebe.
  const deliver = (effects) => {
    for (const effect of effects) {
      const ws = sockets.get(effect.userId);

      if (!ws || ws.readyState !== WebSocket.OPEN) {
        continue;
      }

      if (effect.message.t === 'game:state' && ws.bufferedAmount > MAX_BUFFERED_STATE_BYTES) {
        log('state_dropped', { reason: 'slow_receiver' });
        continue;
      }

      send(ws, effect.message);

      if (effect.close) {
        ws.close(effect.close.code, effect.close.reason);
      }
    }
  };

  // Um socket novo do mesmo jogador (outra aba, ou reconexão com a antiga ainda "viva") substitui o anterior.
  // O socket substituído não conta como saída da sala.
  const register = (userId, ws) => {
    const previous = sockets.get(userId);
    sockets.set(userId, ws);

    if (previous && previous !== ws) {
      previous.replaced = true;
      previous.close(COOP_CLOSE_CODES.REPLACED, 'replaced');
    }
  };

  const unregister = (userId, ws) => {
    if (sockets.get(userId) === ws) {
      sockets.delete(userId);
    }
  };

  const sweep = () => {
    deliver(service.sweep().effects);
  };

  return { service, deliver, send, register, unregister, sweep, log, now };
};
