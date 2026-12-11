/**
 * Client-side "White Studio Background" processor for product demonstration photos.
 *
 * Samples the image's outer border to estimate the background colour, then runs a
 * border-seeded flood-fill with soft edge feathering so the product sits cleanly on
 * a pure #FFFFFF studio background — without needing a heavy external AI API.
 */

export async function applyWhiteStudioBackground(
  file: File,
  tolerance = 42,
): Promise<File> {
  if (typeof window === 'undefined') return file;

  const img = await loadImage(file);
  const maxDim = 1200;
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return file;

  // Fill pure white behind everything
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;

  // Estimate background colour from the 4 corners
  const corners = [
    0,
    (w - 1) * 4,
    (h - 1) * w * 4,
    ((h - 1) * w + (w - 1)) * 4,
  ];
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  for (const idx of corners) {
    bgR += data[idx];
    bgG += data[idx + 1];
    bgB += data[idx + 2];
  }
  bgR = Math.round(bgR / 4);
  bgG = Math.round(bgG / 4);
  bgB = Math.round(bgB / 4);

  // If the corners are already pure white, skip heavy processing
  const isAlreadyWhite = bgR > 245 && bgG > 245 && bgB > 245;
  if (!isAlreadyWhite) {
    const visited = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    let head = 0;
    let tail = 0;

    const pushIfBg = (x: number, y: number) => {
      const pos = y * w + x;
      if (visited[pos]) return;
      const i = pos * 4;
      const dist = colorDist(data[i], data[i + 1], data[i + 2], bgR, bgG, bgB);
      if (dist <= tolerance) {
        visited[pos] = 1;
        queue[tail++] = pos;
      }
    };

    // Seed from all 4 edges
    for (let x = 0; x < w; x++) {
      pushIfBg(x, 0);
      pushIfBg(x, h - 1);
    }
    for (let y = 1; y < h - 1; y++) {
      pushIfBg(0, y);
      pushIfBg(w - 1, y);
    }

    // BFS flood fill
    while (head < tail) {
      const pos = queue[head++];
      const x = pos % w;
      const y = (pos - x) / w;
      const i = pos * 4;

      // Turn background pixel pure white
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;

      if (x > 0) pushIfBg(x - 1, y);
      if (x < w - 1) pushIfBg(x + 1, y);
      if (y > 0) pushIfBg(x, y - 1);
      if (y < h - 1) pushIfBg(x, y + 1);
    }

    // Soften 1px fringe around the subject
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const pos = y * w + x;
        if (visited[pos]) continue;
        const hasBgNeighbor =
          visited[pos - 1] ||
          visited[pos + 1] ||
          visited[pos - w] ||
          visited[pos + w];
        if (hasBgNeighbor) {
          const i = pos * 4;
          const dist = colorDist(data[i], data[i + 1], data[i + 2], bgR, bgG, bgB);
          if (dist < tolerance * 1.45) {
            data[i] = Math.round(data[i] * 0.35 + 255 * 0.65);
            data[i + 1] = Math.round(data[i + 1] * 0.35 + 255 * 0.65);
            data[i + 2] = Math.round(data[i + 2] * 0.35 + 255 * 0.65);
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  }

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.9),
  );
  if (!blob) return file;

  const baseName = file.name.replace(/\.[^.]+$/, '');
  return new File([blob], `${baseName}-studio.jpg`, { type: 'image/jpeg' });
}

function colorDist(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}
