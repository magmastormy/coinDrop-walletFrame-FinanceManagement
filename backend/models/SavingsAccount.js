const mongoose = require('mongoose');

const SavingsAccountSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    name: {
        type: String,
        required: true,
        trim: true
    },
    balance: {
        type: Number,
        default: 0
    },
    isActive: {
        type: Boolean,
        default: true
    },
    deletedAt: Date,
    automation: {
        enabled: {
            type: Boolean,
            default: false
        },
        type: {
            type: String,
            enum: ['fixed', 'percentage'],
            default: 'fixed'
        },
        amount: {
            type: Number,
            min: 0,
            default: 0
        },
        percentage: {
            type: Number,
            min: 0,
            max: 100,
            default: 0
        },
        frequency: {
            type: String,
            enum: ['monthly', 'weekly'],
            default: 'weekly'
        },
        nextExecutionDate: Date
    }
}, {
    timestamps: true
});

// Indexes for performance
SavingsAccountSchema.index({ userId: 1 });
SavingsAccountSchema.index({ userId: 1, isActive: 1 });

const SavingsAccount = mongoose.model('SavingsAccount', SavingsAccountSchema);
module.exports = SavingsAccount;