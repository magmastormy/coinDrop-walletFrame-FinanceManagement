const mongoose = require('mongoose');

const categoryAIPatternSchema = new mongoose.Schema({
  // Learned patterns belong to a user, older documents have no userId
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    index: true
  },
  description: {
    type: String,
    required: true,
    lowercase: true,
    trim: true
  },
  categoryId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Category',
    required: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});


// One learned category per description and user
categoryAIPatternSchema.index({ userId: 1, description: 1 }, { unique: true, sparse: true });

// Update timestamp on save
categoryAIPatternSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

const CategoryAIPattern = mongoose.model('CategoryAIPattern', categoryAIPatternSchema);

module.exports = CategoryAIPattern;