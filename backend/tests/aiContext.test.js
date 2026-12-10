const User = require('../models/User');
const Wallet = require('../models/Wallet');
const Category = require('../models/Category');
const Transaction = require('../models/Transaction');
const SavingsAccount = require('../models/SavingsAccount');
const { getContext } = require('../services/zhipuaiContextService');
const { setupTestDB, teardownTestDB } = require('./testUtils');

describe('AI assistant financial context', () => {
    let user;
    let context;

    beforeAll(async () => {
        await setupTestDB();
        user = await User.create({ username: 'ctxuser', email: 'ctxuser@example.com', password: 'Passw0rd@Passw0rd', firstName: 'C', lastName: 'X' });
        const category = await Category.create({ userId: user._id, name: 'General', type: 'expense' });
        const bank = await Wallet.create({ userId: user._id, name: 'Bank', type: 'bank', balance: 700 });
        await Wallet.create({ userId: user._id, name: 'Old', type: 'cash', balance: 999, isActive: false });
        await SavingsAccount.create({ userId: user._id, name: 'Rainy', balance: 300 });
        await SavingsAccount.create({ userId: user._id, name: 'Closed', balance: 5000, isActive: false });

        const now = new Date();
        const lastDayOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 18, 0, 0);
        const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 9, 0, 0);
        const make = (type, amount, date, description) => ({ userId: user._id, type, amount, categoryId: category._id, walletId: bank._id, description, date });

        await Transaction.collection.insertMany([
            make('income', 1000, firstOfMonth, 'salary'),
            make('expense', 250, firstOfMonth, 'rent share'),
            make('expense', 150, lastDayOfMonth, 'last day dinner'),
            make('transfer', 80, firstOfMonth, 'move money')
        ]);

        context = await getContext(String(user._id));
    });

    afterAll(async () => {
        await teardownTestDB();
    });

    it('separates income from expenses by type, not by sign', () => {
        expect(context.financialSummary.monthlyIncome).toBe(1000);
        expect(context.financialSummary.monthlyExpenses).toBe(400);
        expect(context.financialSummary.savingsRate).toBeCloseTo(60, 5);
    });

    it('ignores transfers and counts the last day of the month', () => {
        expect(context.financialSummary.monthlyExpenses).toBe(400);
    });

    it('leaves deleted wallets and closed savings accounts out of the totals', () => {
        expect(context.wallets).toHaveLength(1);
        expect(context.totalBalance).toBe(700);
        expect(context.savingsAccounts).toHaveLength(1);
        expect(context.netWorth.total).toBe(1000);
    });

    it('treats cash, bank and savings wallets as liquid', () => {
        expect(context.netWorth.liquid).toBe(1000);
    });
});
