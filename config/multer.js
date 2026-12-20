import multer from 'multer';

const storage = multer.memoryStorage();

const allowedMimeTypes = new Set([
  'image/jpeg',
  'image/pjpeg',
  'image/jpg',
  'image/png',
  'image/x-png',
  'image/webp',
  'image/gif',
  'image/svg+xml',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'application/pdf',
  'application/x-pdf',
  'application/acrobat',
  'applications/vnd.pdf',
  'text/pdf',
]);

const allowedExtensions = /\.(jpe?g|png|webp|gif|svg|bmp|ico|pdf)$/i;

const fileFilter = (req, file, cb) => {
  const isAllowedMime = allowedMimeTypes.has(file.mimetype?.toLowerCase());
  const isAllowedExt = allowedExtensions.test(file.originalname || '');

  if (isAllowedMime && isAllowedExt) {
    cb(null, true);
  } else {
    cb(new Error('Only images (JPEG/PNG/WEBP/GIF/SVG/BMP/ICO) and PDF documents are allowed'), false);
  }
};

/**
 * Validates actual file content (magic bytes / signature) against declared type.
 * Returns { valid: true, kind: 'pdf' | 'image' } or { valid: false, error: string }.
 */
export function validateFileSignature(buffer, mimetype = '', originalname = '') {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 4) {
    return { valid: false, error: 'Empty or corrupted file' };
  }

  const mime = mimetype.toLowerCase();
  const name = originalname.toLowerCase();
  const isPdfDeclared = mime.includes('pdf') || name.endsWith('.pdf');

  if (isPdfDeclared) {
    // PDF signature: %PDF-
    if (buffer.slice(0, 5).toString('ascii') === '%PDF-') {
      return { valid: true, kind: 'pdf' };
    }
    return { valid: false, error: 'Invalid PDF file signature' };
  }

  // Image signatures
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;
  const isGif =
    buffer.length >= 6 &&
    (buffer.slice(0, 6).toString('ascii') === 'GIF87a' ||
      buffer.slice(0, 6).toString('ascii') === 'GIF89a');
  const isWebp =
    buffer.length >= 12 &&
    buffer.slice(0, 4).toString('ascii') === 'RIFF' &&
    buffer.slice(8, 12).toString('ascii') === 'WEBP';
  const isBmp = buffer[0] === 0x42 && buffer[1] === 0x4d;
  const isIco =
    buffer[0] === 0x00 && buffer[1] === 0x00 && buffer[2] === 0x01 && buffer[3] === 0x00;

  if (isJpeg || isPng || isGif || isWebp || isBmp || isIco) {
    return { valid: true, kind: 'image' };
  }

  if (mime === 'image/svg+xml' || name.endsWith('.svg')) {
    const head = buffer.slice(0, 512).toString('utf8').trimStart().toLowerCase();
    if (head.startsWith('<svg') || head.startsWith('<?xml')) {
      return { valid: true, kind: 'image' };
    }
    return { valid: false, error: 'Invalid SVG file signature' };
  }

  return { valid: false, error: 'Unsupported or invalid image file signature' };
}

export default multer({
  storage,
  fileFilter,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB hard limit
});

