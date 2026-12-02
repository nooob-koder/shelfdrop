import fs from 'node:fs';
import path from 'node:path';

function resolveCalibreDir() {
  if (process.env.CALIBRE_BIN_DIR) {
    return process.env.CALIBRE_BIN_DIR;
  }
  if (process.platform === 'win32') {
    const defaultWinDir = 'C:\\Program Files\\Calibre2';
    if (fs.existsSync(path.join(defaultWinDir, 'ebook-convert.exe'))) {
      return defaultWinDir;
    }
  }
  return '';
}

const calibreDir = resolveCalibreDir();
const exeExt = process.platform === 'win32' ? '.exe' : '';

export const config = {
  port: Number.parseInt(process.env.PORT || '7860', 10),
  dataDir: path.resolve(process.env.DATA_DIR || './data'),
  maxUploadMb: Number.parseInt(process.env.MAX_UPLOAD_MB || '150', 10),
  autoDeleteSeconds: Number.parseInt(process.env.AUTO_DELETE_SECONDS || '90', 10),
  draftTtlMinutes: Number.parseInt(process.env.DRAFT_TTL_MINUTES || '120', 10),
  queuedTtlHours: Number.parseInt(process.env.QUEUED_TTL_HOURS || '168', 10),
  opdsUser: process.env.OPDS_USER || '',
  opdsPass: process.env.OPDS_PASS || '',
  ebookConvertBin: calibreDir
    ? path.join(calibreDir, `ebook-convert${exeExt}`)
    : `ebook-convert${exeExt}`,
  ebookMetaBin: calibreDir
    ? path.join(calibreDir, `ebook-meta${exeExt}`)
    : `ebook-meta${exeExt}`,
  allowedExtensions: new Set(['.epub', '.mobi', '.azw', '.azw3', '.fb2', '.txt'])
};

export function ensureDataDirs() {
  for (const sub of ['', 'tmp', 'books', 'covers']) {
    fs.mkdirSync(path.join(config.dataDir, sub), { recursive: true });
  }
}
