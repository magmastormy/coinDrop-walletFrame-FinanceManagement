const logger = require('../utils/logger');

// backend/services/categoryService.js
const mongoose = require('mongoose');
const Category = require('../models/Category');
const CategoryAIService = require('../ai/categoryAIService');

// Escape user-provided text before building a RegExp from it (names may contain ( + * ? etc.)
const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

class CategoryService {
  async initialize() {
    await CategoryAIService.initialize();
  }

  async suggestCategory(description, userId) {
    return await CategoryAIService.matchOrCreateCategory(description, userId);
  }

  // Non-AI methods (e.g., CRUD)
  async createCategory(name, userId, type = 'expense') {
    return await Category.create({ name, userId, type });
  }

  async listCategories(userId) {
    return await Category.find({ userId });
  }

  async handleUserSelection(userId, transactionDescription, selectedCategory) {
    if (!selectedCategory.isNew) return selectedCategory;

    // Check if category already exists (case-insensitive)
    const existingCategory = await Category.findOne({ 
      name: { $regex: new RegExp(`^${escapeRegExp(selectedCategory.name)}$`, 'i') },
      userId 
    });

    if (existingCategory) {
      logger.debug(`Category "${selectedCategory.name}" already exists. Reusing it.`);
      return { ...existingCategory.toObject(), isNew: false };
    }

    // Create new category if it doesn't exist
    const newCategory = await Category.create({
      name: selectedCategory.name,
      type: selectedCategory.type || 'expense',
      userId,
      patterns: typeof selectedCategory.suggestedPattern === 'string' && selectedCategory.suggestedPattern.trim()
        ? [{ pattern: selectedCategory.suggestedPattern.trim(), confidence: 1 }]
        : []
    });

    return { ...newCategory.toObject(), isNew: false };
  }

  async handleCategory(categoryData, userId) {
    // 0. The API sends the selected category as an ID; resolve it within the user's own categories
    if (typeof categoryData === 'string' || categoryData instanceof mongoose.Types.ObjectId) {
      if (!mongoose.Types.ObjectId.isValid(categoryData)) {
        throw new Error('Invalid category ID');
      }
      const categoryById = await Category.findOne({ _id: categoryData, userId });
      if (!categoryById) {
        throw new Error('Category not found');
      }
      return categoryById;
    }

    // 1. Always use existing category if possible
    const existingCategory = await Category.findOne({
      name: { $regex: new RegExp(`^${escapeRegExp(categoryData.name)}$`, 'i') },
      userId
    });

    if (existingCategory) return existingCategory;

    // 2. Create new category only if explicitly flagged as new
    if (categoryData.isNew) {
      const newCategory = await Category.create({
        name: categoryData.name.trim(),
        type: categoryData.type || 'expense',
        userId
      });
      return newCategory;
    }

    // 3. Fallback (should never happen with proper UI controls)
    throw new Error(`Category "${categoryData.name}" doesn't exist`);
  }

  async getDefaultCategory(userId) {
    // Try to find an existing "Other" category
    let defaultCategory = await Category.findOne({
      name: { $regex: /^other$/i },
      userId
    });

    // If no "Other" category exists, create one
    if (!defaultCategory) {
      defaultCategory = await Category.create({
        name: 'Other',
        type: 'expense',
        userId
      });
    }

    return defaultCategory;
  }
}

module.exports = new CategoryService();