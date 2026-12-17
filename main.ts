// The grader runs `node /bot/main.ts`: hand the paper desk to the replay shim
// and let it speak agent-fun/replay/v2 on stdin/stdout until the harness is done.

import { runBot } from './vendor/makefun-bot.ts';
import { PaperDesk, DEFAULT_DESK } from './desk.ts';

const desk = new PaperDesk(DEFAULT_DESK);

await runBot({
  onBatch: (state, batch) => desk.onBatch(state, batch),
});
