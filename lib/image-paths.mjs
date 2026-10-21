import path from 'node:path';

// A copied Windows backup retains old absolute paths. Only map the exact
// product folder suffix into this machine's data tree; never read the old path.
export function portableImagePath(directory, productId, stored, kind = 'images', review = false) {
  if (typeof stored !== 'string' || !/^[A-Za-z]:[\\/]/.test(stored)) return stored;
  const parts = stored.replaceAll('\\', '/').split('/');
  if (parts.some(part => part === '..' || part === '.') || !['images','supplements','converted'].includes(kind)) return stored;
  const suffix = [kind, productId, ...(review ? ['review'] : [])];
  const filename = parts.at(-1), folder = parts.slice(-(suffix.length + 1), -1);
  if (!filename || !/^[a-zA-Z0-9._-]+\.(?:png|jpe?g|webp|gif|avif)$/i.test(filename) || folder.join('/') !== suffix.join('/')) return stored;
  return path.resolve(directory, ...suffix, filename);
}
