/** Read only the fixed resources of a verified installed app. No screen capture,
 * account data, app launch, or redistributable copy of third-party artwork. */
import { prefix, run } from './dot-panel-mac.js';
import type { DesktopAgent } from './agent-connector.js';

const raster = String.raw`
function loadPortrait() {
  let image, crop
  for (const src of input.candidates) {
    if (!$.NSFileManager.defaultManager.fileExistsAtPath(src.path)) continue
    image = $.NSImage.alloc.initWithContentsOfFile(src.path)
    if (image && image.isValid) { crop = src.crop; break }
  }
  if (!image || !image.isValid) return ''
  const rect = $.NSMakeRect(0, 0, 48, 48)
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, 48, 48, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0)
  const ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep)
  $.NSGraphicsContext.saveGraphicsState
  $.NSGraphicsContext.setCurrentContext(ctx)
  ctx.imageInterpolation = $.NSImageInterpolationHigh
  const w = image.size.width, h = image.size.height
  if (crop === 'hatch') {
    // Frame the head and shoulders in the installed Hatch artwork. Keep
    // the pale face intact, including light fur against a white backdrop.
    const p = (x,y) => $.NSMakePoint(x,48-y)
    const shape = $.NSBezierPath.bezierPath
    shape.moveToPoint(p(24,3))
    shape.curveToPointControlPoint1ControlPoint2(p(8,18),p(14,3),p(9,9))
    shape.curveToPointControlPoint1ControlPoint2(p(3,39),p(7,27),p(5,34))
    shape.curveToPointControlPoint1ControlPoint2(p(45,39),p(1,48),p(47,48))
    shape.curveToPointControlPoint1ControlPoint2(p(40,18),p(43,34),p(41,27))
    shape.curveToPointControlPoint1ControlPoint2(p(24,3),p(39,9),p(34,3))
    shape.closePath
    shape.addClip
  } else if (crop === 'icon') {
    $.NSBezierPath.bezierPathWithOvalInRect(rect).addClip
  }
  // Pickle ships a transparent green Pieup with wide built-in margins.
  const inset = crop === 'pieup' ? 0.20 : crop === 'hatch' ? 0.04 : 0
  const srcRect = $.NSMakeRect(w*inset,h*inset,w*(1-2*inset),h*(1-2*inset))
  image.drawInRectFromRectOperationFraction(rect, srcRect, 1, 1)
  $.NSGraphicsContext.restoreGraphicsState
  const data = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary)
  const rgba = []
  for (let y=1;y<48;y+=3) for (let x=1;x<48;x+=3) {
    let c=rep.colorAtXY(x,y).colorUsingColorSpace($.NSColorSpace.sRGBColorSpace)
    // The two eyes in Hatch occupy fewer than three source pixels. Keep
    // the darkest sample in each eye cell instead of sampling between them.
    if (crop === 'hatch' && y === 19 && (x === 16 || x === 31)) {
      for (let j=-1; j<=1; j++) for (let i=-1; i<=1; i++) {
        const sample=rep.colorAtXY(x+i,y+j).colorUsingColorSpace($.NSColorSpace.sRGBColorSpace)
        if (sample.alphaComponent > .9 && sample.greenComponent < c.greenComponent) c=sample
      }
    }
    for (const value of [c.redComponent,c.greenComponent,c.blueComponent,c.alphaComponent]) {
      rgba.push(Math.max(0,Math.min(255,Math.round(value*255))))
    }
  }
  // Downsample the same cutout for dashboard displays. No file or PNG
  // metadata leaves the launcher. Keep the 16px and 8px paths intact.
  let rgba2x
  try {
    const dst = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
      null, 32, 32, 8, 4, true, false, $.NSDeviceRGBColorSpace, 128, 32)
    const bitmap = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(dst)
    $.NSGraphicsContext.saveGraphicsState
    try {
      $.NSGraphicsContext.setCurrentContext(bitmap)
      bitmap.imageInterpolation = $.NSImageInterpolationHigh
      rep.drawInRect($.NSMakeRect(0, 0, 32, 32))
    } finally { $.NSGraphicsContext.restoreGraphicsState }
    const samples = []
    for (let y=0;y<32;y++) for (let x=0;x<32;x++) {
      const c = dst.colorAtXY(x,y).colorUsingColorSpace($.NSColorSpace.sRGBColorSpace)
      for (const value of [c.redComponent,c.greenComponent,c.blueComponent,c.alphaComponent]) {
        samples.push(Math.max(0,Math.min(255,Math.round(value*255))))
      }
    }
    rgba2x = samples
  } catch { /* the deck key and compact displays still have their portrait */ }
  return JSON.stringify({png:ObjC.unwrap(data.base64EncodedStringWithOptions(0)),rgba,rgba2x,crop})
}
loadPortrait()
`;

