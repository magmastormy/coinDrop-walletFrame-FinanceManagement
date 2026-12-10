const { removeUploadedFile } = require('../utils/uploadUtils');
const cloudinary = require('cloudinary').v2;
const fs = require('fs').promises;
const Image = require('../models/Image');
const { getUploadOptions } = require('../config/cloudinary');
const logger = require('../utils/logger');

class ImageService {
    // Uploads a multer file to Cloudinary and records it. The temp file is removed either way
    static async uploadImage(file, userId, imageType = 'education') {
        try {
            const result = await cloudinary.uploader.upload(file.path, getUploadOptions(imageType));

            return await Image.create({
                url: result.secure_url,
                publicId: result.public_id,
                width: result.width,
                height: result.height,
                format: result.format,
                resourceType: result.resource_type,
                uploadedBy: userId,
                imageType
            });
        } catch (error) {
            logger.error('Error uploading image:', {
                imageType,
                error: error.message,
                stack: error.stack
            });
            throw error;
        } finally {
            await removeUploadedFile(file.path);
        }
    }

    // Removes the Cloudinary asset and the Image record
    static async deleteImage(imageId) {
        try {
            const image = await Image.findById(imageId);
            if (!image) {
                return { success: false };
            }

            await cloudinary.uploader.destroy(image.publicId);
            await image.deleteOne();
            return { success: true };
        } catch (error) {
            logger.error('Error deleting image:', {
                imageId,
                error: error.message,
                stack: error.stack
            });
            throw error;
        }
    }

    // Profile pictures are stored as a plain URL, so the Image record is found by it
    static async deleteImageByUrl(url, userId) {
        const image = await Image.findOne({ url, uploadedBy: userId });
        if (!image) {
            return { success: false };
        }
        return ImageService.deleteImage(image._id);
    }
}

module.exports = ImageService;
