import { barrierPoint, runChild } from './barrier.js';

runChild(async () => {
  await barrierPoint('ready', { hello: 'child' });
  return { resumed: true };
});
