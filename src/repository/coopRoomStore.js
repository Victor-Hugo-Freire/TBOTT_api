// Salas do co-op online, só em memória: o requisito do jogo é que partidas online não sejam salvas nem
// retomadas, então não há tabela nem migração. Reiniciar a API derruba as salas (cada jogador continua sozinho).
// Uma única instância da API guarda todas as salas: com duas instâncias, os jogadores não se encontrariam.
export const createCoopRoomStore = () => {
  const rooms = new Map(); // chave -> sala
  const roomCodeByUser = new Map(); // id do jogador -> chave da sala aberta em que ele está
  const failedJoins = new Map(); // id do jogador -> instantes (ms) das chaves erradas recentes

  return {
    get: (code) => rooms.get(code) ?? null,
    has: (code) => rooms.has(code),
    set: (room) => {
      rooms.set(room.code, room);
    },
    delete: (code) => {
      rooms.delete(code);
    },
    all: () => [...rooms.values()],
    // Salas que ainda aceitam jogo (as fechadas ficam um tempo só para recusar quem saiu)
    countOpen: () => [...rooms.values()].filter((room) => room.state !== 'closed').length,

    getRoomOf: (userId) => {
      const code = roomCodeByUser.get(userId);
      return code ? rooms.get(code) ?? null : null;
    },
    bindUser: (userId, code) => {
      roomCodeByUser.set(userId, code);
    },
    unbindUser: (userId, code) => {
      if (roomCodeByUser.get(userId) === code) {
        roomCodeByUser.delete(userId);
      }
    },

    getFailedJoins: (userId) => failedJoins.get(userId) ?? [],
    setFailedJoins: (userId, times) => {
      if (times.length === 0) {
        failedJoins.delete(userId);
      } else {
        failedJoins.set(userId, times);
      }
    },
    failedJoinUserIds: () => [...failedJoins.keys()]
  };
};
