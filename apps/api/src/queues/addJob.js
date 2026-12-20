const MAX_WAIT_MS = 2000;

/**
 * Add a job without letting an unreachable Redis block the request that needs it.
 * The shared connection retries forever (BullMQ workers need that), so queue.add() never
 * settles while Redis is down. After MAX_WAIT_MS we stop waiting; the job stays in this
 * process's memory and is sent if Redis comes back before a restart.
 * Any other error is still thrown to the caller.
 */
async function addJob(queue, name, payload, opts) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      console.error(
        `Queue "${queue.name}": Redis did not answer in ${MAX_WAIT_MS}ms, job "${name}" is not stored yet. Check REDIS_HOST.`,
      );
      resolve();
    }, MAX_WAIT_MS);
  });
  const added = queue.add(name, payload, opts);
  // Reported here too, because nobody is listening any more after the timeout.
  added.catch((err) => console.error(`Queue "${queue.name}": job "${name}" failed:`, err.message));
  try {
    await Promise.race([added, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { addJob };
