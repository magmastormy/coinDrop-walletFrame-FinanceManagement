const fs = require('fs').promises;
const os = require('os');
const path = require('path');

// Folders that hold temporary uploads; a file is only ever removed from one of these
const UPLOAD_DIRS = [
    path.resolve(__dirname, '../../uploads'),
    path.resolve(__dirname, '../../uploads/receipts'),
    path.resolve(process.cwd(), 'uploads'),
    path.resolve(process.cwd(), 'uploads/receipts'),
    os.tmpdir()
];

// Deletes an uploaded temp file. Only the file name is taken from the given path, the folder
// always comes from the list above, so the path can never point anywhere else
const removeUploadedFile = async (filePath) => {
    if (typeof filePath !== 'string' || !filePath) return;

    const resolved = path.resolve(filePath);
    const folder = UPLOAD_DIRS.find((dir) => path.dirname(resolved) === dir);
    if (!folder) return;

    await fs.unlink(path.join(folder, path.basename(resolved))).catch(() => {});
};

// A stored file name that keeps only a safe extension of the original upload
const safeUploadExtension = (originalName) => {
    const ext = path.extname(String(originalName || '')).toLowerCase();
    return /^\.[a-z0-9]{1,5}$/.test(ext) ? ext : '';
};

module.exports = { removeUploadedFile, safeUploadExtension };
