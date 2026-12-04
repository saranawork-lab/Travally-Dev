/**
 * Client-side Canvas image compression utility.
 * Reduces Base64 MongoDB document payload sizes without external storage.
 * Do NOT use for identity verification documents that require original quality.
 */

export type ImagePreset = "avatar" | "post";

const PRESET_CONFIG: Record<ImagePreset, { maxDimension: number; quality: number }> = {
  avatar: { maxDimension: 512, quality: 0.8 },
  post: { maxDimension: 1400, quality: 0.8 },
};

const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/avif",
]);

const MAX_INPUT_BYTES = 15 * 1024 * 1024; // 15 MB raw upload limit

export async function compressImageFile(
  file: File,
  preset: ImagePreset = "post"
): Promise<string> {
  if (!file) {
    throw new Error("No image file provided.");
  }
  if (!ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
    throw new Error("Unsupported image format. Please use JPEG, PNG, or WebP.");
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error("Image file is too large (max 15 MB).");
  }

  const { maxDimension, quality } = PRESET_CONFIG[preset];

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read image file."));
    reader.readAsDataURL(file);
  });

  // Skip canvas re-encoding for very small files (< 60 KB)
  if (file.size < 60 * 1024) {
    return dataUrl;
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Failed to decode image."));
    el.src = dataUrl;
  });

  let { width, height } = img;
  if (width > maxDimension || height > maxDimension) {
    if (width >= height) {
      height = Math.round((height * maxDimension) / width);
      width = maxDimension;
    } else {
      width = Math.round((width * maxDimension) / height);
      height = maxDimension;
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return dataUrl;

  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  // Prefer WebP when supported by browser canvas, fallback to JPEG
  const webpUrl = canvas.toDataURL("image/webp", quality);
  if (webpUrl.startsWith("data:image/webp")) {
    return webpUrl.length < dataUrl.length ? webpUrl : dataUrl;
  }
  const jpegUrl = canvas.toDataURL("image/jpeg", quality);
  return jpegUrl.length < dataUrl.length ? jpegUrl : dataUrl;
}
