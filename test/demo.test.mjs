import assert from 'node:assert/strict';
import test from 'node:test';

import { STATUS, launchEngine } from './helpers.mjs';

test('attract demo loop: 8000 tics with demoplayback, changing frames and progressing leveltime', async () => {
  const eng = await launchEngine(['-iwad', '/doom1.wad']);
  const TICS = 8000;
  let demoSeen = 0;
  let leveltimeAdvances = 0;
  let maxLeveltime = 0;
  let prevLeveltime = 0;
  const frameHashes = new Set();

  for (let tic = 0; tic < TICS; tic++) {
    const status = eng.tick();
    assert.equal(status, STATUS.RUNNING, `engine failed at tic ${tic} (status ${status}): ${eng.message()}`);
    const s = eng.state();
    if (s.demoplayback) demoSeen++;
    if (s.gamestate === 0) {
      if (s.leveltime === prevLeveltime + 1) leveltimeAdvances++;
      if (s.leveltime > maxLeveltime) maxLeveltime = s.leveltime;
    }
    prevLeveltime = s.leveltime;
    if (tic % 250 === 0) frameHashes.add(eng.framebufferHash());
  }

  assert.ok(demoSeen > 0, `demoplayback was never observed in ${TICS} tics`);
  assert.ok(leveltimeAdvances > 100, `demo leveltime did not progress (${leveltimeAdvances} advances)`);
  assert.ok(maxLeveltime > 100, `demo leveltime never exceeded 100 (max ${maxLeveltime})`);
  assert.ok(frameHashes.size > 5, `demo frames did not change enough (${frameHashes.size} distinct hashes)`);
  assert.equal(eng.status, STATUS.RUNNING);
});
