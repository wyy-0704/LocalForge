import { parentPort, workerData } from 'node:worker_threads';
import { once } from 'node:events';

// The same entrypoint can run on a Node worker thread or in an isolated
// Electron-as-Node process. Parent disconnect also releases a child on app crash.
if (!parentPort) {
  process.once('disconnect', () => process.exit(0));
  process.once('uncaughtException', error => {
    if (process.connected) process.send({ error: error.message }, () => process.exit(1));
    else process.exit(1);
  });
}
export const input = parentPort ? workerData : (await once(process, 'message'))[0];
const send = message => parentPort ? parentPort.postMessage(message) : process.send(message);
export const respond = value => send({ value });
export const progress = fraction => send({ progress: fraction });
export const listen = handler => (parentPort ?? process).on('message', handler);
