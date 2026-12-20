// Caught Red-Handed: The Guilty Cat
// Zero-dependency deterministic rasterizer. Draws at 2x, box-downsamples,
// and encodes a 1024x1024 PNG by hand (node:zlib + CRC32).
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const W = 1024, H = 1024, SS = 2;
const buf = new Uint8ClampedArray(W * SS * H * SS * 4);

type Col = [number, number, number, number?];
const C = {
  ink: [62, 34, 22] as Col, wall: [250, 214, 154] as Col, wall2: [243, 188, 116] as Col,
  tile: [255, 233, 190] as Col, floor: [146, 84, 44] as Col, floor2: [124, 66, 34] as Col,
  orange: [245, 140, 40] as Col, orangeD: [205, 98, 24] as Col, orangeL: [255, 178, 84] as Col,
  cream: [255, 240, 214] as Col, pink: [244, 114, 140] as Col, pinkD: [214, 74, 104] as Col,
  white: [255, 255, 255] as Col, black: [30, 20, 16] as Col,
  coffee: [92, 48, 22] as Col, coffeeD: [64, 30, 13] as Col, coffeeL: [150, 92, 48] as Col,
  red: [214, 48, 49] as Col, redD: [164, 30, 34] as Col, teal: [26, 140, 140] as Col,
  gold: [255, 196, 0] as Col, blue: [92, 184, 240] as Col, green: [84, 160, 92] as Col,
};

function px(x: number, y: number, c: Col) {
  if (x < 0 || y < 0 || x >= W * SS || y >= H * SS) return;
  const i = (y * W * SS + x) * 4, a = (c[3] ?? 255) / 255;
  buf[i] = c[0] * a + buf[i] * (1 - a);
  buf[i + 1] = c[1] * a + buf[i + 1] * (1 - a);
  buf[i + 2] = c[2] * a + buf[i + 2] * (1 - a);
  buf[i + 3] = 255;
}
const S = (v: number) => v * SS;

