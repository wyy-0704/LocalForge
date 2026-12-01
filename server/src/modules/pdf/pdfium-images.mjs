import sharp from 'sharp';

const IMAGE = 3;
const FORM = 5;

// Render only the selected object, in its page context. PDFium then applies image masks,
// clip paths, nested form transforms, colour spaces and the page's intrinsic rotation.
async function renderObject(pdf, page, geometry, bounds, scale) {
  const pageWidth = Math.max(1, Math.round(geometry.width * scale));
  const pageHeight = Math.max(1, Math.round(geometry.height * scale));
  const sx = pageWidth / geometry.width;
  const sy = pageHeight / geometry.height;
  const left = Math.floor(bounds.x * sx);
  const top = Math.floor(bounds.y * sy);
  const pixelWidth = Math.max(1, Math.ceil((bounds.x + bounds.width) * sx) - left);
  const pixelHeight = Math.max(1, Math.ceil((bounds.y + bounds.height) * sy) - top);
  const bitmap = pdf._FPDFBitmap_Create(pixelWidth, pixelHeight, 1 /* alpha */);
  if (!bitmap) throw new Error('无法创建 PDF 插图位图。');
  try {
    pdf._FPDFBitmap_FillRect(bitmap, 0, 0, pixelWidth, pixelHeight, 0);
    pdf._FPDF_RenderPageBitmap(bitmap, page, -left, -top, pageWidth, pageHeight, 0, 0x10 /* RGBA */);
    const start = pdf._FPDFBitmap_GetBuffer(bitmap);
    const rgba = pdf.HEAPU8.subarray(start, start + pixelWidth * pixelHeight * 4);
    // Clipping or an optional-content layer can hide the image entirely.
    let offset = 3;
    while (offset < rgba.length && !rgba[offset]) offset += 4;
    if (offset >= rgba.length) return null;
    const png = await sharp(rgba, { raw: { width: pixelWidth, height: pixelHeight, channels: 4 } }).png().toBuffer();
    return { ...bounds, pixelWidth, pixelHeight, png };
  } finally {
    pdf._FPDFBitmap_Destroy(bitmap);
  }
}

export async function readImages(pdf, page, geometry) {
  const images = [];
  const scratch = pdf.wasmExports.malloc(24);
  if (!scratch) throw new Error('无法读取 PDF 插图。');

  async function image(object, toDisplay) {
    const [origin, alongX, alongY, opposite] = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => toDisplay(x, y));
    const xs = [origin.x, alongX.x, alongY.x, opposite.x];
    const ys = [origin.y, alongX.y, alongY.y, opposite.y];
    const x = Math.max(0, Math.min(...xs));
    const y = Math.max(0, Math.min(...ys));
    const width = Math.min(geometry.width, Math.max(...xs)) - x;
    const height = Math.min(geometry.height, Math.max(...ys)) - y;
    if (!(width > 0 && height > 0)) return;
    if (!pdf._FPDFImageObj_GetImagePixelSize(object, scratch, scratch + 4)) return;
    const [sourceWidth, sourceHeight] = new Uint32Array(pdf.HEAPU8.buffer, scratch, 2);
    if (!sourceWidth || !sourceHeight || (sourceWidth < 24 && sourceHeight < 24)) return;

    const xLength = Math.hypot(alongX.x - origin.x, alongX.y - origin.y);
    const yLength = Math.hypot(alongY.x - origin.x, alongY.y - origin.y);
    // Keep source detail up to 300 DPI, with a bounded RGBA allocation for large drawings.
    const scale = Math.min(Math.max(sourceWidth / xLength, sourceHeight / yLength), 300 / 72,
      Math.sqrt(12_000_000 / (width * height)), 12000 / Math.max(width, height),
      100_000_000 / Math.max(geometry.width, geometry.height));
    const result = await renderObject(pdf, page, geometry, { x, y, width, height }, scale);
    if (result) images.push(result);
  }

  async function visit(container, isPage, parentToDisplay) {
    const count = isPage ? pdf._FPDFPage_CountObjects(container) : pdf._FPDFFormObj_CountObjects(container);
    const visible = [];
    const targets = [];
    for (let index = 0; index < count; index++) {
      const object = isPage ? pdf._FPDFPage_GetObject(container, index) : pdf._FPDFFormObj_GetObject(container, index);
      if (!object || !pdf._FPDFPageObj_GetIsActive(object, scratch) || !pdf.HEAP32[scratch / 4]) continue;
      visible.push(object);
      const type = pdf._FPDFPageObj_GetType(object);
      if (type === IMAGE || type === FORM) targets.push({ object, type });
    }
    if (!targets.length) return;
    for (const object of visible) pdf._FPDFPageObj_SetIsActive(object, 0);
    try {
      for (const { object, type } of targets) {
        if (!pdf._FPDFPageObj_GetMatrix(object, scratch)) continue;
        const [a, b, c, d, e, f] = new Float32Array(pdf.HEAPU8.buffer, scratch, 6);
        const toDisplay = (x, y) => parentToDisplay(a * x + c * y + e, b * x + d * y + f);
        pdf._FPDFPageObj_SetIsActive(object, 1);
        if (type === FORM) await visit(object, false, toDisplay);
        else await image(object, toDisplay);
        pdf._FPDFPageObj_SetIsActive(object, 0);
      }
    } finally {
      for (const object of visible) pdf._FPDFPageObj_SetIsActive(object, 1);
    }
  }

  try {
    await visit(page, true, geometry.toDisplay);
    return images;
  } finally {
    pdf.wasmExports.free(scratch);
  }
}
