// Runs before every test file: gives the app the settings it needs to boot without a .env
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(48);
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'a'.repeat(64);
process.env.CORS_ORIGIN = process.env.CORS_ORIGIN || 'http://localhost:5173';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';
delete process.env.CLERK_SECRET_KEY;
