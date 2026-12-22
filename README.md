# Umbra

A real-time black hole for the web, with light bent by gravity and a disk of volumetric clouds. It is written in TypeScript and WebGL 2 and has no runtime dependencies.

![Umbra](preview.jpg)

## Run the demo

```sh
npm install
npm run dev
```

## Use it

Copy `src` into a project built with Vite or Astro; the shaders are loaded with `?raw` imports. The canvas fills its parent element, so give the parent a size.

```ts
import { createUmbra } from './umbra';

const umbra = createUmbra({
  canvas: document.querySelector('canvas')!,
  // Wait a moment: onReady can fire before createUmbra returns.
  onReady: () => queueMicrotask(() => umbra.setPlaying(true)),
  onError: (error) => console.error(error),
});
```

`createUmbra` throws when WebGL 2 is missing, so wrap it in `try` and show a still image instead.

| Option | |
| --- | --- |
| `canvas` | The canvas to draw on |
| `onReady` | Everything is loaded and the first frame is drawn |
| `onError` | A shader or texture failed |
| `onContextRestored` | The browser reset the graphics context: destroy this instance and create a new one |
| `textShade` | Darkens the picture behind a headline at the lower left and a menu at the top |
| `fixedScale` | Fixes the resolution and turns off adaptation, for rendering stills |

| Method | |
| --- | --- |
| `setPlaying(value)` | Play or pause |
| `skipOpening()` | Start with everything already lit |
| `draw(seconds)` | Draw one frame at a given time |
| `stats()` | Current resolution and frame rhythm |
| `destroy()` | Free all resources |

The pointer stirs the gas. Scrolling the page flies the camera closer. It pauses when it is off screen.

## How it works

- **Light paths.** Around a non-rotating black hole the shape of a light ray depends only on its impact parameter. `geodesics.ts` solves them all once on the CPU and stores them in a table, so the shader reads curved paths instead of integrating them.
- **Gas.** `gas.frag` bakes turbulence by carrying noise through a swirling flow. `relief.frag` works out cloud heights and shadows, and `puffs.frag` the billows.
- **Clouds.** `scene.frag` marches along the curved rays through the cloud layer. It traces one ray for every four pixels and collects them over time.
- **Pointer.** `flow.frag` is a small fluid simulation in the plane of the disk.
- **Lens.** Bloom, light shafts, glare, film curve and grain.
- **Rhythm.** Before it starts, it measures the cost of a frame and the refresh rate of the screen, then picks a resolution that holds an even beat.

To change the shot, edit `view.ts`. Colours are in `plasma` in `scene.frag`.

The brightness and motion are tuned for looks, not for science.

## Credits

The cloud lighting was inspired by the approach in [Cloud Lab](https://github.com/lovisdotio/cloud-lab) by Lovis Odin. No code was copied from it.

## License

[MIT](LICENSE)