// Filled ellipse (optionally rotated), with optional ink outline.
function ell(cx: number, cy: number, rx: number, ry: number, c: Col, rot = 0, outline = 0) {
  if (outline > 0) ell(cx, cy, rx + outline, ry + outline, C.ink, rot, 0);
  const cos = Math.cos(rot), sin = Math.sin(rot), R = Math.max(rx, ry) + 2;
  for (let y = Math.floor(S(cy - R)); y <= S(cy + R); y++)
    for (let x = Math.floor(S(cx - R)); x <= S(cx + R); x++) {
      const dx = x / SS - cx, dy = y / SS - cy;
      const u = (dx * cos + dy * sin) / rx, v = (-dx * sin + dy * cos) / ry;
      if (u * u + v * v <= 1) px(x, y, c);
    }
}
function rect(x: number, y: number, w: number, h: number, c: Col) {
  for (let yy = Math.floor(S(y)); yy < S(y + h); yy++)
    for (let xx = Math.floor(S(x)); xx < S(x + w); xx++) px(xx, yy, c);
}
function rrect(x: number, y: number, w: number, h: number, r: number, c: Col, outline = 0) {
  if (outline > 0) rrect(x - outline, y - outline, w + 2 * outline, h + 2 * outline, r + outline, C.ink, 0);
  rect(x + r, y, w - 2 * r, h, c); rect(x, y + r, w, h - 2 * r, c);
  ell(x + r, y + r, r, r, c); ell(x + w - r, y + r, r, r, c);
  ell(x + r, y + h - r, r, r, c); ell(x + w - r, y + h - r, r, r, c);
}
function poly(pts: [number, number][], c: Col, outline = 0) {
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  for (let y = Math.floor(S(y0)); y <= S(y1); y++)
    for (let x = Math.floor(S(x0)); x <= S(x1); x++) {
      const X = x / SS, Y = y / SS; let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if ((yi > Y) !== (yj > Y) && X < ((xj - xi) * (Y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      if (inside) px(x, y, c);
    }
  if (outline > 0) for (let i = 0; i < pts.length; i++)
    line(pts[i][0], pts[i][1], pts[(i + 1) % pts.length][0], pts[(i + 1) % pts.length][1], outline, C.ink);
}
// Thick round-capped line.
function line(x0: number, y0: number, x1: number, y1: number, w: number, c: Col) {
  const d = Math.hypot(x1 - x0, y1 - y0), steps = Math.max(1, Math.ceil(d * SS));
  for (let i = 0; i <= steps; i++) ell(x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps, w / 2, w / 2, c);
}
// Arc / polyline through points (Catmull-Rom-ish sampling via quadratic segments).
function curve(pts: [number, number][], w: number, c: Col) {
  for (let i = 0; i < pts.length - 1; i++) line(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, c);
}
function ring(cx: number, cy: number, rx: number, ry: number, w: number, c: Col, rot = 0, a0 = 0, a1 = Math.PI * 2) {
  const cos = Math.cos(rot), sin = Math.sin(rot), steps = 220;
  let prev: [number, number] | null = null;
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (a1 - a0) * i / steps;
    const lx = Math.cos(a) * rx, ly = Math.sin(a) * ry;
    const p: [number, number] = [cx + lx * cos - ly * sin, cy + lx * sin + ly * cos];
    if (prev) line(prev[0], prev[1], p[0], p[1], w, c);
    prev = p;
  }
}

// ---- chunky 5x7 bitmap font (only the glyphs this picture needs) ----
const FONT: Record<string, string[]> = {
  A: ["01110","10001","10001","11111","10001","10001","10001"],
  C: ["01110","10001","10000","10000","10000","10001","01110"],
  D: ["11110","10001","10001","10001","10001","10001","11110"],
  E: ["11111","10000","10000","11110","10000","10000","11111"],
  F: ["11111","10000","10000","11110","10000","10000","10000"],
  H: ["10001","10001","10001","11111","10001","10001","10001"],
  I: ["01110","00100","00100","00100","00100","00100","01110"],
  K: ["10001","10010","10100","11000","10100","10010","10001"],
  L: ["10000","10000","10000","10000","10000","10000","11111"],
  M: ["10001","11011","10101","10101","10001","10001","10001"],
  O: ["01110","10001","10001","10001","10001","10001","01110"],
  R: ["11110","10001","10001","11110","10100","10010","10001"],
  S: ["01111","10000","10000","01110","00001","00001","11110"],
  T: ["11111","00100","00100","00100","00100","00100","00100"],
  W: ["10001","10001","10001","10101","10101","11011","10001"],
  Y: ["10001","10001","01010","00100","00100","00100","00100"],
  ".": ["00000","00000","00000","00000","00000","01100","01100"],
  "!": ["00100","00100","00100","00100","00100","00000","00100"],
  "?": ["01110","10001","00001","00110","00100","00000","00100"],
  "'": ["00100","00100","01000","00000","00000","00000","00000"],
  " ": ["00000","00000","00000","00000","00000","00000","00000"],
};
function text(str: string, cx: number, y: number, scale: number, c: Col) {
  const w = str.length * 6 * scale - scale;
  let x = cx - w / 2;
  for (const ch of str) {
    const g = FONT[ch] ?? FONT[" "];
    for (let r = 0; r < 7; r++) for (let col = 0; col < 5; col++)
      if (g[r][col] === "1") rect(x + col * scale, y + r * scale, scale + 0.7, scale + 0.7, c);
    x += 6 * scale;
  }
}

// ============================== SCENE ==============================
// Warm kitchen wall with tile grid + a sunny window, wooden counter below.
for (let y = 0; y < H; y++) rect(0, y, W, 1, y < 690 ? (y < 350 ? C.wall : C.wall2) : C.floor);
for (let x = 0; x <= W; x += 128) rect(x, 0, 4, 690, [232, 176, 108, 160]);
for (let y = 0; y <= 690; y += 128) rect(0, y, W, 4, [232, 176, 108, 160]);
rrect(48, 52, 210, 250, 18, [168, 224, 245], 10);           // window
line(153, 58, 153, 296, 10, C.ink); line(54, 177, 252, 177, 10, C.ink);
ell(105, 112, 34, 34, C.gold, 0, 6);                          // sun
ell(196, 128, 42, 20, C.white); ell(222, 116, 30, 17, C.white);
rect(0, 682, W, 14, C.ink);                                   // counter edge
for (let x = -80; x < W; x += 170) line(x, 696, x - 60, 1024, 7, C.floor2);
for (let y = 770; y < 1024; y += 84) rect(0, y, W, 6, [110, 58, 28, 140]);

// Speech bubble — the lie, delivered deadpan.
poly([[612, 196], [520, 330], [676, 210]], C.white);
line(612, 196, 520, 330, 9, C.ink); line(520, 330, 676, 210, 9, C.ink);
rrect(514, 40, 486, 172, 44, C.white, 10);
text("IT WAS ALREADY", 757, 68, 5.3, C.ink);
text("LIKE THAT.", 757, 134, 5.3, C.redD);

// Soft shadows under cat + mug.
ell(392, 918, 272, 46, [70, 36, 16, 120]);
ell(788, 884, 226, 40, [70, 36, 16, 120]);

// ---- coffee spill first (cat + mug sit over its edges) ----
const spill: [number, number, number, number, number][] = [
  [700, 856, 210, 58, 0.06], [560, 892, 150, 44, -0.05], [830, 812, 130, 40, 0.18],
  [452, 916, 96, 30, 0.02], [640, 806, 92, 30, -0.2], [905, 872, 82, 26, 0.1],
  [768, 934, 228, 52, 0.03],
];
for (const [x, y, rx, ry, r] of spill) ell(x, y, rx, ry, C.coffee, r);
for (const [x, y, rx, ry, r] of spill) ell(x - rx * 0.18, y - ry * 0.3, rx * 0.55, ry * 0.42, C.coffeeL, r);
ell(660, 838, 66, 13, [255, 220, 180, 150], -0.08);           // gloss streaks
ell(806, 884, 48, 10, [255, 220, 180, 130], 0.05);
// Splash droplets + scattered beans.
for (const [x, y, r] of [[486, 842, 13], [942, 786, 11], [612, 758, 9], [968, 918, 14], [408, 866, 10]] as const)
  ell(x, y, r, r * 0.72, C.coffee);
function bean(x: number, y: number, rot: number) {
  ell(x, y, 21, 14, C.coffeeD, rot, 4);
  const c = Math.cos(rot), s = Math.sin(rot);
  line(x - 15 * c, y - 15 * s, x + 15 * c, y + 15 * s, 5, C.coffeeL);
}
bean(540, 806, 0.6); bean(926, 828, -0.4); bean(700, 946, 1.1); bean(972, 736, 0.3); bean(470, 962, -0.8);
// Paw-print trail in the coffee, leading straight back to the suspect.
function pawPrint(x: number, y: number, s: number, rot: number, c: Col) {
  const co = Math.cos(rot), si = Math.sin(rot);
  const put = (dx: number, dy: number, rx: number, ry: number) =>
    ell(x + dx * co - dy * si, y + dx * si + dy * co, rx, ry, c, rot);
  put(0, 8 * s, 17 * s, 13 * s);
  put(-19 * s, -8 * s, 8 * s, 11 * s); put(-7 * s, -15 * s, 8 * s, 11 * s);
  put(7 * s, -15 * s, 8 * s, 11 * s); put(19 * s, -8 * s, 8 * s, 11 * s);
}
pawPrint(648, 946, 1.05, -0.5, [196, 138, 84]);
pawPrint(756, 966, 1.0, -0.15, [196, 138, 84]);
pawPrint(862, 938, 0.95, 0.25, [196, 138, 84]);

// ============================== THE CAT ==============================
// Tail curling round the front, tip pointing at the evidence.
curve([[560, 820], [640, 880], [612, 940], [500, 952]], 62, C.ink);
curve([[560, 820], [640, 880], [612, 940], [500, 952]], 46, C.orange);
for (const [x, y] of [[618, 878], [586, 928]] as const) line(x - 8, y - 22, x + 12, y + 20, 15, C.orangeD);
ell(492, 952, 34, 26, C.cream, 0.2, 7);

// Body: big upright sit, cream belly, tabby stripes.
ell(378, 676, 216, 252, C.orange, 0, 11);
ell(378, 716, 128, 178, C.cream);
for (const [x, y, r] of [[196, 600, 0.5], [186, 690, 0.25], [560, 600, -0.5], [570, 690, -0.25]] as const)
  line(x, y, x + Math.sin(r) * 56, y + 34, 17, C.orangeD);
// Haunches + front paws planted either side of the belly.
ell(196, 856, 92, 74, C.orange, 0.35, 10);
ell(560, 856, 92, 74, C.orange, -0.35, 10);
ell(258, 916, 74, 38, C.orangeL, 0, 9);
ell(498, 916, 74, 38, C.orangeL, 0, 9);
for (const x of [232, 262, 472, 502]) line(x, 892, x, 928, 7, C.ink);
// The incriminating paw: brown coffee print right on it.
pawPrint(498, 912, 0.78, 0.15, C.coffee);

// Raised "who, me?" paw, pads out, beside the face.
line(528, 640, 624, 520, 74, C.ink);
line(528, 640, 624, 520, 56, C.orange);
line(566, 590, 606, 556, 15, C.orangeD);
ell(640, 492, 62, 70, C.orangeL, -0.25, 10);
ell(640, 512, 30, 24, C.pink, -0.25);                          // main pad
for (const [x, y] of [[600, 452], [632, 438], [664, 442], [690, 462]] as const)
  ell(x, y, 13, 17, C.pink, 0.2);

// Ears flattened flat back in alarm (drawn before head so they tuck behind).
poly([[238, 300], [96, 236], [196, 402]], C.orange, 11);
poly([[518, 300], [660, 236], [560, 402]], C.orange, 11);
poly([[222, 310], [140, 268], [200, 368]], C.pink);
poly([[534, 310], [616, 268], [556, 368]], C.pink);

// Head: huge, round, impossible to miss.
ell(378, 404, 202, 186, C.orange, 0, 12);
ell(378, 486, 118, 82, C.cream);                               // muzzle/chin patch
for (const [x, y, dx] of [[318, 238, -8], [378, 226, 0], [438, 238, 8]] as const)
  line(x, y, x + dx, y + 52, 18, C.orangeD);                   // forehead stripes
for (const [x, y, dx] of [[196, 420, 44], [202, 486, 40], [560, 420, -44], [554, 486, -40]] as const)
  line(x, y, x + dx, y + 12, 15, C.orangeD);                   // cheek stripes

// Crooked halo — innocence, worn at a suspicious angle.
ring(378, 168, 104, 30, 21, C.ink, -0.16);
ring(378, 168, 104, 30, 13, C.gold, -0.16);
ell(300, 132, 16, 8, [255, 240, 170], -0.16);

// Sweat drops flying off.
function sweat(x: number, y: number, s: number, rot: number) {
  poly([[x, y - 34 * s], [x - 19 * s, y + 12 * s], [x + 19 * s, y + 12 * s]], C.blue);
  ell(x, y + 14 * s, 20 * s, 19 * s, C.blue);
  ell(x - 7 * s, y + 8 * s, 6 * s, 9 * s, [220, 245, 255], rot);
}
sweat(140, 330, 1.0, 0.3); sweat(618, 318, 0.85, -0.3); sweat(108, 452, 0.75, 0.2);

// THE FACE: enormous eyes staring hard LEFT, away from the mug.
ell(300, 396, 66, 78, C.white, 0, 9);
ell(456, 396, 66, 78, C.white, 0, 9);
ell(268, 384, 21, 34, C.black);                                // pupils jammed to the far corner
ell(424, 384, 21, 34, C.black);
ell(261, 370, 8, 12, C.white); ell(417, 370, 8, 12, C.white);
ring(300, 330, 62, 34, 13, C.ink, 0, Math.PI * 1.08, Math.PI * 1.92);  // raised brows
ring(456, 330, 62, 34, 13, C.ink, 0, Math.PI * 1.08, Math.PI * 1.92);
// Blush of pure embarrassment.
ell(238, 492, 40, 22, [250, 150, 120, 170], 0.15);
ell(518, 492, 40, 22, [250, 150, 120, 170], -0.15);
// Nose + tight, wobbly, over-innocent grin with one fang.
poly([[352, 470], [404, 470], [378, 500]], C.pinkD, 7);
curve([[378, 500], [356, 522], [322, 516], [306, 498]], 10, C.ink);
curve([[378, 500], [400, 522], [434, 516], [450, 498]], 10, C.ink);
curve([[330, 534], [356, 546], [382, 536], [408, 546], [428, 532]], 8, C.ink); // trembling lip
poly([[414, 520], [434, 518], [422, 548]], C.white, 5);        // one guilty fang
// Droopy whiskers.
for (const [x0, y0, x1, y1] of [[268, 478, 128, 452], [264, 506, 132, 522], [488, 478, 628, 452], [492, 506, 624, 522]] as const)
  curve([[x0, y0], [(x0 + x1) / 2, (y0 + y1) / 2 + 14], [x1, y1]], 7, C.ink);

// ============================== THE MUG ==============================
// Tipped on its side, mouth toward the spill, handle up in surrender.
ring(898, 648, 66, 84, 34, C.ink, 0.5);                       // handle
ring(898, 648, 66, 84, 20, C.redD, 0.5);
const mugBody: [number, number][] = [[648, 612], [884, 664], [862, 856], [640, 796]];
poly(mugBody, C.red, 12);
poly([[668, 700], [876, 748], [868, 812], [656, 762]], C.white);   // label band
text("COFFEE", 790, 736, 4.2, C.redD);
ell(648, 704, 52, 98, C.redD, 0.24, 11);                       // rim
ell(644, 704, 36, 80, C.coffeeD, 0.24);                        // coffee still inside
ell(632, 664, 14, 34, C.coffeeL, 0.24);
curve([[606, 760], [580, 806], [596, 848]], 26, C.coffee);     // last pour arcing out
ell(700, 640, 90, 20, [255, 170, 160, 150], 0.22);            // glaze shine
// Steam curls rising off the fresh spill.
for (const [x, y] of [[676, 560], [770, 540], [856, 566]] as const) {
  const pts: [number, number][] = [];
  for (let i = 0; i <= 24; i++) pts.push([x + Math.sin(i / 24 * Math.PI * 2.2) * 20, y + 66 - i / 24 * 104]);
  curve(pts, 12, [255, 255, 255, 200]);
}

// ============================== ENCODE ==============================
const raw = Buffer.alloc(H * (1 + W * 4));
for (let y = 0; y < H; y++) {
  raw[y * (1 + W * 4)] = 0;
  for (let x = 0; x < W; x++) {
    const o = y * (1 + W * 4) + 1 + x * 4;
    for (let ch = 0; ch < 4; ch++) {
      let sum = 0;
      for (let dy = 0; dy < SS; dy++) for (let dx = 0; dx < SS; dx++)
        sum += buf[((y * SS + dy) * W * SS + x * SS + dx) * 4 + ch];
      raw[o + ch] = Math.round(sum / (SS * SS));
    }
  }
}
const crcTable = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (const byte of b) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);
const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
const outPath = join(outDir, "entry.png");
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, png);
console.log(`wrote ${outPath} (${png.length} bytes)`);
