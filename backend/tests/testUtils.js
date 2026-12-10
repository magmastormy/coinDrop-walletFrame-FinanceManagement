const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

let memoryServer = null;

// Connects to MONGO_TEST_URI when it is set, otherwise to a throwaway in-memory MongoDB
const setupTestDB = async () => {
    try {
        let uri = process.env.MONGO_TEST_URI;
        if (!uri) {
            const { MongoMemoryServer } = require('mongodb-memory-server');
            memoryServer = await MongoMemoryServer.create();
            uri = memoryServer.getUri();
        }
        await mongoose.connect(uri, {
            dbName: 'coinDrop_test',
            serverSelectionTimeoutMS: 5000
        });
    } catch (error) {
        throw new Error(`Test database connection error: ${error.message}`);
    }
};

const teardownTestDB = async () => {
    await mongoose.disconnect();
    if (memoryServer) {
        await memoryServer.stop();
        memoryServer = null;
    }
};

const generateAuthToken = (userId) => {
    return jwt.sign(
        { userId: String(userId) },
        process.env.JWT_SECRET || 'test-secret',
        { expiresIn: '1d' }
    );
};

module.exports = {
    setupTestDB,
    teardownTestDB,
    generateAuthToken
};
