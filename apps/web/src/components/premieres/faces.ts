import { FaceDetector } from "@mediapipe/tasks-vision";
import * as ort from "onnxruntime-web/wasm";
import type { PremiereFrames, PremierePerson } from "@dragon-control/core";

/**
 * Finding the people in a video (12-08, the owner: "show the user an image of the individual
 * from the video with a prompt for a name and role"). Runs in the browser on this device: faces
 * are found in stills a couple of seconds apart (MediaPipe BlazeFace), each gets a face print
 * (OpenCV SFace), and the sightings of the same person are grouped. A person already named in
 * People is recognized by their print. Nobody is identified any other way: names come from the
 * owner, People, or the video's own title.
 */

const visionLoader = new URL(
  "../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js",
  import.meta.url,
).href;
const visionBinary = new URL(
  "../../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm",
  import.meta.url,
).href;
ort.env.wasm.numThreads = 1;
// onnxruntime-web 1.19+ ships one SIMD build; its JavaScript half is bundled into the
// "onnxruntime-web/wasm" import, so only the .wasm file needs a served address.
ort.env.wasm.wasmPaths = {
  wasm: new URL(
    "../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
    import.meta.url,
  ).href,
};

/** Two prints closer than this are the same person (SFace's own guidance is 0.363). */
const SAME = 0.42;
/** Faces narrower than this (in a 960-wide still) are too small to tell anyone apart. */
const MIN_FACE = 44;

export interface Sighting {
  frame: number;
  atSec: number;
  /** In fractions of the still. */
  box: { x: number; y: number; w: number; h: number };
  /** A square crop around the face, for showing. */
  img: string;
  score: number;
}

export interface FoundPerson {
  /** Best sighting first. */
  sightings: Sighting[];
  /** The average print, for recognizing them later. */
  face: number[];
  /** Someone already in People whose print matches. */
  known?: PremierePerson;
}

let tools: Promise<{ detector: FaceDetector; prints: ort.InferenceSession }> | undefined;
const load = () =>
  (tools ??= (async () => {
    const [detector, prints] = await Promise.all([
      FaceDetector.createFromOptions(
        { wasmLoaderPath: visionLoader, wasmBinaryPath: visionBinary },
        {
          baseOptions: { modelAssetPath: "/api/premieres/models/faces" },
          runningMode: "IMAGE",
          minDetectionConfidence: 0.6,
        },
      ),
      fetch("/api/premieres/models/faceprint")
        .then((r) => {
          if (!r.ok) throw new Error("Hearth couldn't get the face matcher. Try again.");
          return r.arrayBuffer();
        })
        .then((b) => ort.InferenceSession.create(new Uint8Array(b))),
    ]);
    return { detector, prints };
  })().catch((e) => {
    tools = undefined;
    throw e;
  }));

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((ok, no) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => no(new Error("A still didn't load."));
    i.src = src;
  });

const cos = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
};
const unit = (v: ArrayLike<number>) => {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i]! * v[i]!;
  n = Math.sqrt(n) || 1;
  return Array.from(v, (x) => x / n);
};

const tile = document.createElement("canvas");
const tx = tile.getContext("2d", { willReadFrequently: true })!;
const aligned = document.createElement("canvas");
aligned.width = aligned.height = 112;
const ax = aligned.getContext("2d", { willReadFrequently: true })!;

/** A face print, from the face turned so the eyes sit level where the model expects them. */
async function print(
  session: ort.InferenceSession,
  img: HTMLImageElement,
  eyeR: { x: number; y: number },
  eyeL: { x: number; y: number },
) {
  const dx = eyeL.x - eyeR.x;
  const dy = eyeL.y - eyeR.y;
  const s = 35.24 / Math.hypot(dx, dy);
  ax.setTransform(1, 0, 0, 1, 0, 0);
  ax.fillStyle = "#000";
  ax.fillRect(0, 0, 112, 112);
  ax.translate(55.9, 51.6);
  ax.rotate(-Math.atan2(dy, dx));
  ax.scale(s, s);
  ax.translate(-(eyeR.x + eyeL.x) / 2, -(eyeR.y + eyeL.y) / 2);
  ax.drawImage(img, 0, 0);
  const d = ax.getImageData(0, 0, 112, 112).data;
  const t = new Float32Array(3 * 112 * 112);
  for (let i = 0; i < 112 * 112; i++) {
    t[i] = d[i * 4 + 2]!; // blue, green, red planes, as the model was trained
    t[i + 12544] = d[i * 4 + 1]!;
    t[i + 25088] = d[i * 4]!;
  }
  const out = await session.run({
    [session.inputNames[0]!]: new ort.Tensor("float32", t, [1, 3, 112, 112]),
  });
  return unit(out[session.outputNames[0]!]!.data as Float32Array);
}

