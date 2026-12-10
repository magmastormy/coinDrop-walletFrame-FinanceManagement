const logger = require('../utils/logger');

// backend/ai/categoryAIService.js
const mongoose = require('mongoose');
const Category = require('../models/Category');
const CategoryAIModelModule = require('./categoryAIModel');
const cacheUtil = require('../utils/cacheUtil');

class CategoryAIService {
  constructor() {
    // Using Redis cache instead of in-memory Map
  }

  // Models are built per user: a shared one would mix categories (and learned patterns) of different users
  async initialize() {
    logger.debug('AI Service ready: category models are loaded per user on demand');
  }

  async forUser(userId) {
    const { CategoryAIModel } = CategoryAIModelModule;
    const model = new CategoryAIModel({ userId, persist: false });
    await model.loadCategories(await Category.find({ userId }));
    return model;
  }

  async matchOrCreateCategory(description, userId) {
    if (!userId) {
      throw new Error('A user is required to suggest a category');
    }

    // The cache is per user: another user's category must never be served here
    const cacheKey = cacheUtil.generateKey('category_match', userId, description);

    // Try to get from cache first
    const cachedCategory = await cacheUtil.get(cacheKey);
    if (cachedCategory) {
      return cachedCategory;
    }

    // Predicting checks the user's own learned corrections first, then their categories
    const model = await this.forUser(userId);
    const predictedCategory = await model.predictCategory(description);
    if (predictedCategory && predictedCategory.name !== 'Uncategorized') {
      await cacheUtil.set(cacheKey, predictedCategory, 86400); // Cache for 24 hours
      return predictedCategory;
    }

    // Fallback: Uncategorized
    // (categories are per-user and need a type, so the caller creates it for the right user)
    const fallbackCategory = { name: 'Uncategorized', type: 'expense', isNew: true };
    await cacheUtil.set(cacheKey, fallbackCategory, 86400); // Cache for 24 hours
    return fallbackCategory;
  }

  /**
   * Learn from user manual categorization
   */
  async learnCategory(description, categoryId, userId) {
    const ownCategory = await Category.findOne({ _id: categoryId, userId });
    if (!ownCategory) {
      throw new Error('Category not found');
    }

    const model = await this.forUser(userId);
    await model.learnCorrection(description, categoryId);

    // Update the cache with the new category
    const cacheKey = cacheUtil.generateKey('category_match', userId, description);
    await cacheUtil.set(cacheKey, ownCategory.toObject(), 86400); // Cache for 24 hours
  }
}

module.exports = new CategoryAIService();
