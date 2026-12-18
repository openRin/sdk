const DIGIT_CHARS =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~";

const DIGIT_MAP = new Int8Array(128).fill(-1);
for (let i = 0; i < DIGIT_CHARS.length; i += 1) {
  DIGIT_MAP[DIGIT_CHARS.charCodeAt(i)] = i;
}

const SRGB_TO_LINEAR_TABLE = new Float64Array(256);
for (let i = 0; i < 256; i += 1) {
  const v = i / 255;
  SRGB_TO_LINEAR_TABLE[i] = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function decode83(str: string, start = 0, end = str.length): number {
  let value = 0;
  for (let i = start; i < end; i += 1) {
    const code = str.charCodeAt(i);
    const digit = code < 128 ? DIGIT_MAP[code]! : -1;
    if (digit === -1) {
      throw new Error(`Invalid BlurHash base83 character at index ${i}`);
    }
    value = value * 83 + digit;
  }
  return value;
}

function encode83(value: number, length: number): string {
  let result = "";
  for (let i = 1; i <= length; i += 1) {
    const digit = Math.floor(value / 83 ** (length - i)) % 83;
    result += DIGIT_CHARS[digit];
  }
  return result;
}

function sRGBToLinear(value: number): number {
  const clamped = Math.max(0, Math.min(255, value | 0));
  return SRGB_TO_LINEAR_TABLE[clamped]!;
}

function linearToSRGB(value: number): number {
  const v = Math.max(0, Math.min(1, value));
  if (v <= 0.0031308) {
    return Math.trunc(v * 12.92 * 255 + 0.5);
  }
  return Math.trunc((1.055 * v ** (1 / 2.4) - 0.055) * 255 + 0.5);
}

function signPow(val: number, exp: number): number {
  return Math.sign(val) * Math.abs(val) ** exp;
}

function decodeDC(value: number): [number, number, number] {
  const intR = value >> 16;
  const intG = (value >> 8) & 255;
  const intB = value & 255;
  return [sRGBToLinear(intR), sRGBToLinear(intG), sRGBToLinear(intB)];
}

function decodeAC(value: number, maximumValue: number): [number, number, number] {
  const quantR = Math.floor(value / (19 * 19));
  const quantG = Math.floor(value / 19) % 19;
  const quantB = value % 19;
  return [
    signPow((quantR - 9) / 9, 2.0) * maximumValue,
    signPow((quantG - 9) / 9, 2.0) * maximumValue,
    signPow((quantB - 9) / 9, 2.0) * maximumValue,
  ];
}

function encodeDC(value: readonly [number, number, number]): number {
  return (linearToSRGB(value[0]) << 16) + (linearToSRGB(value[1]) << 8) + linearToSRGB(value[2]);
}

function encodeAC(value: readonly [number, number, number], maximumValue: number): number {
  const quantR = Math.max(
    0,
    Math.min(18, Math.floor(signPow(value[0] / maximumValue, 0.5) * 9 + 9.5)),
  );
  const quantG = Math.max(
    0,
    Math.min(18, Math.floor(signPow(value[1] / maximumValue, 0.5) * 9 + 9.5)),
  );
  const quantB = Math.max(
    0,
    Math.min(18, Math.floor(signPow(value[2] / maximumValue, 0.5) * 9 + 9.5)),
  );
  return quantR * 19 * 19 + quantG * 19 + quantB;
}

export function isValidBlurHash(hash: string): boolean {
  if (!hash || hash.length < 6) return false;
  for (let i = 0; i < hash.length; i += 1) {
    const code = hash.charCodeAt(i);
    if (code >= 128 || DIGIT_MAP[code] === -1) return false;
  }
  const sizeFlag = decode83(hash, 0, 1);
  const numY = Math.floor(sizeFlag / 9) + 1;
  const numX = (sizeFlag % 9) + 1;
  return hash.length === 4 + 2 * numX * numY;
}

export function decodeBlurHash(
  hash: string,
  width: number,
  height: number,
  punch = 1,
): Uint8ClampedArray {
  if (!isValidBlurHash(hash)) {
    throw new Error("Invalid BlurHash string");
  }
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const effectivePunch = Number.isFinite(punch) && punch > 0 ? punch : 1;

  const sizeFlag = decode83(hash, 0, 1);
  const numY = Math.floor(sizeFlag / 9) + 1;
  const numX = (sizeFlag % 9) + 1;
  const quantisedMaxValue = decode83(hash, 1, 2);
  const maximumValue = (quantisedMaxValue + 1) / 166;

  const colors: Array<[number, number, number]> = new Array(numX * numY);
  colors[0] = decodeDC(decode83(hash, 2, 6));
  for (let i = 1; i < colors.length; i += 1) {
    colors[i] = decodeAC(decode83(hash, 4 + i * 2, 6 + i * 2), maximumValue * effectivePunch);
  }

  const cosX = new Float64Array(w * numX);
  for (let x = 0; x < w; x += 1) {
    for (let i = 0; i < numX; i += 1) {
      cosX[x * numX + i] = Math.cos((Math.PI * x * i) / w);
    }
  }
  const cosY = new Float64Array(h * numY);
  for (let y = 0; y < h; y += 1) {
    for (let j = 0; j < numY; j += 1) {
      cosY[y * numY + j] = Math.cos((Math.PI * y * j) / h);
    }
  }

  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const yOff = y * numY;
    for (let x = 0; x < w; x += 1) {
      const xOff = x * numX;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let j = 0; j < numY; j += 1) {
        const cy = cosY[yOff + j]!;
        const rowOff = j * numX;
        for (let i = 0; i < numX; i += 1) {
          const basis = cosX[xOff + i]! * cy;
          const color = colors[rowOff + i]!;
          r += color[0] * basis;
          g += color[1] * basis;
          b += color[2] * basis;
        }
      }
      const idx = (y * w + x) * 4;
      pixels[idx] = linearToSRGB(r);
      pixels[idx + 1] = linearToSRGB(g);
      pixels[idx + 2] = linearToSRGB(b);
      pixels[idx + 3] = 255;
    }
  }
  return pixels;
}

