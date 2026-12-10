const logger = require('../utils/logger');

const Education = require('../models/Education');
const cloudinary = require('cloudinary').v2;
const Image = require('../models/Image');
const ImageService = require("../services/imageService");
const fs = require('fs').promises;
const { getAuthenticatedUserId } = require('../utils/authUser');
const { sanitizeHtml } = require('../utils/sanitizeHtml');
class EducationController {

    static async uploadImage(req, res) {
        try {
            if (!req.file) {
                return res.status(400).json({ error: 'No image provided' });
            }

            const userId = getAuthenticatedUserId(req);
            
            const image = await ImageService.uploadImage(
                req.file, 
                userId,
                'education'
            );

            res.json({
                url: image.url,
                public_id: image.publicId,
                _id: image._id
            });
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    }


    static async createEducation(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);

            const { title, details, images, featuredImage } = req.body;

            const education = new Education({
                title,
                details: sanitizeHtml(details),
                author: userId,
                images: images || [],
                featuredImage: featuredImage,
                contentType: 'tiptap'
            });

            await education.save();
            await education.populate([
                { path: 'author', select: 'username firstName lastName profilePicture' },
                'images',
                'featuredImage'
            ]);
            
            res.status(201).json(education);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    }


    static async getEducations(req, res) {
        try {
            const educations = await Education.find({})
                .populate('author', 'username firstName lastName profilePicture')
                .populate('images')
                .populate('featuredImage')
                .sort({ createdAt: -1 });
                
            res.status(200).json({
                status: 'success',
                data: educations
            });
        } catch (error) {
            logger.error('Error fetching education posts:', error);
            res.status(400).json({ error: error.message });
        }
    }

    static async getUserEducations(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const educations = await Education.find({ author: userId })
                .populate('author', 'username firstName lastName profilePicture')
                .populate('images')
                .populate('featuredImage')
                .sort({ createdAt: -1 });
                
            res.status(200).json({
                status: 'success',
                data: educations
            });
        } catch (error) {
            logger.error('Error fetching user education posts:', error);
            res.status(400).json({ error: error.message });
        }
    }

    static async getEducationById(req, res) {
        try {
            const education = await Education.findById(req.params.id)
                .populate('author', 'username firstName lastName profilePicture')
                .populate('images')
                .populate('featuredImage')
                .populate({
                    path: 'comments.user',
                    select: 'username profilePicture'
                });

            if (!education) {
                return res.status(404).json({ error: 'Education post not found' });
            }
            res.status(200).json(education);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    }

    static async updateEducation(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const { title, details, category, images, featuredImage } = req.body;
            const education = await Education.findOne({ _id: req.params.id, author: userId });
            
            if (!education) {
                return res.status(404).json({ error: 'Education post not found' });
            }

            // Handle image deletions if any
            const oldImages = education.images || [];
            const newImages = images || [];
            const imagesToDelete = oldImages.filter(img => !newImages.includes(img.toString()));
            
            for (const imageId of imagesToDelete) {
                await ImageService.deleteImage(imageId);
            }

            const updatedEducation = await Education.findByIdAndUpdate(
                education._id,
                { title, details: sanitizeHtml(details), category, images, featuredImage },
                { new: true }
            )
                .populate('author', 'username firstName lastName profilePicture')
                .populate('images')
                .populate('featuredImage');

            res.status(200).json(updatedEducation);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    }

    static async deleteEducation(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const education = await Education.findOne({ _id: req.params.id, author: userId })
                .populate('images')
                .populate('featuredImage');
                
            if (!education) {
                return res.status(404).json({ error: 'Education post not found' });
            }

            // Delete associated images
            const images = [...(education.images || []), education.featuredImage]
                .filter(Boolean);

            for (const image of images) {
                await ImageService.deleteImage(image._id);
            }

            await Education.findByIdAndDelete(req.params.id);
            
            res.status(200).json({ message: 'Education post deleted successfully' });
        } catch (error) {
            logger.error('Error deleting education post:', error);
            res.status(400).json({ error: error.message });
        }
    }

    static async likeEducation(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);

            const education = await Education.findById(req.params.id);
            if (!education) {
                return res.status(404).json({ error: 'Education post not found' });
            }

            const likeIndex = education.likes.indexOf(userId);

            if (likeIndex === -1) {
                education.likes.push(userId);
            } else {
                education.likes.splice(likeIndex, 1);
            }

            await education.save();
            res.json({
                message: likeIndex === -1 ? 'Post liked' : 'Post unliked',
                likeCount: education.likes.length
            });
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    }

    static async addComment(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);

            const education = await Education.findById(req.params.id);
            if (!education) {
                return res.status(404).json({ error: 'Education post not found' });
            }
            const comment = {
                user: userId,
                text: req.body.text,
                date: new Date().toISOString()
            };
            education.comments.push(comment);
            await education.save();

            res.status(201).json(education);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    }

    static async deleteComment(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const education = await Education.findById(req.params.id);
            if (!education) {
                return res.status(404).json({ error: 'Education post not found' });
            }
            const comment = education.comments.id(req.params.commentId);
            if (!comment) {
                return res.status(404).json({ error: 'Comment not found' });
            }
            const isOwner = comment.user && comment.user.toString() === userId.toString();
            if (!isOwner) {
                return res.status(403).json({ error: 'Not authorized to delete this comment' });
            }
            education.comments.pull(comment._id);
            await education.save();
            res.status(200).json(education);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    }
}

module.exports = EducationController;
