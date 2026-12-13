import { ImageSegmenter } from "@mediapipe/tasks-vision";

/**
 * Lifts the person out of a still for the poster designs, in the browser on this device (MediaPipe,
 * Apache 2.0). The runtime ships with Hearth; the model is fetched once by the Hearth server and
 * kept in its data folder. Undefined when there's nobody clear enough to lift out, or the model
 * can't load: every design also works from the still as it is.
 */

// The runtime files are copied into the build next to the app (relative URLs into the package,
// because the package's exports don't list them).
const wasmLoaderPath = new URL(
  "../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js",
  import.meta.url,
).href;
const wasmBinaryPath = new URL(
  "../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm",
  import.meta.url,
).href;

let segmenter: Promise<ImageSegmenter> | undefined;
const load = () =>
  (segmenter ??= ImageSegmenter.createFromOptions(
    { wasmLoaderPath, wasmBinaryPath },
    {
      baseOptions: { modelAssetPath: "/api/premieres/models/cutout" },
      runningMode: "IMAGE",
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    },
  ).catch((e) => {
    segmenter = undefined; // try again next time
    throw e;
  }));

const cache = new Map<string, Promise<HTMLCanvasElement | undefined>>();

/** The person in the still, cropped to them with a little room above. Cached per still. */
export function cutout(key: string, img: HTMLImageElement): Promise<HTMLCanvasElement | undefined> {
  let job = cache.get(key);
  if (!job) {
    job = lift(img).catch(() => undefined);
    cache.set(key, job);
  }
  return job;
}

async function lift(img: HTMLImageElement): Promise<HTMLCanvasElement | undefined> {
  const seg = await load();
  const res = seg.segment(img);
  const m = res.confidenceMasks?.[0]; // how sure each pixel is background
  if (!m) return undefined;
  const mw = m.width;
  const mh = m.height;
  const bg = m.getAsFloat32Array();
  const mask = document.createElement("canvas");
  mask.width = mw;
  mask.height = mh;
  const mx = mask.getContext("2d")!;
  const md = mx.createImageData(mw, mh);
  let minX = mw,
    minY = mh,
    maxX = -1,
    maxY = -1,
    area = 0;
  for (let i = 0; i < bg.length; i++) {
    const a = Math.min(1, Math.max(0, (1 - bg[i]! - 0.35) / 0.4));
    md.data[i * 4 + 3] = a * 255;
    if (a > 0.5) {
      area++;
      const px = i % mw;
      const py = (i / mw) | 0;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }
  res.close();
  // Nobody, or only a sliver: not worth a poster's centre.
  if (maxX < 0 || area < bg.length * 0.04) return undefined;
  mx.putImageData(md, 0, 0);
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const full = document.createElement("canvas");
  full.width = W;
  full.height = H;
  const fx = full.getContext("2d")!;
  fx.filter = "blur(1.5px)";
  fx.drawImage(mask, 0, 0, W, H);
  fx.filter = "none";
  fx.globalCompositeOperation = "source-in";
  fx.drawImage(img, 0, 0);
  const sx = W / mw;
  const sy = H / mh;
  const bw = (maxX - minX) * sx;
  const bh = (maxY - minY) * sy;
  const x = Math.max(0, minX * sx - bw * 0.08);
  const y = Math.max(0, minY * sy - bh * 0.08);
  const w = Math.min(W - x, bw * 1.16);
  const out = document.createElement("canvas");
  out.width = Math.round(w);
  out.height = Math.round(H - y);
  out.getContext("2d")!.drawImage(full, x, y, w, H - y, 0, 0, w, H - y);
  return out;
}