// Reading static resources has no interaction deadline. Bound each
// subprocess separately from the much shorter checks for control actions.
export const PORTRAIT_TIMEOUT_MS = 90_000;

export async function readAssistantPortrait(id: DesktopAgent) {
  const candidates = id === 'muse'
    ? [{ path: '/Applications/Muse.app/Contents/Resources/Hatch.jpg', crop: 'hatch' }]
    : [
        { path: '/Applications/Pickle.app/Contents/Resources/ui/images/onboarding-login-jaum-pieup.png', crop: 'pieup' },
        { path: '/Applications/Pickle.app/Contents/Resources/AppIcon.icns', crop: 'icon' },
      ];
  // The helper returns two RGBA arrays as decimal JSON plus the local PNG.
  // Keep the smaller output bound for all actual control actions.
  const result = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', prefix + raster],
    JSON.stringify({ candidates }), PORTRAIT_TIMEOUT_MS, undefined, 36 * 1024);
  const { png, rgba, rgba2x, crop } = JSON.parse(result) as {
    png: string; rgba: number[]; rgba2x?: number[]; crop: string;
  };
  if (!Array.isArray(rgba) || rgba.length !== 1024 || !rgba.every(c => Number.isInteger(c) && c >= 0 && c <= 255)
    || !/^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(png) || png.length > 12288) throw new Error('Invalid local portrait');
  const tile = assistantTile(rgba, crop);
  const portrait2x = Array.isArray(rgba2x) && rgba2x.length === 4096
    && rgba2x.every(c => Number.isInteger(c) && c >= 0 && c <= 255)
    ? Buffer.from(rgba2x).toString('base64') : undefined;
  return { png, portrait: Buffer.from(rgba).toString('base64'), portrait2x, tile: tile.toString('base64') };
}

/** The 8×8 panel shares the same alpha cutout as the larger portrait. Keep
 * the darkest samples at the eyes and avoid merging them across the nose.
 * An unrecognized crop or fallback app icon always gets a plain box filter. */
export function assistantTile(rgba: readonly number[], crop: string): Buffer {
  const tile = Buffer.alloc(64);
  for (let i = 0; i < tile.length; i++) {
    const x = i % 8, y = Math.floor(i / 8);
    const p = y * 128 + x * 8;
    const samples = [p, p + 4, p + 64, p + 68].filter(j => rgba[j + 3] >= 128);
    if (samples.length < 2) continue;
    const eyes = (crop === 'hatch' && y === 3) || (crop === 'pieup' && (y === 3 || y === 4));
    const component = (k: number) => {
      const values = samples.map(j => rgba[j + k]);
      if (eyes && (x === 2 || x === 5)) return Math.min(...values);
      if (eyes && (x === 3 || x === 4)) return Math.max(...values);
      return Math.round(values.reduce((a, b) => a + b) / values.length);
    };
    tile[i] = (component(0) & 224) | ((component(1) & 224) >> 3) | (component(2) >> 6) || 1;
  }
  return tile;
}
