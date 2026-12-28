const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { removeOrderPhotoFiles } = require('../src/utils/orderPhotos');

test('removeOrderPhotoFiles deletes only server-named photos inside the folder', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'seep-order-photos-'));
  const directory = path.join(root, 'orders');
  await fs.mkdir(directory);
  try {
    const photos = [`${randomUUID()}.jpg`, `${randomUUID()}.png`];
    const kept = `${randomUUID()}.webp`;
    for (const name of [...photos, kept]) await fs.writeFile(path.join(directory, name), 'x');
    await fs.writeFile(path.join(root, 'outside.jpg'), 'x');
    await fs.writeFile(path.join(directory, 'notes.txt'), 'x');

    const missing = `${randomUUID()}.jpg`;
    const removed = await removeOrderPhotoFiles([...photos, missing, '../outside.jpg', 'notes.txt', null], directory);

    assert.deepEqual(removed, photos);
    assert.deepEqual((await fs.readdir(directory)).sort(), [kept, 'notes.txt'].sort());
    assert.ok(await fs.stat(path.join(root, 'outside.jpg')));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
