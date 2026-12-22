import { barrierPoint, runChild } from './barrier.js';

runChild(async () => {
  await barrierPoint('forever');
  return { never: true };
});
