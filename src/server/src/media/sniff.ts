export type SniffedMedia =
  | "image/jpeg"
  | "image/png"
  | "image/gif"
  | "image/webp"
  | "video/mp4"
  | "video/webm"
  | "audio/ogg"
  | "audio/wav"
  | "audio/mp4"; // m4a

function ascii(buf: Uint8Array, start: number, len: number): string {
  return String.fromCharCode(...buf.slice(start, start + len));
}

export function sniffMime(buf: Uint8Array): SniffedMedia | null {
  if (buf.length < 12) {
    // allow short but recognizable signatures
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
    return null;
  }

  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";

  // PNG
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return "image/png";

  // GIF87a / GIF89a
  if (ascii(buf, 0, 4) === "GIF8" && (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61) return "image/gif";

  // RIFF container: WEBP or WAV
  if (ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 4) === "WEBP") return "image/webp";
  if (ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 4) === "WAVE") return "audio/wav";

  // OGG
  if (ascii(buf, 0, 4) === "OggS") return "audio/ogg";

  // WebM / Matroska (EBML header)
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return "video/webm";

  // ISO BMFF (mp4/m4a/mov family) - 'ftyp' at offset 4
  if (ascii(buf, 4, 4) === "ftyp") {
    const brand = ascii(buf, 8, 4).trim().toLowerCase();
    // M4A/M4B brands are audio; others default to video/mp4 for our supported set.
    const audioBrands = new Set(["m4a", "m4b", "m4p"]);
    if (audioBrands.has(brand)) return "audio/mp4";
    // Common mp4/video brands
    const videoBrands = new Set(["isom", "iso2", "iso3", "iso4", "iso5", "iso6", "mp41", "mp42", "mp71", "avc1", "dash", "msnv", "m4v"]);
    if (videoBrands.has(brand)) return "video/mp4";
    // Unknown ftyp brand: still ISO BMFF; do not guess a kind.
    return null;
  }

  return null;
}

const ALLOWED_BY_KIND: Record<string, ReadonlySet<string>> = {
  photo: new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]),
  video: new Set(["video/mp4", "video/webm"]),
  voice: new Set(["audio/ogg", "audio/wav", "audio/mp4", "audio/webm"]), // webm audio acceptable as voice container
};

const MIME_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/m4a": "audio/mp4",
  "audio/x-m4a": "audio/mp4",
  "audio/mp4": "audio/mp4",
  "video/quicktime": "video/mp4", // not sniffed as quicktime; keep alias map benign
};

export function normalizeMime(mime: string): string {
  const m = mime.trim().toLowerCase();
  return MIME_ALIASES[m] ?? m;
}

export function mimeAllowedForKind(kind: string, declaredMime: string): boolean {
  const allowed = ALLOWED_BY_KIND[kind];
  if (!allowed) return false;
  return allowed.has(normalizeMime(declaredMime));
}

export function sniffMatchesDeclared(kind: string, declaredMime: string, sniffed: SniffedMedia | null): boolean {
  if (!sniffed) return false;
  const allowed = ALLOWED_BY_KIND[kind];
  if (!allowed) return false;
  if (!allowed.has(sniffed)) return false;
  // Declared MIME must be compatible with sniffed family (after normalization).
  const declared = normalizeMime(declaredMime);
  // exact match OR declared is a generic alias within same sniffed type
  if (declared === sniffed) return true;
  // allow declared audio/webm when sniffed is video/webm? No - webm sniff is EBML; EBML is used by both.
  // Our sniffer returns video/webm for EBML. Accept audio/webm for voice kind if EBML detected.
  if (declared === "audio/webm" && sniffed === "video/webm" && kind === "voice") return true;
  // allow image/jpg alias already normalized; allow m4a aliases
  if (declared === "video/mp4" && sniffed === "audio/mp4") return false; // wrong direction
  return false;
}
