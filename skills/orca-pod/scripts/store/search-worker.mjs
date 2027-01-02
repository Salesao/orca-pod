// Private process, reachable only over fork's inherited channel. It has no
// project path or database access and never sees the session credential.
import {modelProfile, openModel} from '../memory-model.mjs';
import {checkVector} from '../memory-vectors.mjs';
import {reserve} from './search-reserve.mjs';

let session, release, busy = false;
if (process.send) {
  // The host lease is tied to this PID. Lost IPC means the owner no longer
  // needs results. A crash is reaped by the next admission transaction.
  process.once('disconnect', () => process.exit(0));
  process.once('exit', () => release?.());
  process.on('message', async ({id, device, ramMiB, kind, text}) => {
    if (busy) return process.send({id, error:'E5 protocol busy'});
    busy = true;
    try {
      if (kind === 'open') {
        release = reserve(ramMiB);
        session = await openModel(modelProfile('e5-small', device));
      }
      if (kind === 'close') {
        await session?.close();
        process.disconnect();
        return;
      }
      const vector = kind === 'open' ? null : checkVector(await session.encode(text,kind),384);
      const rss = process.memoryUsage.rss();
      if (rss > ramMiB * 1048576) throw new Error('E5 RAM limit');
      process.send({id, vector, rss, tokens:session.stats.maxTokens, cpu:process.cpuUsage()});
    } catch (error) {
      // Only normalized provider errors cross IPC. Never send input/paths.
      const reason = /^E5 (host resources|RAM limit)|^Input exceeds tokenizer limit/.test(error.message)
        ? error.message : kind === 'open' ? 'E5 assets or device unavailable' : 'E5 inference failure';
      process.send({id, error:reason});
    } finally { busy = false; }
  });
}
