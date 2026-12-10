const crypto = require('crypto');
const { safeUploadExtension } = require('../utils/uploadUtils');
const express = require('express');
const router = express.Router();
const ImageController = require('../controllers/imageController');
const { authMiddleware } = require('../middleware/authMiddleware');
const multer = require('multer');

const storage = multer.diskStorage({
    destination: 'uploads/',
    filename: (req, file, cb) => {
        cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${safeUploadExtension(file.originalname)}`);
    }
});

const upload = multer({ 
    storage,
    limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
    fileFilter: (req, file, cb) => {
        if (file.mimetype.startsWith('image/')) {
            cb(null, true);
        } else {
            const error = new Error('Not an image! Please upload an image.');
            error.status = 400;
            cb(error, false);
        }
    }
});

router.post('/upload', authMiddleware, upload.single('image'), ImageController.uploadImage);
router.delete('/:id', authMiddleware, ImageController.deleteImage);

module.exports = router; 