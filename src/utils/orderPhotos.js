const fs = require('node:fs/promises');
const path = require('node:path');

// Uploaded order photos are named <uuid>.<ext> by the server; anything else is never touched.
const PHOTO_NAME = /^[0-9a-f-]{36}\.(jpg|png|webp)$/;

function orderPhotoDirectory() {
  return path.resolve(process.env.ORDER_PHOTO_DIR || path.join(__dirname, '../../uploads/orders'));
}

// Removes photo files whose rows are already gone. A file that is missing is fine; other errors
// are logged and skipped so a failed cleanup never undoes the delete that already committed.
async function removeOrderPhotoFiles(filenames, directory = orderPhotoDirectory()) {
  const removed = [];
  for (const name of filenames) {
    if (typeof name !== 'string' || !PHOTO_NAME.test(name)) continue;
    try {
      await fs.unlink(path.join(directory, name));
      removed.push(name);
    } catch (error) {
      if (error.code !== 'ENOENT') console.error(`No se pudo borrar la foto de orden ${name}:`, error.message);
    }
  }
  return removed;
}

module.exports = { orderPhotoDirectory, removeOrderPhotoFiles };
