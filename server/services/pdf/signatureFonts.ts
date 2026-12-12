import { readFileSync } from "fs";
import { join } from "path";

// Signature fonts (cached TTF loading) and signature-text sizing.
// Moved word for word from services/PdfService.ts, which re-exports the public API.

let cachedScriptFont: Buffer | null = null;
let cachedSignatureFont: Buffer | null = null;

export const MAX_SIGNATURE_FONT_SIZE = 18;
export const SIGNATURE_BLOCK_HEX = "#0F2C59";

interface TextWidthFont {
  widthOfTextAtSize(text: string, size: number): number;
}

export function fitSignatureFontSize(
  font: TextWidthFont,
  text: string,
  availableWidth: number,
  maxSize = MAX_SIGNATURE_FONT_SIZE,
): number {
  if (!text || availableWidth <= 0 || maxSize <= 0) return maxSize;
  const widthAtMax = font.widthOfTextAtSize(text, maxSize);
  if (!Number.isFinite(widthAtMax) || widthAtMax <= availableWidth) return maxSize;
  const fittedSize = maxSize * (availableWidth / widthAtMax);
  return Number.isFinite(fittedSize) && fittedSize > 0 ? fittedSize : Number.MIN_VALUE;
}

export function loadScriptFont(): Buffer {
  if (cachedScriptFont) return cachedScriptFont;
  cachedScriptFont = readFirstAvailableFont("DancingScript.ttf");
  return cachedScriptFont;
}

export function loadSignatureFont(): Buffer {
  if (cachedSignatureFont) return cachedSignatureFont;
  cachedSignatureFont = readFirstAvailableFont("Satisfy-Regular.ttf");
  return cachedSignatureFont;
}

function readFirstAvailableFont(fileName: string): Buffer {
  const candidates = [
    join(process.cwd(), "dist", "fonts", fileName),
    join(process.cwd(), "server", "fonts", fileName),
  ];
  for (const fontPath of candidates) {
    try {
      return readFileSync(fontPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw new Error(`Required PDF font not found in: ${candidates.join(", ")}`);
}
