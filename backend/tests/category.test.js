const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../app');
const User = require('../models/User');
const Category = require('../models/Category');
const Transaction = require('../models/Transaction');
const { setupTestDB, teardownTestDB, generateAuthToken } = require('./testUtils');

describe('Category auto-categorization', () => {
    let authToken;
    let user;
    let stranger;

    const makeUser = (username) => User.create({
        username,
        email: `${username}@example.com`,
        password: 'Passw0rd@Passw0rd',
        firstName: 'Test',
        lastName: 'User'
    });

    beforeAll(async () => {
        await setupTestDB();
        user = await makeUser('catuser');
        stranger = await makeUser('catstranger');
        authToken = generateAuthToken(user._id);
    });

    beforeEach(async () => {
        await Category.deleteMany({});
        await Transaction.deleteMany({});
    });

    afterAll(async () => {
        await teardownTestDB();
    });

    const makeCategory = (name, owner = user) => Category.create({ name, userId: owner._id, type: 'expense' });

    describe('GET /api/categories/patterns', () => {
        it('returns the descriptions seen in each category', async () => {
            const category = await makeCategory('Groceries');
            await Transaction.create({
                description: 'Walmart Groceries',
                amount: 50,
                type: 'expense',
                categoryId: category._id,
                userId: user._id
            });

            const response = await request(app)
                .get('/api/categories/patterns')
                .set('Authorization', `Bearer ${authToken}`);

            expect(response.status).toBe(200);
            expect(JSON.stringify(response.body)).toContain('Walmart Groceries');
        });

        it('requires authentication', async () => {
            const response = await request(app).get('/api/categories/patterns');
            expect(response.status).toBe(401);
        });
    });

    describe('POST /api/categories/auto-categorize/suggest', () => {
        it('rejects a missing description', async () => {
            const response = await request(app)
                .post('/api/categories/auto-categorize/suggest')
                .set('Authorization', `Bearer ${authToken}`)
                .send({ amount: 12 });

            expect(response.status).toBe(400);
        });

        it('never suggests a category that belongs to someone else', async () => {
            const theirs = await makeCategory('Dining', stranger);
            await Transaction.create({
                description: 'McDonalds Restaurant',
                amount: 15,
                type: 'expense',
                categoryId: theirs._id,
                userId: stranger._id
            });

            const response = await request(app)
                .post('/api/categories/auto-categorize/suggest')
                .set('Authorization', `Bearer ${authToken}`)
                .send({ description: 'McDonalds Lunch', amount: 12, merchant: 'McDonalds' });

            expect(response.status).toBe(200);
            expect(JSON.stringify(response.body)).not.toContain(String(theirs._id));
        });
    });

    describe('GET /api/categories/suggest', () => {
        it('suggests from the caller\'s own categories only', async () => {
            const mine = await makeCategory('Coffee');
            const theirs = await makeCategory('Coffee Beans', stranger);

            const response = await request(app)
                .get('/api/categories/suggest')
                .query({ description: 'coffee' })
                .set('Authorization', `Bearer ${authToken}`);

            expect(response.status).toBe(200);
            expect(response.body.name).toBe('Coffee');
            expect(String(response.body._id)).toBe(String(mine._id));
            expect(JSON.stringify(response.body)).not.toContain(String(theirs._id));
        });

        it('does not reuse a cached suggestion between users', async () => {
            await makeCategory('Fuel', stranger);

            const theirs = await request(app)
                .get('/api/categories/suggest')
                .query({ description: 'fuel station' })
                .set('Authorization', `Bearer ${generateAuthToken(stranger._id)}`);
            const mine = await request(app)
                .get('/api/categories/suggest')
                .query({ description: 'fuel station' })
                .set('Authorization', `Bearer ${authToken}`);

            expect(theirs.body.name).toBe('Fuel');
            expect(mine.status).toBe(200);
            expect(mine.body.name).not.toBe('Fuel');
        });
    });

    describe('POST /api/categories/auto-categorize/train', () => {
        it('stores the pattern on the category the user owns', async () => {
            const category = await makeCategory('Entertainment');

            const response = await request(app)
                .post('/api/categories/auto-categorize/train')
                .set('Authorization', `Bearer ${authToken}`)
                .send({ transactions: [{ description: 'Netflix Subscription', amount: 15, category: category._id }] });

            expect(response.status).toBe(200);
            const updated = await Category.findById(category._id);
            expect(updated.patterns).toEqual(expect.arrayContaining([
                expect.objectContaining({ pattern: 'Netflix Subscription' })
            ]));
        });

        it('ignores categories that belong to someone else', async () => {
            const theirs = await makeCategory('Private', stranger);

            const response = await request(app)
                .post('/api/categories/auto-categorize/train')
                .set('Authorization', `Bearer ${authToken}`)
                .send({ transactions: [{ description: 'Sneaky', amount: 1, category: theirs._id }] });

            expect(response.status).toBe(200);
            const untouched = await Category.findById(theirs._id);
            expect(untouched.patterns || []).toHaveLength(0);
        });
    });

    describe('POST /api/categories/auto-categorize/batch', () => {
        it('moves the given transactions into the chosen category', async () => {
            const from = await makeCategory('Misc');
            const to = await makeCategory('Dining');
            const txs = await Transaction.create([
                { description: 'Lunch', amount: 12, type: 'expense', categoryId: from._id, userId: user._id },
                { description: 'Dinner', amount: 30, type: 'expense', categoryId: from._id, userId: user._id }
            ]);

            const response = await request(app)
                .post('/api/categories/auto-categorize/batch')
                .set('Authorization', `Bearer ${authToken}`)
                .send({ transactionIds: txs.map((t) => t._id), categoryId: to._id });

            expect(response.status).toBe(200);
            expect(response.body.modifiedCount).toBe(2);
            expect(await Transaction.countDocuments({ categoryId: to._id })).toBe(2);
        });

        it('refuses a target category owned by someone else', async () => {
            const theirs = await makeCategory('Private', stranger);
            const mine = await makeCategory('Mine');
            const tx = await Transaction.create({ description: 'Lunch', amount: 12, type: 'expense', categoryId: mine._id, userId: user._id });

            const response = await request(app)
                .post('/api/categories/auto-categorize/batch')
                .set('Authorization', `Bearer ${authToken}`)
                .send({ transactionIds: [tx._id], categoryId: theirs._id });

            expect(response.status).toBe(404);
            expect((await Transaction.findById(tx._id)).categoryId.toString()).toBe(String(mine._id));
        });
    });
});