function crop(img: HTMLImageElement, b: { x: number; y: number; w: number; h: number }) {
  const c = document.createElement("canvas");
  c.width = c.height = 240;
  const side = Math.max(b.w, b.h) * 2.1;
  c.getContext("2d")!.drawImage(
    img,
    b.x + b.w / 2 - side / 2,
    b.y + b.h / 2 - side * 0.45,
    side,
    side,
    0,
    0,
    240,
    240,
  );
  return c.toDataURL("image/jpeg", 0.85);
}

/**
 * Looks through the stills for faces and groups them by person. Someone seen only once is left
 * out (a passer-by, or a face too blurred to trust).
 */
export async function findPeople(
  videoId: string,
  frames: PremiereFrames,
  known: PremierePerson[],
  onProgress: (done: number, of: number) => void,
  signal: { cancelled: boolean },
): Promise<FoundPerson[]> {
  const { detector, prints } = await load();
  const faces: (Sighting & { face: number[] })[] = [];
  let done = 0;
  for (const f of frames.frames) {
    if (signal.cancelled) return [];
    const img = await loadImage(`/api/premieres/videos/${videoId}/scan/${f.n}`);
    const W = img.naturalWidth;
    const H = img.naturalHeight;
    // Square tiles across the still, so a face in a wide shot is big enough to find.
    const side = Math.min(W, H);
    const xs: number[] = [];
    for (let x = 0; x + side <= W; x += Math.round(side * 0.66)) xs.push(x);
    if (xs.at(-1)! + side < W) xs.push(W - side);
    const seen: { x: number; y: number; w: number; h: number }[] = [];
    for (const x0 of xs) {
      tile.width = tile.height = 512;
      tx.drawImage(img, x0, 0, side, side, 0, 0, 512, 512);
      const k = side / 512;
      for (const d of detector.detect(tile).detections) {
        const b = d.boundingBox;
        if (!b || d.keypoints.length < 2) continue;
        const box = { x: x0 + b.originX * k, y: b.originY * k, w: b.width * k, h: b.height * k };
        if (box.w < MIN_FACE) continue;
        if (
          seen.some((o) => Math.abs(o.x - box.x) < box.w / 2 && Math.abs(o.y - box.y) < box.h / 2)
        )
          continue;
        seen.push(box);
        const kp = d.keypoints.map((p) => ({ x: x0 + p.x * side, y: p.y * side }));
        faces.push({
          frame: f.n,
          atSec: f.atSec,
          box: { x: box.x / W, y: box.y / H, w: box.w / W, h: box.h / H },
          img: crop(img, box),
          score: (d.categories[0]?.score ?? 0) * box.w,
          face: await print(prints, img, kp[0]!, kp[1]!),
        });
      }
    }
    onProgress(++done, frames.frames.length);
  }
  // Group: the clearest faces first, each joining the closest group it matches.
  faces.sort((a, b) => b.score - a.score);
  const groups: { sum: number[]; items: typeof faces }[] = [];
  for (const f of faces) {
    let best: (typeof groups)[number] | undefined;
    let bs = SAME;
    for (const g of groups) {
      const s = cos(f.face, unit(g.sum));
      if (s > bs) {
        bs = s;
        best = g;
      }
    }
    if (best) {
      best.items.push(f);
      best.sum = best.sum.map((v, i) => v + f.face[i]!);
    } else groups.push({ sum: [...f.face], items: [f] });
  }
  return groups
    .filter((g) => g.items.length >= 2)
    .sort((a, b) => b.items.length - a.items.length)
    .map((g) => {
      const face = unit(g.sum);
      let match: PremierePerson | undefined;
      let ms = SAME;
      for (const p of known) {
        if (!p.face) continue;
        const s = cos(face, p.face);
        if (s > ms) {
          ms = s;
          match = p;
        }
      }
      return {
        sightings: g.items.map(({ face: _f, ...s }) => s),
        face: face.map((v) => Math.round(v * 1e5) / 1e5),
        ...(match ? { known: match } : {}),
      };
    });
}

/** Names in the title worth offering ("Andy Anderson: a Short Skate Film" offers Andy Anderson). */
export function namesInTitle(title: string): string[] {
  const out = new Set<string>();
  for (const m of title.matchAll(
    /\b([A-Z][a-z'’-]+(?:\s+(?:[A-Z][a-z'’-]+|&\s+[A-Z][a-z'’-]+)){1,2})\b/g,
  )) {
    const name = m[1]!;
    if (!/^(The|A|An|My|Our|Short|Skate|Film|Wedding|Game|Day|Party|Trip)\b/.test(name))
      out.add(name);
  }
  return [...out];
}
