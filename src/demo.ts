import { createUmbra } from './index';

const canvas = document.querySelector('canvas')!;
const note = document.querySelector('p')!;
const fail = (error: unknown) => { console.error(error); note.hidden = false; };
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

function start() {
  try {
    const umbra = createUmbra({
      canvas,
      // onReady can fire before createUmbra returns.
      onReady: () => queueMicrotask(() => {
        if (still) umbra.skipOpening();
        else umbra.setPlaying(true);
        document.documentElement.dataset.ready = '';
      }),
      onError: fail,
      onContextRestored: () => { umbra.destroy(); start(); },
    });
  } catch (error) { fail(error); }
}
start();
