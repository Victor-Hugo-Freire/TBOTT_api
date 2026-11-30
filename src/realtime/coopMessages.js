import { z } from 'zod';

// Mensagens que o NAVEGADOR manda pelo WebSocket do co-op (veja README, seção "Co-op online").
// Todas são JSON com o campo "t". O servidor nunca confia em id de jogador vindo daqui: quem manda é
// conhecido pelo socket (sessão), e o servidor acrescenta o "slot" ao repassar.
//
// O estado do jogo (fixed, floor e state) vai como TEXTO: o servidor só repassa e não interpreta, porque a
// run online não vale nada fora da partida (não entra no ranking nem no progresso).

export const COOP_MAX_PAYLOAD_BYTES = 64 * 1024;
export const COOP_MAX_MESSAGES_PER_SECOND = 60;

const gameText = z.string().max(48 * 1024);
const elapsed = z.number().finite().min(0).max(24 * 60 * 60 * 1000);

export const clientMessageSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('lobby:pick'), characterId: z.string().trim().min(1).max(64) }),
  z.object({ t: z.literal('lobby:start') }),
  // Host: a run inteira, no começo da partida
  z.object({ t: z.literal('game:init'), fixed: gameText, floor: gameText, state: gameText, elapsedMs: elapsed }),
  // Host: um quadro. fixed e floor só vão quando mudam (null = "continue com o que já tem").
  // events: coisas que valem por um quadro (sons, por exemplo), acumuladas entre dois envios.
  z.object({
    t: z.literal('game:state'),
    tick: z.number().int().min(0),
    elapsedMs: elapsed,
    state: gameText,
    floor: gameText.nullable().optional(),
    fixed: gameText.nullable().optional(),
    // Último seq de game:input que o host recebeu do convidado: o convidado mede o ping com ele
    ack: z.number().int().min(0).optional(),
    events: z.array(z.unknown()).max(500).optional()
  }),
  // Convidado: as teclas
  z.object({
    t: z.literal('game:input'),
    seq: z.number().int().min(0),
    movement: z.object({ x: z.number().min(-1).max(1), y: z.number().min(-1).max(1) }),
    attackDirection: z.enum(['up', 'down', 'left', 'right']).nullable(),
    // Ferramenta de teste do F3 (item, recompensa, alvo de treino): o servidor só repassa; quem decide é o host, que só a
    // obedece em desenvolvimento (TBOTT_web, COOP_TEST_TOOLS)
    debug: z.enum(['item', 'reward', 'training', 'training-off']).optional()
  }),
  z.object({ t: z.literal('game:end'), result: z.enum(['victory', 'defeat']), elapsedMs: elapsed }),
  z.object({ t: z.literal('room:leave') })
]);

// Quem pode mandar cada mensagem de partida
export const HOST_ONLY_TYPES = new Set(['game:init', 'game:state', 'game:end', 'lobby:start']);
export const GUEST_ONLY_TYPES = new Set(['game:input']);