export function encodeBlurHash(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  componentX = 4,
  componentY = 3,
): string {
  if (componentX < 1 || componentX > 9 || componentY < 1 || componentY > 9) {
    throw new Error("BlurHash components must be between 1 and 9");
  }
  if (width <= 0 || height <= 0 || pixels.length !== width * height * 4) {
    throw new Error("Pixel buffer length must match width * height * 4");
  }

  const linearR = new Float64Array(width * height);
  const linearG = new Float64Array(width * height);
  const linearB = new Float64Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    const off = i * 4;
    linearR[i] = SRGB_TO_LINEAR_TABLE[pixels[off]!]!;
    linearG[i] = SRGB_TO_LINEAR_TABLE[pixels[off + 1]!]!;
    linearB[i] = SRGB_TO_LINEAR_TABLE[pixels[off + 2]!]!;
  }

  const cosX = new Float64Array(componentX * width);
  for (let cx = 0; cx < componentX; cx += 1) {
    for (let x = 0; x < width; x += 1) {
      cosX[cx * width + x] = Math.cos((Math.PI * cx * x) / width);
    }
  }
  const cosY = new Float64Array(componentY * height);
  for (let cy = 0; cy < componentY; cy += 1) {
    for (let y = 0; y < height; y += 1) {
      cosY[cy * height + y] = Math.cos((Math.PI * cy * y) / height);
    }
  }

  const factors: Array<[number, number, number]> = [];
  for (let cy = 0; cy < componentY; cy += 1) {
    const cyOff = cy * height;
    for (let cx = 0; cx < componentX; cx += 1) {
      const cxOff = cx * width;
      const scale = (cx === 0 && cy === 0 ? 1 : 2) / (width * height);
      let r = 0;
      let g = 0;
      let b = 0;
      for (let y = 0; y < height; y += 1) {
        const pyCos = cosY[cyOff + y]!;
        const row = y * width;
        for (let x = 0; x < width; x += 1) {
          const basis = cosX[cxOff + x]! * pyCos;
          const idx = row + x;
          r += basis * linearR[idx]!;
          g += basis * linearG[idx]!;
          b += basis * linearB[idx]!;
        }
      }
      factors.push([r * scale, g * scale, b * scale]);
    }
  }

  const dc = factors[0]!;
  const ac = factors.slice(1);
  let hash = encode83(componentX - 1 + (componentY - 1) * 9, 1);

  let maximumValue = 1;
  if (ac.length > 0) {
    let actualMax = 0;
    for (const [r, g, b] of ac) {
      actualMax = Math.max(actualMax, Math.abs(r), Math.abs(g), Math.abs(b));
    }
    const quantisedMax = Math.max(0, Math.min(82, Math.floor(actualMax * 166 - 0.5)));
    maximumValue = (quantisedMax + 1) / 166;
    hash += encode83(quantisedMax, 1);
  } else {
    hash += encode83(0, 1);
  }

  hash += encode83(encodeDC(dc), 4);
  for (const factor of ac) {
    hash += encode83(encodeAC(factor, maximumValue), 2);
  }
  return hash;
}
