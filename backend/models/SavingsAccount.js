const mongoose = require('mongoose');

const MAX_ACTIVITY_ENTRIES = 200;

const SavingsActivitySchema = new mongoose.Schema({
    type: {
        type: String,
        enum: ['income', 'expense', 'transfer'],
        required: true
    },
    amount: {
        type: Number,
        required: true,
        min: 0
    },
    description: {
        type: String,
        trim: true,
        maxlength: 200,
        default: ''
    },
    date: {
        type: Date,
        default: Date.now
    },
    walletId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Wallet'
    },
    counterpartAccountId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'SavingsAccount'
    }
});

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
    type: {
        type: String,
        enum: ['emergency', 'goal', 'retirement', 'education', 'vacation', 'custom'],
        default: 'custom'
    },
    targetAmount: {
        type: Number,
        min: 0,
        default: 0
    },
    currency: {
        type: String,
        uppercase: true,
        trim: true,
        minlength: 3,
        maxlength: 3,
        default: 'USD'
    },
    description: {
        type: String,
        trim: true,
        maxlength: 500,
        default: ''
    },
    transactions: {
        type: [SavingsActivitySchema],
        default: []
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
SavingsAccount.MAX_ACTIVITY_ENTRIES = MAX_ACTIVITY_ENTRIES;
module.exports = SavingsAccount;